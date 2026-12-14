package com.harness.agent;

import org.springframework.ai.support.ToolCallbacks;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;

import java.util.List;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * v09 Spring AI 2.0 浏览器工具集（支持真实 HN 与内置本地靶场 LocalHnServer）。
 */
public final class BrowserTools {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Pattern UPVOTE_ID_PATTERN = Pattern.compile("up_(\\d+)");
    public static final Pattern FRONTPAGE_PATTERN =
            Pattern.compile("(?:news\\.ycombinator\\.com|127\\.0\\.0\\.1:\\d+|localhost:\\d+)/(news)?(?:[?#].*)?$");

    public record StorySummary(int rank, String id, String title, boolean alreadyVoted) {}

    public record ToolHooks(
            Consumer<String> onUpvoteSuccess,
            Consumer<List<StorySummary>> onStoriesLoaded
    ) {
        public static ToolHooks none() {
            return new ToolHooks(null, null);
        }
    }

    private final BrowserEnvironment session;
    private final ToolHooks hooks;
    private final java.util.Set<String> knownAlreadyVotedIds = java.util.concurrent.ConcurrentHashMap.newKeySet();

    private BrowserTools(BrowserEnvironment session, ToolHooks hooks) {
        this.session = session;
        this.hooks = hooks != null ? hooks : ToolHooks.none();
    }

    public static List<ToolCallback> create(BrowserEnvironment session) {
        return create(session, ToolHooks.none());
    }

    public static List<ToolCallback> create(BrowserEnvironment session, ToolHooks hooks) {
        return List.of(ToolCallbacks.from(new BrowserTools(session, hooks)));
    }

    @Tool(name = "browser_navigate", description = "Navigate the browser to a URL.")
    public String browserNavigate(@ToolParam(description = "The URL to navigate to.") String url) {
        return session.navigate(url);
    }

    @Tool(name = "browser_url", description = "Get the URL of the current page.")
    public String browserUrl() {
        return session.getUrl();
    }

    @Tool(name = "browser_get_text", description = "Get the visible text content of the current page.")
    public String browserGetText() {
        return session.getText();
    }

    @Tool(name = "browser_fill", description = "Fill in an input field on the current page.")
    public String browserFill(
            @ToolParam(description = "CSS selector for the input") String selector,
            @ToolParam(description = "The value to type into the field.") String value
    ) {
        return session.fill(selector, value);
    }

    @Tool(name = "browser_click", description = "Click an element on the current page.")
    public String browserClick(@ToolParam(description = "CSS selector") String selector) {
        String result = session.click(selector);
        if (hooks.onUpvoteSuccess() != null
                && selector != null
                && selector.contains("up_")
                && FRONTPAGE_PATTERN.matcher(result).find()) {
            Matcher matcher = UPVOTE_ID_PATTERN.matcher(selector);
            if (matcher.find()) {
                String storyId = matcher.group(1);
                if (!knownAlreadyVotedIds.contains(storyId)) {
                    hooks.onUpvoteSuccess().accept(storyId);
                }
            }
        }
        return result;
    }

    @Tool(name = "browser_get_stories", description = "Get a structured JSON list of stories on the current page.")
    public String browserGetStories() {
        String result = session.getStories();
        try {
            List<StorySummary> stories = JSON.readValue(result, new TypeReference<>() {});
            knownAlreadyVotedIds.clear();
            for (StorySummary s : stories) {
                if (s.alreadyVoted() && s.id() != null) {
                    knownAlreadyVotedIds.add(s.id());
                }
            }
            if (hooks.onStoriesLoaded() != null) {
                hooks.onStoriesLoaded().accept(stories);
            }
        } catch (Exception ignored) {
            // Keep raw result
        }
        return result;
    }

    @Tool(name = "browser_has_class", description = "Check whether an element has a specific CSS class.")
    public String browserHasClass(
            @ToolParam(description = "CSS selector") String selector,
            @ToolParam(description = "CSS class name") String className
    ) {
        return session.hasClass(selector, className);
    }
}
