package com.harness;

import com.harness.agent.AgentHarness;
import com.harness.agent.Guardrail;
import com.harness.coding.CodingHarness;
import com.harness.coding.WorkspaceEnvironment;
import com.harness.support.FauxChatModel;
import dev.langchain4j.data.message.ToolExecutionResultMessage;
import dev.langchain4j.data.message.UserMessage;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.atomic.AtomicReference;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 11 课：第二实战环境 —— 本地代码沙箱 Coding Harness（安全边界 / 唯一补丁防呆 / 反馈修复闭环）
 */
@DisplayName("Lesson 11: 本地代码沙箱 Coding Harness")
class Lesson11CodingWorkspaceHarnessTest {

    @Test
    @DisplayName("11.1 安全沙箱边界：拦截 ../ 路径穿越攻击，且唯一匹配校验拦截模糊替换")
    void workspaceSandboxSecurityAndUniqueMatchGuard(@TempDir Path tempDir) throws Exception {
        Path appFile = tempDir.resolve("src/App.java");
        Files.createDirectories(appFile.getParent());
        Files.writeString(appFile, "int a = 1;\nint b = 1;\n", StandardCharsets.UTF_8);

        try (WorkspaceEnvironment env = new WorkspaceEnvironment(tempDir)) {
            // 1. 路径穿越必须抛出 SecurityException
            assertThrows(SecurityException.class, () -> env.readFile("../../etc/passwd", null, null));

            // 2. oldText 出现 2 次时拒绝模糊替换，提示补充上下文
            IllegalArgumentException dupErr = assertThrows(
                    IllegalArgumentException.class,
                    () -> env.replaceInFile("src/App.java", "= 1;", "= 2;")
            );
            assertTrue(dupErr.getMessage().contains("multiple locations"));

            // 3. 补充上下文确保唯一匹配后成功更新
            String ok = env.replaceInFile("src/App.java", "int b = 1;", "int b = 2;");
            assertTrue(ok.contains("1 replacement applied"));
            assertEquals("1: int a = 1;\n2: int b = 2;", env.readFile("src/App.java", 1, 2));
        }
    }

    @Test
    @DisplayName("11.2 端到端自动修 Bug 闭环：检索 -> 读代码 -> 第 1 次修错被 Verify 拦截 -> 带诊断反馈第 2 次精确修复通过")
    void codingHarnessEndToEndBugFixWithFeedbackRetry(@TempDir Path tempDir) throws Exception {
        Path pricing = tempDir.resolve("src/Pricing.java");
        Files.createDirectories(pricing.getParent());
        Files.writeString(pricing, """
                public class Pricing {
                    public static double applyVipDiscount(double price) {
                        return price * 1.10;
                    }
                }
                """, StandardCharsets.UTF_8);

        AtomicReference<String> retryPrompt = new AtomicReference<>("");
        AtomicReference<String> grepSeen = new AtomicReference<>("");

        FauxChatModel model = new FauxChatModel()
                // Attempt 1: 列出文件 -> grep 搜索 -> 误改成了 0.95（未通过 0.90 校验！）
                .enqueueToolCalls(toolCall("list_files", "{}"))
                .enqueueToolCalls(toolCall("grep_search", "{\"pattern\":\"applyVipDiscount\"}"))
                .enqueue(req -> {
                    String g = req.messages().stream()
                            .filter(ToolExecutionResultMessage.class::isInstance)
                            .map(m -> ((ToolExecutionResultMessage) m).text())
                            .reduce((a, b) -> b).orElse("");
                    grepSeen.set(g);
                    return FauxChatModel.toolCallResponse(
                            toolCall("read_file", "{\"path\":\"src/Pricing.java\"}")
                    );
                })
                .enqueueToolCalls(toolCall("replace_in_file",
                        "{\"path\":\"src/Pricing.java\",\"oldText\":\"return price * 1.10;\",\"newText\":\"return price * 0.95;\"}"))
                .enqueueText("已将折扣修改为 0.95。")
                // Attempt 2: 收到 Verify 报错诊断反馈 -> 精准修正为 0.90
                .enqueue(req -> {
                    String promptText = req.messages().stream()
                            .filter(UserMessage.class::isInstance)
                            .map(m -> ((UserMessage) m).singleText())
                            .findFirst()
                            .orElse("");
                    retryPrompt.set(promptText);
                    return FauxChatModel.toolCallResponse(toolCall("replace_in_file",
                            "{\"path\":\"src/Pricing.java\",\"oldText\":\"return price * 0.95;\",\"newText\":\"return price * 0.90;\"}"));
                })
                .enqueueText("已根据校验反馈将 VIP 九折系数修正为 0.90。");

        CodingHarness.CodingResult result = CodingHarness.run(
                tempDir,
                "修复 VIP 九折计算错误（应为 price * 0.90）",
                model,
                env -> {
                    String code = env.readFile("src/Pricing.java", null, null);
                    return code.contains("price * 0.90")
                            ? new AgentHarness.VerifyResult(true, "Pricing.java verified: price * 0.90")
                            : new AgentHarness.VerifyResult(false, "Assertion failed: expected 'price * 0.90' in src/Pricing.java");
                },
                2,
                Guardrail.defaultGuardrails()
        );

        assertTrue(grepSeen.get().contains("src/Pricing.java:2:"));
        assertEquals(2, result.attempts());
        assertTrue(retryPrompt.get().contains("expected 'price * 0.90'"));
        assertTrue(result.verification().passed());
        assertTrue(Files.readString(pricing).contains("return price * 0.90;"));
    }

