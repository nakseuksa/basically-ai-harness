import fs from "node:fs";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { KernelError } from "../../lib/errno.js";

export interface BrowserUrlValidationContext {
  readonly resourceType: string;
  readonly isNavigation: boolean;
}

export interface BrowserNavigationPolicy {
  /** Allowed URL protocols (default: ["http:", "https:"]). Blocks file:, chrome:, data:, javascript:, etc. */
  readonly allowedProtocols?: readonly string[];
  /** Optional strict origin allowlist (scheme://host[:port]). Matched origins are explicitly permitted. */
  readonly allowedOrigins?: readonly string[];
  /** Optional strict hostname allowlist. Matched hosts are explicitly permitted. */
  readonly allowedHosts?: readonly string[];
  /** Allow loopback targets (localhost, 127.0.0.0/8, ::1). Default: false unless explicitly matched in allowedOrigins/allowedHosts. */
  readonly allowLoopback?: boolean;
  /** Allow RFC1918 / link-local / cloud metadata private networks. Default: false unless explicitly matched in allowedOrigins/allowedHosts. */
  readonly allowPrivateNetwork?: boolean;
  /** Optional additional custom validator. */
  readonly validateUrl?: (url: URL, ctx: BrowserUrlValidationContext) => boolean;
}

export interface BrowserSessionOptions {
  readonly headless?: boolean;
  readonly executablePath?: string;
  readonly navigationPolicy?: BrowserNavigationPolicy;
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
const METADATA_HOSTS = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] as const;
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

function extractMappedIpv4FromIpv6(
  ipv6: string
): [number, number, number, number] | null {
  const lower = ipv6.toLowerCase();
  const idx = lower.indexOf("::ffff:");
  if (idx !== 0) return null;
  const tail = lower.slice("::ffff:".length);
  const dotted = parseIpv4Octets(tail);
  if (dotted) return dotted;
  const hexPair = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
  if (!hexPair) return null;
  const hi = parseInt(hexPair[1]!, 16);
  const lo = parseInt(hexPair[2]!, 16);
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

function classifyHost(rawHostname: string): { loopback: boolean; privateNet: boolean } {
  const host = rawHostname.toLowerCase().replace(/\.$/, "");

  if (host === "localhost" || host.endsWith(".localhost")) {
    return { loopback: true, privateNet: true };
  }
  if (METADATA_HOSTS.has(host)) {
    return { loopback: false, privateNet: true };
  }

  const ipv4 = parseIpv4Octets(host);
  if (ipv4) {
    return classifyIpv4(ipv4);
  }

  if (host.startsWith("[") && host.endsWith("]")) {
    const inner = host.slice(1, -1);
    if (inner === "::1" || inner === "0:0:0:0:0:0:0:1") {
      return { loopback: true, privateNet: true };
    }
    if (inner === "::" || inner === "0:0:0:0:0:0:0:0") {
      return { loopback: false, privateNet: true };
    }
    const mapped = extractMappedIpv4FromIpv6(inner);
    if (mapped) {
      return classifyIpv4(mapped);
    }
    const firstSegment = inner.split(":")[0] ?? "";
    const firstWord = parseInt(firstSegment, 16);
    if (!Number.isNaN(firstWord)) {
      // fc00::/7 (Unique Local Address) or fe80::/10 (Link-Local)
      if ((firstWord & 0xfe00) === 0xfc00 || (firstWord & 0xffc0) === 0xfe80) {
        return { loopback: false, privateNet: true };
      }
    }
  }

  return { loopback: false, privateNet: false };
}

function classifyIpv4(
  octets: [number, number, number, number]
): { loopback: boolean; privateNet: boolean } {
  const [a, b] = octets;
  if (a === 127) {
    return { loopback: true, privateNet: true };
  }
  if (
    a === 0 || // 0.0.0.0/8 unspecified
    a === 10 || // 10.0.0.0/8 RFC1918
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 RFC1918
    (a === 192 && b === 168) || // 192.168.0.0/16 RFC1918
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local / cloud metadata
    (a === 100 && b >= 64 && b <= 127) // 100.64.0.0/10 CGNAT
  ) {
    return { loopback: false, privateNet: true };
  }
  return { loopback: false, privateNet: false };
}

export function createBrowserUrlValidator(
  policy: BrowserNavigationPolicy = {}
): (rawUrl: string, ctx?: BrowserUrlValidationContext) => {
  readonly allow: true;
  readonly parsed: URL;
} | {
  readonly allow: false;
  readonly reason: string;
} {
  const allowedProtocols = new Set(
    (policy.allowedProtocols ?? ["http:", "https:"]).map((p) => p.toLowerCase())
  );
  const allowedOrigins = policy.allowedOrigins
    ? new Set(
        policy.allowedOrigins.map((origin) => {
          try {
            return new URL(origin).origin.toLowerCase();
          } catch {
            return origin.toLowerCase();
          }
        })
      )
    : null;
  const allowedHosts = policy.allowedHosts
    ? new Set(policy.allowedHosts.map((h) => h.toLowerCase().replace(/\.$/, "")))
    : null;

  return (
    rawUrl: string,
    ctx: BrowserUrlValidationContext = {
      resourceType: "document",
      isNavigation: true,
    }
  ) => {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { allow: false, reason: `Invalid URL "${rawUrl}"` };
    }

    if (!allowedProtocols.has(parsed.protocol.toLowerCase())) {
      return {
        allow: false,
        reason: `Protocol "${parsed.protocol}" is blocked by browser navigation policy`,
      };
    }

    const normalizedHost = parsed.hostname.toLowerCase().replace(/\.$/, "");
    let explicitlyAllowed = false;

    if (allowedOrigins !== null) {
      if (!allowedOrigins.has(parsed.origin.toLowerCase())) {
        return {
          allow: false,
          reason: `Origin "${parsed.origin}" is not in allowedOrigins`,
        };
      }
      explicitlyAllowed = true;
    }

    if (allowedHosts !== null) {
      if (!allowedHosts.has(normalizedHost)) {
        return {
          allow: false,
          reason: `Host "${parsed.hostname}" is not in allowedHosts`,
        };
      }
      explicitlyAllowed = true;
    }

    if (!explicitlyAllowed) {
      const { loopback, privateNet } = classifyHost(parsed.hostname);
      if (loopback && !policy.allowLoopback) {
        return {
          allow: false,
          reason: `Loopback host "${parsed.hostname}" is blocked by browser navigation policy`,
        };
      }
      if (privateNet && !loopback && !policy.allowPrivateNetwork) {
        return {
          allow: false,
          reason: `Private/metadata network host "${parsed.hostname}" is blocked by browser navigation policy`,
        };
      }
    }

    if (policy.validateUrl && !policy.validateUrl(parsed, ctx)) {
      return {
        allow: false,
        reason: `URL "${parsed.href}" rejected by custom browser navigation validator`,
      };
    }

    return { allow: true, parsed };
  };
}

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
 * Generic Playwright browser session driver (with AUD-016 timeout & class-split hardening,
 * network-level URL policy enforcement via context.route, and partial-open cleanup).
 */
