package com.harness.coding;

import com.harness.agent.AgentHarness;
import com.harness.agent.EnvConfig;
import com.harness.agent.Guardrail;
import com.harness.agent.ModelFactory;
import org.springframework.ai.chat.model.ChatModel;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * v11 Spring AI 2.0 Coding Harness 命令行入口（`./gradlew runCodingAgent`）。
 */
public final class CodingMain {

    public static void main(String[] args) throws Exception {
        String modelId = EnvConfig.getOrDefault("MODEL", "openai/gpt-4o-mini");
        ChatModel model = ModelFactory.createDefault(modelId);

        Path sandbox = Files.createTempDirectory("spring-coding-harness-demo-");
        Path pricingFile = sandbox.resolve("src/Pricing.java");
        Files.createDirectories(pricingFile.getParent());
        Files.writeString(pricingFile, """
                public class Pricing {
                    public static double applyVipDiscount(double price) {
                        return price * 1.10;
                    }
                }
                """, StandardCharsets.UTF_8);

        CodingHarness.CodingResult result = CodingHarness.run(
                sandbox,
                "Find and fix the VIP 10% discount calculation bug so price is multiplied by 0.90.",
                model,
                env -> {
                    String content = env.readFile("src/Pricing.java", null, null);
                    return content.contains("price * 0.90")
                            ? new AgentHarness.VerifyResult(true, "Pricing.java fixed")
                            : new AgentHarness.VerifyResult(false, "Expected src/Pricing.java to contain 'price * 0.90'");
                },
                2,
                Guardrail.defaultGuardrails()
        );
        System.out.println("Answer: " + result.answer() + " | Verify: " + result.verification());
    }
}
