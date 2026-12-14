package com.harness.coding;

import com.harness.agent.AgentHarness;
import com.harness.agent.EnvConfig;
import com.harness.agent.Guardrail;
import com.harness.agent.ModelFactory;
import dev.langchain4j.model.chat.ChatModel;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * v11 Coding Harness 命令行入口（`./gradlew runCodingAgent`）：
 * 自动在临时沙箱目录生成一个含折扣计算 Bug 的示例文件，驱动大模型定位、修复并自动校验。
 */
public final class CodingMain {

    public static void main(String[] args) throws Exception {
        String modelId = EnvConfig.getOrDefault("MODEL", "openai/gpt-4o-mini");
        ChatModel model = ModelFactory.createDefault(modelId);

        Path sandbox = Files.createTempDirectory("coding-harness-demo-");
        Path pricingFile = sandbox.resolve("src/Pricing.java");
        Files.createDirectories(pricingFile.getParent());
        Files.writeString(pricingFile, """
                public class Pricing {
                    // BUG: 10% discount should multiply by 0.90, not 1.10!
                    public static double applyVipDiscount(double price) {
                        return price * 1.10;
                    }
                }
                """, StandardCharsets.UTF_8);

        System.out.println("Coding sandbox created at: " + sandbox);
        CodingHarness.CodingResult result = CodingHarness.run(
                sandbox,
                "Find and fix the VIP 10% discount calculation bug in this workspace so price is multiplied by 0.90.",
                model,
                env -> {
                    String content = env.readFile("src/Pricing.java", null, null);
                    boolean fixed = content.contains("price * 0.90") && !content.contains("price * 1.10");
                    return fixed
                            ? new AgentHarness.VerifyResult(true, "Pricing.java now applies 0.90 VIP discount")
                            : new AgentHarness.VerifyResult(false, "Expected src/Pricing.java to contain 'price * 0.90'");
                },
                2,
                Guardrail.defaultGuardrails()
        );

        System.out.println("Answer:   " + result.answer());
        System.out.println("Attempts: " + result.attempts());
        System.out.println("Verify:   " + (result.verification().passed() ? "✓ PASS — " : "✗ FAIL — ")
                + result.verification().reason());
    }
}
