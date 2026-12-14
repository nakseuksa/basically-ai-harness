package com.harness;

import com.harness.agent.AgentHarness;
import com.harness.agent.Guardrail;
import com.harness.coding.CodingHarness;
import com.harness.coding.WorkspaceEnvironment;
import com.harness.support.FauxChatModel;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.ai.chat.messages.ToolResponseMessage;
import org.springframework.ai.chat.messages.UserMessage;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.atomic.AtomicReference;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 11 课（Spring AI 2.0）：本地代码沙箱 Coding Harness
 */
@DisplayName("Lesson 11: Spring AI 本地代码沙箱 Coding Harness")
class Lesson11CodingWorkspaceHarnessTest {

    @Test
    @DisplayName("11.1 安全沙箱边界：拦截 ../ 路径穿越攻击，且唯一匹配校验拦截模糊替换")
    void workspaceSandboxSecurityAndUniqueMatchGuard(@TempDir Path tempDir) throws Exception {
        Path appFile = tempDir.resolve("src/App.java");
        Files.createDirectories(appFile.getParent());
        Files.writeString(appFile, "int a = 1;\nint b = 1;\n", StandardCharsets.UTF_8);

        try (WorkspaceEnvironment env = new WorkspaceEnvironment(tempDir)) {
            assertThrows(SecurityException.class, () -> env.readFile("../../etc/passwd", null, null));
            assertThrows(IllegalArgumentException.class, () -> env.replaceInFile("src/App.java", "= 1;", "= 2;"));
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
                .enqueueToolCalls(toolCall("list_files", "{}"))
                .enqueueToolCalls(toolCall("grep_search", "{\"pattern\":\"applyVipDiscount\"}"))
                .enqueue(prompt -> {
                    String g = prompt.getInstructions().stream()
                            .filter(ToolResponseMessage.class::isInstance)
                            .flatMap(m -> ((ToolResponseMessage) m).getResponses().stream())
                            .map(ToolResponseMessage.ToolResponse::responseData)
                            .reduce((a, b) -> b).orElse("");
                    grepSeen.set(g);
                    return FauxChatModel.toolCallResponse(toolCall("read_file", "{\"path\":\"src/Pricing.java\"}"));
                })
                .enqueueToolCalls(toolCall("replace_in_file",
                        "{\"path\":\"src/Pricing.java\",\"oldText\":\"return price * 1.10;\",\"newText\":\"return price * 0.95;\"}"))
                .enqueueText("已改为 0.95。")
                .enqueue(prompt -> {
                    String u = prompt.getInstructions().stream()
                            .filter(UserMessage.class::isInstance)
                            .map(m -> ((UserMessage) m).getText())
                            .findFirst().orElse("");
                    retryPrompt.set(u);
                    return FauxChatModel.toolCallResponse(toolCall("replace_in_file",
                            "{\"path\":\"src/Pricing.java\",\"oldText\":\"return price * 0.95;\",\"newText\":\"return price * 0.90;\"}"));
                })
                .enqueueText("已根据校验反馈修正为 0.90。");

        CodingHarness.CodingResult result = CodingHarness.run(
                tempDir,
                "修复 VIP 九折计算错误（应为 price * 0.90）",
                model,
                env -> {
                    String code = env.readFile("src/Pricing.java", null, null);
                    return code.contains("price * 0.90")
                            ? new AgentHarness.VerifyResult(true, "Pricing.java verified")
                            : new AgentHarness.VerifyResult(false, "Assertion failed: expected 'price * 0.90'");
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
    @DisplayName("11.4 回归测试（AUD-019）：重叠文本匹配（'aaa' 中的 'aa'）被精准判为多处匹配")
    void rejectsOverlappingMatches(@TempDir Path tempDir) throws Exception {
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
    @DisplayName("11.5 回归测试（AUD-020）：grepSearch 自动跳过二进制文件与 .git 目录")
    void grepSkipsBinaryAndIgnoredDirs(@TempDir Path tempDir) throws Exception {
        Files.writeString(tempDir.resolve("app.txt"), "needle_found\n", StandardCharsets.UTF_8);
        Files.write(tempDir.resolve("corrupt.bin"), new byte[]{(byte) 0xC3, (byte) 0x28, 0x00, (byte) 0xFF});
        Files.createDirectories(tempDir.resolve(".git"));
        Files.writeString(tempDir.resolve(".git/config"), "needle_git\n", StandardCharsets.UTF_8);

        try (WorkspaceEnvironment env = new WorkspaceEnvironment(tempDir)) {
            String hits = env.grepSearch("needle");
            assertTrue(hits.contains("app.txt:1:"));
            assertFalse(hits.contains(".git"));
        }
    }
}
