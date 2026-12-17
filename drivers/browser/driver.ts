import { ManagedDevice } from "../base/device.js";
import {
  PlaywrightBrowserSession,
  type BrowserBackend,
  type BrowserSessionOptions,
} from "./session.js";

function isBrowserBackend(
  value: BrowserBackend | BrowserSessionOptions
): value is BrowserBackend {
  return "open" in value && typeof value.open === "function";
}

/**
 * Kernel-managed browser device wrapping either a real Playwright session
 * or an injected mock BrowserBackend with active-op revocation (-ENODEV).
 */
export class BrowserDevice extends ManagedDevice {
  private readonly backend: BrowserBackend;

  constructor(
    backendOrOptions: BrowserBackend | BrowserSessionOptions = {},
    name: string = "browser"
  ) {
    super(name, "browser");
    this.backend = isBrowserBackend(backendOrOptions)
      ? backendOrOptions
      : new PlaywrightBrowserSession(backendOrOptions);
  }

  protected async onOpen(): Promise<void> {
    await this.backend.open();
  }

  protected async onClose(): Promise<void> {
    await this.backend.close();
  }

  navigate(url: string): Promise<string> {
    return this.withActive(() => this.backend.navigate(url));
  }

  getUrl(): Promise<string> {
    return this.withActive(() => this.backend.getUrl());
  }

  getText(): Promise<string> {
    return this.withActive(() => this.backend.getText());
  }

  fill(selector: string, value: string): Promise<string> {
    return this.withActive(() => this.backend.fill(selector, value));
  }

  click(selector: string): Promise<string> {
    return this.withActive(() => this.backend.click(selector));
  }

  hasClass(selector: string, className: string): Promise<string> {
    return this.withActive(() => this.backend.hasClass(selector, className));
  }

  evaluate<T>(fn: () => T): Promise<T> {
    return this.withActive(() => this.backend.evaluate(fn));
  }
}
