import http from "node:http";
import type { AddressInfo } from "node:net";

export const DEMO_USER = "demo";
export const DEMO_PASS = "harness";

export interface LocalHnServerHandle {
  readonly baseUrl: string;
  isVoted(storyId: string): boolean;
  close(): Promise<void>;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function hasValidAuthCookie(cookieHeader: string | undefined): boolean {
  if (!cookieHeader) return false;
  return cookieHeader
    .split(";")
    .map((part) => part.trim())
    .some((pair) => {
      const eq = pair.indexOf("=");
      if (eq <= 0) return false;
      return (
        pair.slice(0, eq).trim() === "hn_auth" &&
        pair.slice(eq + 1).trim() === "ok"
      );
    });
}

/**
 * Zero-dependency local Hacker News HTTP sandbox (node:http):
 * - Replicates HN DOM structure (.athing, .titleline, .nosee CSS visibility)
 * - Validates story IDs (400) and unknown routes (404) (AUD-018)
 * - Redirects unauthenticated votes to /login?goto=vote&id=... and replays vote after login (AUD-002)
 */
export async function startLocalHnServer(): Promise<LocalHnServerHandle> {
  const stories = [
    { id: "101", title: "Already Voted: Classic Compilers Note" },
    { id: "102", title: "Show HN: Build an AI Agent Harness with Linux Kernel Architecture" },
    { id: "103", title: "Why Deterministic Guardrails Beat Prompt-Only Safety" },
  ];
  const validStoryIds = new Set<string>(stories.map((s) => s.id));
  const votedIds = new Set<string>(["101"]);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (url.pathname === "/" || url.pathname === "/news") {
      const rows = stories
        .map((s, idx) => {
          const cls = votedIds.has(s.id) ? "votearrow nosee" : "votearrow";
          return `<tr class="athing" id="${s.id}"><td>${idx + 1}.</td><td><a id="up_${s.id}" class="${cls}" href="/vote?id=${s.id}">▲</a></td><td class="titleline"><a href="#story-${s.id}">${escapeHtml(s.title)}</a></td></tr>`;
        })
        .join("\n");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html><head><meta charset="utf-8"><style>.nosee { visibility: hidden; pointer-events: none; }</style></head><body><h1>Local HN Sandbox</h1><table>${rows}</table></body></html>`
      );
      return;
    }

    if (url.pathname === "/vote") {
      const id = url.searchParams.get("id")?.trim() ?? "";
      if (!id || !validStoryIds.has(id)) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Invalid story id");
        return;
      }
      if (!hasValidAuthCookie(req.headers.cookie)) {
        res.writeHead(302, {
          Location: `/login?goto=vote&id=${encodeURIComponent(id)}`,
        });
        res.end();
        return;
      }
      votedIds.add(id);
      res.writeHead(302, { Location: "/news" });
      res.end();
      return;
    }

    if (url.pathname === "/login") {
      if (req.method === "POST") {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          const form = new URLSearchParams(body);
          if (form.get("acct") === DEMO_USER && form.get("pw") === DEMO_PASS) {
            const gotoAction = form.get("goto") ?? "";
            const voteId = form.get("id")?.trim() ?? "";
            if (gotoAction === "vote" && validStoryIds.has(voteId)) {
              votedIds.add(voteId);
            }
            res.writeHead(302, {
              "Set-Cookie": "hn_auth=ok; Path=/; HttpOnly",
              Location: "/news",
            });
            res.end();
          } else {
            res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
            res.end("<html><body>Bad login</body></html>");
          }
        });
        return;
      }
      const gotoParam = escapeHtml(url.searchParams.get("goto") ?? "");
      const idParam = escapeHtml(url.searchParams.get("id") ?? "");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Login</h1><form method="POST" action="/login"><input type="hidden" name="goto" value="${gotoParam}"><input type="hidden" name="id" value="${idParam}"><input name="acct"><input name="pw" type="password"><input type="submit" value="login"></form></body></html>`
      );
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    isVoted: (id: string) => votedIds.has(id),
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      ),
  };
}
