import fs from "node:fs";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";

export interface BrowserSessionOptions {
  readonly headless?: boolean;
  readonly executablePath?: string;
}

/**
 * Pure domain-agnostic browser backend interface (no HN or app-specific methods).
 */
export interface BrowserBackend {
  open(): Promise<void>;
  navigate(url: string): Promise<string>;
  getUrl(): Promise<string>;
  getText(): Promise<string>;
  fill(selector: string, value: string): Promise<string>;
  click(selector: string): Promise<string>;
  hasClass(selector: string, className: string): Promise<string>;
  evaluate<T>(fn: () => T): Promise<T>;
  close(): Promise<void>;
}

const MAX_PAGE_TEXT_CHARS = 4000;

function resolveHeadless(explicit?: boolean): boolean {
  if (explicit !== undefined) return explicit;
  const envVal = process.env.HEADLESS?.trim().toLowerCase();
  if (envVal === "true" || envVal === "1") return true;
  if (envVal === "false" || envVal === "0") return false;
  if (process.env.CI) return true;
  if (
    process.platform === "linux" &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY
  ) {
    return true;
  }
  return false;
}

/**
 * Generic Playwright browser session driver (with AUD-016 timeout & class-split hardening).
 */
export class PlaywrightBrowserSession implements BrowserBackend {
  private browser: Browser | null = null;
  private page: Page | null = null;
  private readonly options: BrowserSessionOptions;

  constructor(options: BrowserSessionOptions = {}) {
    this.options = options;
  }

  async open(): Promise<void> {
    const headless = resolveHeadless(this.options.headless);
    const configuredExe =
      this.options.executablePath ??
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();

    if (configuredExe) {
      this.browser = await chromium.launch({
        headless,
        executablePath: configuredExe,
      });
    } else {
      try {
        this.browser = await chromium.launch({ headless });
      } catch (err) {
        const systemCandidates = [
          "/usr/bin/google-chrome",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
        ];
        const fallbackExe = systemCandidates.find((p) => fs.existsSync(p));
        if (fallbackExe) {
          this.browser = await chromium.launch({
            headless,
            executablePath: fallbackExe,
          });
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
    // AUD-016: short timeout probe for element id so missing attributes never stall 30s
    let elementId: string | null = null;
    try {
      elementId = await this.page!
        .locator(selector)
        .first()
        .getAttribute("id", { timeout: 2000 });
    } catch {
      elementId = null;
    }

    await this.page!.click(selector, { timeout: 10000 });
    await this.page!.waitForLoadState("load", { timeout: 10000 }).catch(() => {});
    await this.page!
      .waitForLoadState("networkidle", { timeout: 1500 })
      .catch(() => {});

    const clicked = elementId ? `element id="${elementId}"` : `"${selector}"`;
    return `Clicked ${clicked} — now at ${this.page!.url()}`;
  }

  async hasClass(selector: string, className: string): Promise<string> {
    const el = this.page!.locator(selector).first();
    const classes = (await el.getAttribute("class", { timeout: 5000 })) ?? "";
    // AUD-016: split on arbitrary whitespace
    const has = classes.trim().split(/\s+/).includes(className);
    return has
      ? `"${selector}" has class "${className}"`
      : `"${selector}" does not have class "${className}"`;
  }

  async evaluate<T>(fn: () => T): Promise<T> {
    return this.page!.evaluate(fn);
  }

  async close(): Promise<void> {
    await this.browser?.close();
    this.browser = null;
    this.page = null;
  }
}
