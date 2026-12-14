import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { WorkspaceEnvironment } from "./workspace-env.js";

export function createReadOnlyWorkspaceTools(env: WorkspaceEnvironment) {
  return [
    defineTool({
      name: "list_files",
      label: "List Files",
      description: "列出沙箱工作区内全部文件相对路径",
      parameters: Type.Object({}),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async () => ({
        content: [{ type: "text", text: await env.listFiles() }],
        details: {},
      }),
    }),
    defineTool({
      name: "grep_search",
      label: "Grep Search",
      description: "按正则在工作区搜索匹配行（文件:行号:内容）",
      parameters: Type.Object({ pattern: Type.String() }),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async (_id, { pattern }) => ({
        content: [{ type: "text", text: await env.grepSearch(pattern) }],
        details: {},
      }),
    }),
    defineTool({
      name: "read_file",
      label: "Read File",
      description: "带行号读取工作区文件内容",
      parameters: Type.Object({
        path: Type.String(),
        startLine: Type.Optional(Type.Number()),
        endLine: Type.Optional(Type.Number()),
      }),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async (_id, { path, startLine, endLine }) => ({
        content: [{ type: "text", text: await env.readFile(path, startLine, endLine) }],
        details: {},
      }),
    }),
  ];
}

export function createWorkspaceTools(env: WorkspaceEnvironment) {
  return [
    ...createReadOnlyWorkspaceTools(env),
    defineTool({
      name: "replace_in_file",
      label: "Replace In File",
      description: "精确替换文件中的唯一片段（oldText 必须严格匹配 1 次）",
      parameters: Type.Object({
        path: Type.String(),
        oldText: Type.String(),
        newText: Type.String(),
      }),
      executionMode: "sequential",
      execute: async (_id, { path, oldText, newText }) => ({
        content: [{ type: "text", text: await env.replaceInFile(path, oldText, newText) }],
        details: {},
      }),
    }),
  ];
}
