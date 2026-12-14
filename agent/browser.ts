import fs from "node:fs";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";

export type BrowserSessionOptions = {
  headless?: boolean;
  executablePath?: string;
};

const MAX_PAGE_TEXT_CHARS = 4000;

function resolveHeadless(explicit?: boolean): boolean {
  if (explicit !== undefined) return explicit;
  const envVal = process.env.HEADLESS?.trim().toLowerCase();
  if (envVal === "true" || envVal === "1") return true;
  if (envVal === "false" || envVal === "0") return false;
  if (process.env.CI) return true;
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return true;
  }
  return false;
}

export class BrowserSession {
  private browser: Browser | null = null;
  private page: Page | null = null;
  private readonly options: BrowserSessionOptions;

  constructor(options: BrowserSessionOptions = {}) {
    this.options = options;
  }

  async open(): Promise<void> {
    const headless = resolveHeadless(this.options.headless);
    const configuredExe =
      this.options.executablePath ?? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();

    if (configuredExe) {
      this.browser = await chromium.launch({ headless, executablePath: configuredExe });
    } else {
      try {
        this.browser = await chromium.launch({ headless });
      } catch (err) {
        const systemChrome = "/usr/bin/google-chrome";
        if (fs.existsSync(systemChrome)) {
          this.browser = await chromium.launch({ headless, executablePath: systemChrome });
        } else {
          throw err;
        }
      }
    }

    const context = await this.browser.newContext();
    this.page = await context.newPage();
  }

  async navigate(url: string): Promise<string> {
    await this.page!.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
    return `Navigated to ${url}`;
  }

  async getUrl(): Promise<string> {
    return this.page!.url();
  }

  async getText(): Promise<string> {
    const text = await this.page!.innerText("body");
    if (text.length <= MAX_PAGE_TEXT_CHARS) {
      return text;
    }
    const omitted = text.length - MAX_PAGE_TEXT_CHARS;
    return `${text.slice(0, MAX_PAGE_TEXT_CHARS)}\n... [truncated ${omitted} chars] ...`;
  }

  async fill(selector: string, value: string): Promise<string> {
    await this.page!.fill(selector, value, { timeout: 10000 });
    return `Filled "${selector}"`;
  }

  async click(selector: string): Promise<string> {
    // AUD-016：短超时探测元素 id，失败时不阻塞 30s 默认超时
    let elementId: string | null = null;
    try {
      elementId = await this.page!.locator(selector).first().getAttribute("id", { timeout: 2000 });
    } catch {
      elementId = null;
    }

    await this.page!.click(selector, { timeout: 10000 });
    // 等待点击触发的潜在跳转完成加载
    await this.page!.waitForLoadState("load", { timeout: 10000 }).catch(() => {});
    await this.page!.waitForLoadState("networkidle", { timeout: 1500 }).catch(() => {});

    const clicked = elementId ? `element id="${elementId}"` : `"${selector}"`;
    return `Clicked ${clicked} — now at ${this.page!.url()}`;
  }

  // Returns a structured list of HN front-page stories so the agent can
  // correlate story IDs, titles, ranks, and voted status precisely.
  async getStories(): Promise<string> {
    const stories = await this.page!.evaluate(() => {
      return Array.from(document.querySelectorAll(".athing")).map((row, i) => {
        const id = row.id;
        const title = row.querySelector(".titleline a")?.textContent?.trim() ?? "(no title)";
        const upvoteEl = document.querySelector(`#up_${id}`);
        const alreadyVoted = upvoteEl?.classList.contains("nosee") ?? true;
        return { rank: i + 1, id, title, alreadyVoted };
      });
    });
    return JSON.stringify(stories, null, 2);
  }

  async hasClass(selector: string, className: string): Promise<string> {
    const el = this.page!.locator(selector).first();
    const classes = (await el.getAttribute("class", { timeout: 5000 })) ?? "";
    // AUD-016：按任意空白符切分 class 列表，避免多空格/换行导致漏判
    const has = classes.trim().split(/\s+/).includes(className);
    return has
      ? `"${selector}" has class "${className}"`
      : `"${selector}" does not have class "${className}"`;
  }

  async close(): Promise<void> {
    await this.browser?.close();
    this.browser = null;
    this.page = null;
  }
}