export class PlaywrightBrowserSession implements BrowserBackend {
  private browser: Browser | null = null;
  private page: Page | null = null;
  private readonly options: BrowserSessionOptions;
  private readonly validateUrl: ReturnType<typeof createBrowserUrlValidator>;

  constructor(options: BrowserSessionOptions = {}) {
    this.options = options;
    this.validateUrl = createBrowserUrlValidator(options.navigationPolicy);
  }

  async open(): Promise<void> {
    const headless = resolveHeadless(this.options.headless);
    const configuredExe =
      this.options.executablePath ??
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();

    let launched: Browser;
    if (configuredExe) {
      launched = await chromium.launch({
        headless,
        executablePath: configuredExe,
      });
    } else {
      try {
        launched = await chromium.launch({ headless });
      } catch (err) {
        const systemCandidates = [
          "/usr/bin/google-chrome",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
        ];
        const fallbackExe = systemCandidates.find((p) => fs.existsSync(p));
        if (fallbackExe) {
          launched = await chromium.launch({
            headless,
            executablePath: fallbackExe,
          });
        } else {
          throw err;
        }
      }
    }

    try {
      const context = await launched.newContext();
      await context.route("**/*", (route) => {
        const req = route.request();
        const check = this.validateUrl(req.url(), {
          resourceType: req.resourceType(),
          isNavigation: req.isNavigationRequest(),
        });
        if (!check.allow) {
          return route.abort("blockedbyclient");
        }
        return route.continue();
      });
      const page = await context.newPage();
      this.browser = launched;
      this.page = page;
    } catch (err) {
      await launched.close().catch(() => {});
      this.browser = null;
      this.page = null;
      throw err;
    }
  }

  async navigate(url: string): Promise<string> {
    const check = this.validateUrl(url, {
      resourceType: "document",
      isNavigation: true,
    });
    if (!check.allow) {
      throw new KernelError(
        "EACCES",
        `Security violation: browser navigation blocked -> ${check.reason}`
      );
    }
    await this.page!.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
    return `Navigated to ${this.page!.url()}`;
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
