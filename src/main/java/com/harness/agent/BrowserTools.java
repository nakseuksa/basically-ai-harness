package com.harness.agent;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import dev.langchain4j.agent.tool.P;
import dev.langchain4j.agent.tool.Tool;

import java.util.List;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * v09 浏览器工具注册表：所有工具均绑定到由 Harness 托管的 BrowserEnvironment，
 * 工具自身绝不打开或关闭浏览器，严格遵守“环境归 Harness 管”的架构边界。
 */
public final class BrowserTools {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Pattern UPVOTE_ID_PATTERN = Pattern.compile("up_(\\d+)");
    // 同时兼容真实 Hacker News 与内置本地靶场 LocalHnServer (127.0.0.1 / localhost)，并允许可选 query/hash
    public static final Pattern FRONTPAGE_PATTERN =
            Pattern.compile("(?:news\\.ycombinator\\.com|127\\.0\\.0\\.1:\\d+|localhost:\\d+)/(news)?(?:[?#].*)?$");

    public record StorySummary(int rank, String id, String title, boolean alreadyVoted) {}

    public record ToolHooks(
            Consumer<String> onUpvoteSuccess,
            Consumer<List<StorySummary>> onStoriesLoaded
    ) {
        public static ToolHooks none() {
            return new ToolHooks(null, null);
        }
    }

    private final BrowserEnvironment session;
    private final ToolHooks hooks;
    private final java.util.Set<String> knownAlreadyVotedIds = java.util.concurrent.ConcurrentHashMap.newKeySet();

    private BrowserTools(BrowserEnvironment session, ToolHooks hooks) {
        this.session = session;
        this.hooks = hooks != null ? hooks : ToolHooks.none();
    }

    public static List<ToolDefinition> create(BrowserEnvironment session) {
        return create(session, ToolHooks.none());
    }

    public static List<ToolDefinition> create(BrowserEnvironment session, ToolHooks hooks) {
        return ToolDefinition.fromAnnotated(new BrowserTools(session, hooks));
    }

    @Tool(name = "browser_navigate", value = "Navigate the browser to a URL.")
    public String browserNavigate(@P("The URL to navigate to.") String url) {
        return session.navigate(url);
    }

    @Tool(
            name = "browser_url",
            value = "Get the URL of the current page. Use this to detect redirects (e.g. being sent to a login page)."
    )
    public String browserUrl() {
        return session.getUrl();
    }

    @Tool(name = "browser_get_text", value = "Get the visible text content of the current page.")
    public String browserGetText() {
        return session.getText();
    }

    @Tool(name = "browser_fill", value = "Fill in an input field on the current page.")
    public String browserFill(
            @P("CSS selector for the input, e.g. \"input[name='acct']\"") String selector,
            @P("The value to type into the field.") String value
    ) {
        return session.fill(selector, value);
    }

    @Tool(
            name = "browser_click",
            value = "Click an element on the current page. Also waits for any navigation that results from the click."
    )
    public String browserClick(
            @P("CSS selector, e.g. \"input[type='submit']\"") String selector
    ) {
        String result = session.click(selector);
        if (hooks.onUpvoteSuccess() != null
                && selector != null
                && selector.contains("up_")
                && FRONTPAGE_PATTERN.matcher(result).find()) {
            Matcher matcher = UPVOTE_ID_PATTERN.matcher(selector);
            if (matcher.find()) {
                String storyId = matcher.group(1);
                // 防止点击原本已投票的陷阱文章（alreadyVoted=true）误触发 SUCCESS 提前终止
                if (!knownAlreadyVotedIds.contains(storyId)) {
                    hooks.onUpvoteSuccess().accept(storyId);
                }
            }
        }
        return result;
    }

    @Tool(
            name = "browser_get_stories",
            value = "Get a structured list of stories on the current page — rank, story ID, title, and whether you've already voted. Use this instead of browser_get_text to accurately identify which story to upvote."
    )
    public String browserGetStories() {
        String result = session.getStories();
        try {
            List<StorySummary> stories = JSON.readValue(result, new TypeReference<>() {});
            knownAlreadyVotedIds.clear();
            for (StorySummary s : stories) {
                if (s.alreadyVoted() && s.id() != null) {
                    knownAlreadyVotedIds.add(s.id());
                }
            }
            if (hooks.onStoriesLoaded() != null) {
                hooks.onStoriesLoaded().accept(stories);
            }
        } catch (Exception ignored) {
            // Keep raw string result even if page was not HN-formatted
        }
        return result;
    }

    @Tool(
            name = "browser_has_class",
            value = "Check whether the first element matching a selector has a specific CSS class. Use this to verify upvote state: check if a[id='up_12345'] has class 'nosee' before and after clicking."
    )
    public String browserHasClass(
            @P("CSS selector for the element to check.") String selector,
            @P("The CSS class name to look for.") String className
    ) {
        return session.hasClass(selector, className);
    }
}
