package com.harness.agent;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.microsoft.playwright.Browser;
import com.microsoft.playwright.BrowserContext;
import com.microsoft.playwright.BrowserType;
import com.microsoft.playwright.Page;
import com.microsoft.playwright.Playwright;
import com.microsoft.playwright.options.LoadState;
import com.microsoft.playwright.options.WaitUntilState;

/**
 * Playwright-backed browser environment — one isolated browser page per harness run.
 * Implements AutoCloseable so try-with-resources always closes Playwright and Chromium.
 */
public class BrowserSession implements BrowserEnvironment {
    private static final ObjectMapper JSON = new ObjectMapper();

    private final boolean headless;
    private Playwright playwright;
    private Browser browser;
    private BrowserContext context;
    private Page page;

    public BrowserSession() {
        this(false);
    }

    public BrowserSession(boolean headless) {
        this.headless = headless;
    }

    @Override
    public void open() {
        this.playwright = Playwright.create();
        this.browser = playwright.chromium().launch(
                new BrowserType.LaunchOptions().setHeadless(headless)
        );
        this.context = browser.newContext();
        this.page = context.newPage();
    }

    @Override
    public String navigate(String url) {
        ensureOpen();
        page.navigate(url, new Page.NavigateOptions()
                .setWaitUntil(WaitUntilState.DOMCONTENTLOADED)
                .setTimeout(15_000));
        return "Navigated to " + url;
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
        return text.length() > 4000 ? text.substring(0, 4000) : text;
    }

    @Override
    public String fill(String selector, String value) {
        ensureOpen();
        page.fill(selector, value);
        return "Filled \"" + selector + "\"";
    }

    @Override
    public String click(String selector) {
        ensureOpen();
        String elementId = page.locator(selector).first().getAttribute("id");

        page.click(selector, new Page.ClickOptions().setTimeout(10_000));
        page.waitForLoadState(LoadState.DOMCONTENTLOADED,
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
        String classes = page.locator(selector).first().getAttribute("class");
        boolean has = classes != null && java.util.Arrays.asList(classes.split("\\s+")).contains(className);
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
