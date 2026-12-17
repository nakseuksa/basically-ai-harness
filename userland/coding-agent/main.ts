import "dotenv/config";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCodingAgent } from "./harness.js";

async function main() {
  const model = process.env.MODEL ?? "openai/gpt-4o-mini";
  const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "kernel-coding-harness-"));
  await fs.mkdir(path.join(sandbox, "src"), { recursive: true });
  await fs.writeFile(
    path.join(sandbox, "src/pricing.ts"),
    `export function applyVipDiscount(price: number): number {\n  return price * 1.10;\n}\n`,
    "utf8"
  );

  console.log(`Coding sandbox created at: ${sandbox}`);
  const result = await runCodingAgent({
    workspaceRoot: sandbox,
    task: "Find and fix the VIP 10% discount bug in src/pricing.ts so price is multiplied by 0.90.",
    model,
    maxAttempts: 2,
    verify: async (ws) => {
      const content = await ws.readFile("src/pricing.ts");
      const ok =
        content.includes("price * 0.90") && !content.includes("price * 1.10");
      return ok
        ? { passed: true, reason: "src/pricing.ts fixed" }
        : {
            passed: false,
            reason: "Expected src/pricing.ts to contain 'price * 0.90'",
          };
    },
  });
  console.log("Answer:", result.answer, "| Verify:", result.verification);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
