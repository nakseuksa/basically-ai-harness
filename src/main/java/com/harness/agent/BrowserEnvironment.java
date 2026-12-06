package com.harness.agent;

/**
 * Environment boundary owned by the Agent Harness.
 * Implements AutoCloseable so the harness manages browser lifecycle cleanly
 * via Java try-with-resources — tools never open or close the browser.
 */
public interface BrowserEnvironment extends AutoCloseable {
    void open();

    String navigate(String url);

    String getUrl();

    String getText();

    String fill(String selector, String value);

    String click(String selector);

    String getStories();

    String hasClass(String selector, String className);

    @Override
    void close();
}