    @Test
    @DisplayName("11.3 回归测试（AUD-003）：符号链接逃逸被 toRealPath 彻底拦截")
    void blocksSymlinkSandboxEscape(@TempDir Path tempDir) throws Exception {
        Path workspace = tempDir.resolve("ws");
        Path outside = tempDir.resolve("outside");
        Files.createDirectories(workspace);
        Files.createDirectories(outside);
        Files.writeString(outside.resolve("secret.txt"), "TOP-SECRET", StandardCharsets.UTF_8);
        Files.createSymbolicLink(workspace.resolve("escape"), outside);

        try (WorkspaceEnvironment env = new WorkspaceEnvironment(workspace)) {
            assertThrows(SecurityException.class, () -> env.readFile("escape/secret.txt", null, null));
            assertThrows(SecurityException.class, () -> env.replaceInFile("escape/secret.txt", "TOP", "HACK"));
        }
    }

    @Test
    @DisplayName("11.4 回归测试（AUD-019）：重叠文本匹配（如 'aaa' 中的 'aa'）被精准判为多处匹配")
    void rejectsOverlappingMatchesInReplace(@TempDir Path tempDir) throws Exception {
        Files.writeString(tempDir.resolve("dup.txt"), "aaa", StandardCharsets.UTF_8);

        try (WorkspaceEnvironment env = new WorkspaceEnvironment(tempDir)) {
            IllegalArgumentException ex = assertThrows(
                    IllegalArgumentException.class,
                    () -> env.replaceInFile("dup.txt", "aa", "X")
            );
            assertTrue(ex.getMessage().contains("multiple locations"));
        }
    }

    @Test
    @DisplayName("11.5 回归测试（AUD-020）：grepSearch 自动跳过二进制文件与 .git 目录，绝不崩溃")
    void grepSkipsBinaryFilesAndIgnoredDirectories(@TempDir Path tempDir) throws Exception {
        Files.writeString(tempDir.resolve("app.txt"), "needle_found_here\n", StandardCharsets.UTF_8);
        Files.write(tempDir.resolve("corrupt.bin"), new byte[]{(byte) 0xC3, (byte) 0x28, 0x00, (byte) 0xFF});
        Path gitDir = tempDir.resolve(".git");
        Files.createDirectories(gitDir);
        Files.writeString(gitDir.resolve("config"), "needle_inside_git\n", StandardCharsets.UTF_8);

        try (WorkspaceEnvironment env = new WorkspaceEnvironment(tempDir)) {
            String hits = env.grepSearch("needle");
            assertTrue(hits.contains("app.txt:1:"));
            assertFalse(hits.contains(".git"));
            assertFalse(env.listFiles().contains(".git"));
        }
    }
}
