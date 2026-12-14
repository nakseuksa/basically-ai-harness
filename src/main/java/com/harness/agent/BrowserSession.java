package com.harness.agent;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.microsoft.playwright.Browser;
import com.microsoft.playwright.BrowserContext;
import com.microsoft.playwright.BrowserType;
import com.microsoft.playwright.Locator;
import com.microsoft.playwright.Page;
import com.microsoft.playwright.Playwright;
import com.microsoft.playwright.options.LoadState;
import com.microsoft.playwright.options.WaitUntilState;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Locale;

/**
 * Playwright-backed browser environment — one isolated browser page per harness run.
 * Implements AutoCloseable so try-with-resources always closes Playwright and Chromium.
 */
public class BrowserSession implements BrowserEnvironment {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final int MAX_TEXT_CHARS = 4000;

    private final boolean headless;
    private Playwright playwright;
    private Browser browser;
    private BrowserContext context;
    private Page page;

    public BrowserSession() {
        this(resolveDefaultHeadless());
    }

    public BrowserSession(boolean headless) {
        this.headless = headless;
    }

    private static boolean resolveDefaultHeadless() {
        String env = EnvConfig.get("HEADLESS");
        if (env != null) {
            return !"false".equalsIgnoreCase(env.trim());
        }
        boolean isCi = System.getenv("CI") != null;
        boolean isLinux = System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("linux");
        boolean noDisplay = System.getenv("DISPLAY") == null || System.getenv("DISPLAY").isBlank();
        return isCi || (isLinux && noDisplay);
    }

    @Override
    public void open() {
        this.playwright = Playwright.create();
        BrowserType.LaunchOptions opts = new BrowserType.LaunchOptions().setHeadless(headless);
        String customExec = EnvConfig.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH");
        if (customExec != null && !customExec.isBlank()) {
            opts.setExecutablePath(Path.of(customExec.trim()));
        }
        try {
            this.browser = playwright.chromium().launch(opts);
        } catch (RuntimeException launchErr) {
            // 若未安装 Playwright 内置 Chromium，尝试回退到本机系统 Chrome
            Path sysChrome = Path.of("/usr/bin/google-chrome");
            if (customExec == null && Files.isExecutable(sysChrome)) {
                opts.setExecutablePath(sysChrome);
                this.browser = playwright.chromium().launch(opts);
            } else {
                playwright.close();
                playwright = null;
                throw launchErr;
            }
        }
        this.context = browser.newContext();
        this.page = context.newPage();
    }

    @Override
    public String navigate(String url) {
        ensureOpen();
        page.navigate(url, new Page.NavigateOptions()
                .setWaitUntil(WaitUntilState.DOMCONTENTLOADED)
                .setTimeout(15_000));
        return "Navigated to " + page.url();
    }

    @Override
    public String getUrl() {
        ensureOpen();
        return page.url();
    }

    @Override
    public String getText() {
        ensureOpen();
        String text = page.innerText("body");
        if (text == null) return "";
        if (text.length() > MAX_TEXT_CHARS) {
            return text.substring(0, MAX_TEXT_CHARS)
                    + "\n... [truncated " + (text.length() - MAX_TEXT_CHARS) + " chars]";
        }
        return text;
    }

    @Override
    public String fill(String selector, String value) {
        ensureOpen();
        page.fill(selector, value, new Page.FillOptions().setTimeout(5_000));
        return "Filled \"" + selector + "\"";
    }

    @Override
    public String click(String selector) {
        ensureOpen();
        // 使用短超时探测元素 id，避免选择器不存在时白白等待 Playwright 默认 30 秒超时
        String elementId = null;
        try {
            elementId = page.locator(selector).first()
                    .getAttribute("id", new Locator.GetAttributeOptions().setTimeout(2_000));
        } catch (Exception ignored) {
            // 交由下方 click() 给出准确超时/不可见错误
        }

        page.click(selector, new Page.ClickOptions().setTimeout(10_000));
        page.waitForLoadState(LoadState.LOAD,
                new Page.WaitForLoadStateOptions().setTimeout(10_000));

        String clicked = (elementId != null && !elementId.isBlank())
                ? "element id=\"" + elementId + "\""
                : "\"" + selector + "\"";
        return "Clicked " + clicked + " — now at " + page.url();
    }

    @Override
    public String getStories() {
        ensureOpen();
        Object raw = page.evaluate("""
                () => Array.from(document.querySelectorAll('.athing')).map((row, i) => {
                  const id = row.id;
                  const title = row.querySelector('.titleline a')?.textContent?.trim() ?? '(no title)';
                  const upvoteEl = document.querySelector('#up_' + id);
                  const alreadyVoted = upvoteEl?.classList.contains('nosee') ?? true;
                  return { rank: i + 1, id, title, alreadyVoted };
                })
                """);
        try {
            return JSON.writerWithDefaultPrettyPrinter().writeValueAsString(raw);
        } catch (Exception e) {
            throw new RuntimeException("Failed to serialize stories JSON", e);
        }
    }

    @Override
    public String hasClass(String selector, String className) {
        ensureOpen();
        String classes = page.locator(selector).first()
                .getAttribute("class", new Locator.GetAttributeOptions().setTimeout(5_000));
        boolean has = classes != null && java.util.Arrays.asList(classes.trim().split("\\s+")).contains(className);
        return has
                ? "\"" + selector + "\" has class \"" + className + "\""
                : "\"" + selector + "\" does not have class \"" + className + "\"";
    }

    @Override
    public void close() {
        if (browser != null) {
            browser.close();
            browser = null;
        }
        if (playwright != null) {
            playwright.close();
            playwright = null;
        }
        context = null;
        page = null;
    }

    private void ensureOpen() {
        if (page == null) {
            throw new IllegalStateException("BrowserSession is not open. Call open() first.");
        }
    }
}
