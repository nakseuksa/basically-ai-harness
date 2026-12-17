import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  attachToolCapabilities,
  type KernelToolDefinition,
} from "../base/device.js";
import type { BrowserDevice } from "./driver.js";

function textResult(text: string) {
  return {
    content: [{ type: "text" as const, text }],
    details: {},
  };
}

/**
 * Pure domain-agnostic browser syscall tools.
 * Contains zero application-specific (e.g., Hacker News) hooks or DOM assumptions.
 */
export function createBrowserTools(
  device: BrowserDevice
): KernelToolDefinition[] {
  return [
    attachToolCapabilities(
      defineTool({
        name: "browser_navigate",
        label: "Browser Navigate",
        description: "Navigate the browser to a URL.",
        promptSnippet: "Navigate the browser to a URL",
        parameters: Type.Object({
          url: Type.String({ description: "The URL to navigate to." }),
        }),
        executionMode: "sequential",
        annotations: { openWorldHint: true },
        execute: async (_id, { url }) => textResult(await device.navigate(url)),
      }),
      ["net:write"]
    ),

    attachToolCapabilities(
      defineTool({
        name: "browser_url",
        label: "Browser URL",
        description:
          "Get the URL of the current page. Use this to detect redirects (e.g. being sent to a login page).",
        promptSnippet: "Get the current browser URL",
        parameters: Type.Object({}),
        executionMode: "sequential",
        annotations: { readOnlyHint: true },
        execute: async () => textResult(await device.getUrl()),
      }),
      ["net:read"]
    ),

    attachToolCapabilities(
      defineTool({
        name: "browser_get_text",
        label: "Browser Get Text",
        description: "Get the visible text content of the current page.",
        promptSnippet: "Read visible text from the current page",
        parameters: Type.Object({}),
        executionMode: "sequential",
        annotations: { readOnlyHint: true },
        execute: async () => textResult(await device.getText()),
      }),
      ["net:read"]
    ),

    attachToolCapabilities(
      defineTool({
        name: "browser_fill",
        label: "Browser Fill",
        description: "Fill in an input field on the current page.",
        promptSnippet: "Fill an input field by CSS selector",
        parameters: Type.Object({
          selector: Type.String({
            description: 'CSS selector for the input, e.g. "input[name=\'acct\']"',
          }),
          value: Type.String({ description: "The value to type into the field." }),
        }),
        executionMode: "sequential",
        annotations: { openWorldHint: true },
        execute: async (_id, { selector, value }) =>
          textResult(await device.fill(selector, value)),
      }),
      ["net:write"]
    ),

    attachToolCapabilities(
      defineTool({
        name: "browser_click",
        label: "Browser Click",
        description:
          "Click an element on the current page. Also waits for any navigation that results from the click.",
        promptSnippet: "Click an element by CSS selector",
        parameters: Type.Object({
          selector: Type.String({
            description: 'CSS selector, e.g. "input[type=\'submit\']"',
          }),
        }),
        executionMode: "sequential",
        annotations: { openWorldHint: true },
        execute: async (_id, { selector }) => textResult(await device.click(selector)),
      }),
      ["net:write"]
    ),

    attachToolCapabilities(
      defineTool({
        name: "browser_has_class",
        label: "Browser Has Class",
        description:
          "Check whether the first element matching a selector has a specific CSS class.",
        promptSnippet: "Check whether an element has a specific CSS class",
        parameters: Type.Object({
          selector: Type.String({
            description: "CSS selector for the element to check.",
          }),
          className: Type.String({
            description: "The CSS class name to look for.",
          }),
        }),
        executionMode: "sequential",
        annotations: { readOnlyHint: true },
        execute: async (_id, { selector, className }) =>
          textResult(await device.hasClass(selector, className)),
      }),
      ["net:read"]
    ),
  ];
}
