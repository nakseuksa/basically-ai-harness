package com.harness.coding;

import org.springframework.ai.support.ToolCallbacks;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;

import java.util.List;

/**
 * v11 Spring AI 2.0 本地代码沙箱工具集（组合模式：完整读写 = 只读工具 + 写入补丁工具）。
 */
public final class WorkspaceTools {
    private WorkspaceTools() {}

    public static List<ToolCallback> create(WorkspaceEnvironment env) {
        return List.of(ToolCallbacks.from(
                new ReadOnlyWorkspaceToolSet(env),
                new WriteWorkspaceToolSet(env)
        ));
    }

    public static List<ToolCallback> readOnly(WorkspaceEnvironment env) {
        return List.of(ToolCallbacks.from(new ReadOnlyWorkspaceToolSet(env)));
    }

    public static class ReadOnlyWorkspaceToolSet {
        private final WorkspaceEnvironment env;

        ReadOnlyWorkspaceToolSet(WorkspaceEnvironment env) {
            this.env = env;
        }

        @Tool(name = "list_files", description = "列出沙箱工作区内全部文件的相对路径")
        public String listFiles() {
            return env.listFiles();
        }

        @Tool(name = "grep_search", description = "使用正则表达式在工作区所有文件中搜索匹配行")
        public String grepSearch(@ToolParam(description = "要搜索的关键词或正则") String pattern) {
            return env.grepSearch(pattern);
        }

        @Tool(name = "read_file", description = "按行号读取文件内容（返回带行号前缀的代码）")
        public String readFile(
                @ToolParam(description = "工作区内的相对文件路径") String path,
                @ToolParam(description = "起始行号（可为空）", required = false) Integer startLine,
                @ToolParam(description = "结束行号（可为空）", required = false) Integer endLine
        ) {
            return env.readFile(path, startLine, endLine);
        }
    }

    public static class WriteWorkspaceToolSet {
        private final WorkspaceEnvironment env;

        WriteWorkspaceToolSet(WorkspaceEnvironment env) {
            this.env = env;
        }

        @Tool(name = "replace_in_file", description = "精确替换文件中的唯一代码片段（oldText 必须严格匹配 1 次）")
        public String replaceInFile(
                @ToolParam(description = "相对文件路径") String path,
                @ToolParam(description = "待替换的精确原始片段") String oldText,
                @ToolParam(description = "替换后的新片段") String newText
        ) {
            return env.replaceInFile(path, oldText, newText);
        }
    }
}
