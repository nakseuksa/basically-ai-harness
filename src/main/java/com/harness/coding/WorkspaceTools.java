package com.harness.coding;

import com.harness.agent.ToolDefinition;
import dev.langchain4j.agent.tool.P;
import dev.langchain4j.agent.tool.Tool;

import java.util.List;

/**
 * v11 Coding Harness 工具集（绑定到 WorkspaceEnvironment）：
 *  - `create(env)`   : 完整读写工具（list_files / grep_search / read_file / replace_in_file）
 *  - `readOnly(env)` : 只读探索工具（供只读审计或 v12 子智能体使用，从源头杜绝误改文件）
 */
public final class WorkspaceTools {
    private WorkspaceTools() {}

    public static List<ToolDefinition> create(WorkspaceEnvironment env) {
        return ToolDefinition.fromAnnotated(new FullWorkspaceToolSet(env));
    }

    public static List<ToolDefinition> readOnly(WorkspaceEnvironment env) {
        return ToolDefinition.fromAnnotated(new ReadOnlyWorkspaceToolSet(env));
    }

    public static class ReadOnlyWorkspaceToolSet {
        protected final WorkspaceEnvironment env;

        protected ReadOnlyWorkspaceToolSet(WorkspaceEnvironment env) {
            this.env = env;
        }

        @Tool(name = "list_files", value = "列出沙箱工作区内全部文件的相对路径")
        public String listFiles() {
            return env.listFiles();
        }

        @Tool(name = "grep_search", value = "使用正则表达式在工作区所有文件中搜索匹配行，返回 文件:行号:内容")
        public String grepSearch(@P("要搜索的关键词或正则表达式") String pattern) {
            return env.grepSearch(pattern);
        }

        @Tool(name = "read_file", value = "按行号读取文件内容（返回带行号前缀的代码）。startLine 与 endLine 可为空表示读取全文")
        public String readFile(
                @P("工作区内的相对文件路径，例如 src/Pricing.java") String path,
                @P("起始行号（1-based，可为 null）") Integer startLine,
                @P("结束行号（1-based，可为 null）") Integer endLine
        ) {
            return env.readFile(path, startLine, endLine);
        }
    }

    public static class FullWorkspaceToolSet extends ReadOnlyWorkspaceToolSet {
        protected FullWorkspaceToolSet(WorkspaceEnvironment env) {
            super(env);
        }

        @Tool(
                name = "replace_in_file",
                value = "精确替换文件中的唯一代码片段。要求 oldText 在文件中必须严格出现恰好 1 次，否则报错提示补充上下文。"
        )
        public String replaceInFile(
                @P("工作区内的相对文件路径") String path,
                @P("待替换的原始精确文本片段（必须在文件中唯一匹配）") String oldText,
                @P("替换后的新文本片段") String newText
        ) {
            return env.replaceInFile(path, oldText, newText);
        }
    }
}
