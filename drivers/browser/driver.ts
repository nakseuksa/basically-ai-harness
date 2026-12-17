import { KernelError } from "../../lib/errno.js";
import { ManagedDevice } from "../base/device.js";
import {
  createBrowserUrlValidator,
  PlaywrightBrowserSession,
  type BrowserBackend,
  type BrowserNavigationPolicy,
  type BrowserSessionOptions,
} from "./session.js";

function isBrowserBackend(
  value: BrowserBackend | BrowserSessionOptions
): value is BrowserBackend {
  return "open" in value && typeof value.open === "function";
}

/**
 * Kernel-managed browser device wrapping either a real Playwright session
 * or an injected mock BrowserBackend with active-op revocation (-ENODEV)
 * and mandatory navigation URL policy enforcement (-EACCES).
 */
export class BrowserDevice extends ManagedDevice {
  private readonly backend: BrowserBackend;
  private readonly validateUrl: ReturnType<typeof createBrowserUrlValidator>;

  constructor(
    backendOrOptions: BrowserBackend | BrowserSessionOptions = {},
    name: string = "browser",
    navigationPolicy?: BrowserNavigationPolicy
  ) {
    super(name, "browser");
    const effectivePolicy = isBrowserBackend(backendOrOptions)
      ? navigationPolicy
      : navigationPolicy ?? backendOrOptions.navigationPolicy;
    this.validateUrl = createBrowserUrlValidator(effectivePolicy);
    this.backend = isBrowserBackend(backendOrOptions)
      ? backendOrOptions
      : new PlaywrightBrowserSession({
          ...backendOrOptions,
          navigationPolicy: effectivePolicy,
        });
  }

  protected async onOpen(): Promise<void> {
    await this.backend.open();
  }

  protected async onClose(): Promise<void> {
    await this.backend.close();
  }

  navigate(url: string): Promise<string> {
    return this.withActive(() => {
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
      return this.backend.navigate(url);
    });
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
