package com.harness.web;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;

/**
 * v09 零外部依赖内置 Web 靶场（基于 JDK 21 标准库 HttpServer）：
 * 高保真还原 Hacker News 的 DOM 结构（`.athing` / `.titleline > a` / `a[id="up_ID"]` / `.nosee` CSS 不可见），
 * 以及未登录点击点赞后的 302 `/login?goto=vote&id=...` 跳转、登录后自动回放投票与 Cookie 会话，
 * 让初级程序员无需代理、无需注册 HN 账号即可在本地用真实 Playwright 浏览器跑通完整 Harness！
 */
public final class LocalHnServer implements AutoCloseable {
    public static final String DEMO_USER = "demo";
    public static final String DEMO_PASS = "harness";

    public record Story(String id, String title) {}

    private final HttpServer server;
    private final List<Story> stories;
    private final Set<String> validStoryIds;
    private final Set<String> votedIds = ConcurrentHashMap.newKeySet();

    public LocalHnServer() throws IOException {
        this.stories = List.of(
                new Story("101", "Already Voted: Classic Compilers Note"),
                new Story("102", "Show HN: Build an AI Agent Harness from Scratch in Java 21"),
                new Story("103", "Why Deterministic Guardrails Beat Prompt-Only Safety")
        );
        this.validStoryIds = stories.stream().map(Story::id).collect(Collectors.toUnmodifiableSet());
        // 故意让第 1 篇默认已点赞（class="votearrow nosee" 且不可见），考验模型跳过已投文章选第 2 篇
        this.votedIds.add("101");

        this.server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        this.server.createContext("/", this::handleFrontpage);
        this.server.createContext("/news", this::handleFrontpage);
        this.server.createContext("/vote", this::handleVote);
        this.server.createContext("/login", this::handleLogin);
        this.server.start();
    }

    public String baseUrl() {
        return "http://127.0.0.1:" + server.getAddress().getPort();
    }

    public boolean isVoted(String storyId) {
        return votedIds.contains(storyId);
    }

    private void handleFrontpage(HttpExchange exchange) throws IOException {
        String path = exchange.getRequestURI().getPath();
        if (!"/".equals(path) && !"/news".equals(path)) {
            sendHtml(exchange, 404, "<html><body>404 Not Found</body></html>");
            return;
        }

        StringBuilder rows = new StringBuilder();
        for (int i = 0; i < stories.size(); i++) {
            Story s = stories.get(i);
            String arrowClass = votedIds.contains(s.id()) ? "votearrow nosee" : "votearrow";
            rows.append("""
                    <tr class="athing" id="%s">
                      <td>%d.</td>
                      <td><a id="up_%s" class="%s" href="/vote?id=%s">▲</a></td>
                      <td class="titleline"><a href="#story-%s">%s</a></td>
                    </tr>
                    """.formatted(s.id(), i + 1, s.id(), arrowClass, s.id(), s.id(), escapeHtml(s.title())));
        }

        String html = """
                <!doctype html>
                <html lang="en">
                <head>
                  <meta charset="utf-8">
                  <title>Local HN Sandbox</title>
                  <style>.nosee { visibility: hidden; pointer-events: none; }</style>
                </head>
                <body>
                  <h1>Local Hacker News Sandbox</h1>
                  <table id="hnmain">%s</table>
                </body>
                </html>
                """.formatted(rows);
        sendHtml(exchange, 200, html);
    }

    private void handleVote(HttpExchange exchange) throws IOException {
        Map<String, String> query = parseForm(exchange.getRequestURI().getRawQuery());
        String id = query.getOrDefault("id", "");

        if (!validStoryIds.contains(id)) {
            sendHtml(exchange, 400, "<html><body>Invalid story id</body></html>");
            return;
        }

        if (!isAuthenticated(exchange)) {
            String encodedId = URLEncoder.encode(id, StandardCharsets.UTF_8);
            redirect(exchange, "/login?goto=vote&id=" + encodedId);
            return;
        }

        votedIds.add(id);
        redirect(exchange, "/news");
    }

    private void handleLogin(HttpExchange exchange) throws IOException {
        if ("POST".equalsIgnoreCase(exchange.getRequestMethod())) {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            Map<String, String> form = parseForm(body);
            String acct = form.getOrDefault("acct", "");
            String pw = form.getOrDefault("pw", "");
            String gotoAction = form.getOrDefault("goto", "");
            String targetId = form.getOrDefault("id", "");

            if (DEMO_USER.equals(acct) && DEMO_PASS.equals(pw)) {
                exchange.getResponseHeaders().add("Set-Cookie", "hn_auth=ok; Path=/; HttpOnly");
                // 与真实 HN 一致：登录后回放被拦截的点赞动作，绝不静默丢票
                if ("vote".equals(gotoAction) && validStoryIds.contains(targetId)) {
                    votedIds.add(targetId);
                }
                redirect(exchange, "/news");
                return;
            }
            sendHtml(exchange, 401, "<html><body><p>Bad login</p></body></html>");
            return;
        }

        Map<String, String> query = parseForm(exchange.getRequestURI().getRawQuery());
        String gotoAction = escapeHtml(query.getOrDefault("goto", ""));
        String targetId = escapeHtml(query.getOrDefault("id", ""));

        String loginForm = """
                <!doctype html>
                <html lang="en">
                <head><meta charset="utf-8"><title>Login - Local HN Sandbox</title></head>
                <body>
                  <h2>Login Required</h2>
                  <form method="POST" action="/login">
                    <input type="hidden" name="goto" value="%s">
                    <input type="hidden" name="id" value="%s">
                    <label>username: <input type="text" name="acct"></label><br>
                    <label>password: <input type="password" name="pw"></label><br>
                    <input type="submit" value="login">
                  </form>
                </body>
                </html>
                """.formatted(gotoAction, targetId);
        sendHtml(exchange, 200, loginForm);
    }

    private static boolean isAuthenticated(HttpExchange exchange) {
        List<String> cookies = exchange.getRequestHeaders().get("Cookie");
        if (cookies == null) return false;
        for (String header : cookies) {
            for (String part : header.split(";")) {
                if ("hn_auth=ok".equals(part.trim())) {
                    return true;
                }
            }
        }
        return false;
    }

    private static void redirect(HttpExchange exchange, String location) throws IOException {
        exchange.getResponseHeaders().add("Location", location);
        exchange.sendResponseHeaders(302, -1);
        exchange.close();
    }

    private static void sendHtml(HttpExchange exchange, int status, String html) throws IOException {
        byte[] bytes = html.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().add("Content-Type", "text/html; charset=utf-8");
        exchange.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = exchange.getResponseBody()) {
            os.write(bytes);
        }
    }

    private static Map<String, String> parseForm(String raw) {
        Map<String, String> result = new HashMap<>();
        if (raw == null || raw.isBlank()) return result;
        for (String pair : raw.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0) {
                String k = URLDecoder.decode(pair.substring(0, eq), StandardCharsets.UTF_8);
                String v = URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8);
                result.put(k, v);
            }
        }
        return result;
    }

    private static String escapeHtml(String s) {
        return s.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;");
    }

    @Override
    public void close() {
        server.stop(0);
    }
}
