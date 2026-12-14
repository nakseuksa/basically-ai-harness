package com.harness.support;

import com.harness.agent.BrowserEnvironment;

import java.util.ArrayList;
import java.util.List;

/**
 * In-memory BrowserEnvironment fake for offline harness testing without launching Chromium.
 */
public final class MockBrowserSession implements BrowserEnvironment {
    public boolean opened = false;
    public boolean closed = false;
    public String currentUrl = "about:blank";
    public final List<String[]> filled = new ArrayList<>();
    public final List<String> clicked = new ArrayList<>();
    public boolean redirectNextClickToLogin = false;

    @Override
    public void open() {
        this.opened = true;
    }

    @Override
    public String navigate(String url) {
        this.currentUrl = url;
        return "Navigated to " + url;
    }

    @Override
    public String getUrl() {
        return currentUrl;
    }

    @Override
    public String getText() {
        return "Hacker News front page";
    }

    @Override
    public String fill(String selector, String value) {
        filled.add(new String[]{selector, value});
        return "Filled \"" + selector + "\"";
    }

    @Override
    public String click(String selector) {
        clicked.add(selector);
        if (redirectNextClickToLogin) {
            redirectNextClickToLogin = false;
            currentUrl = "https://news.ycombinator.com/login?goto=news";
            return "Clicked \"" + selector + "\" — now at " + currentUrl;
        }
        currentUrl = "https://news.ycombinator.com/news";
        return "Clicked element id=\"up_42\" — now at " + currentUrl;
    }

    @Override
    public String getStories() {
        return """
                [
                  { "rank": 1, "id": "41", "title": "Already Voted Story", "alreadyVoted": true },
                  { "rank": 2, "id": "42", "title": "Show HN: Java LangChain4j Harness", "alreadyVoted": false }
                ]
                """;
    }

    @Override
    public String hasClass(String selector, String className) {
        return "\"" + selector + "\" has class \"" + className + "\"";
    }

    @Override
    public void close() {
        this.closed = true;
    }
}
