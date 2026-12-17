import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { createUmProviderArch } from "../arch/index.js";
import { executeTask } from "../kernel/index.js";
import { setupTopology } from "../topology/index.js";
import {
  createCalculatorTool,
  createDynamicApiTool,
  createExchangeRateTool,
  createOrderDatabaseTools,
  createOrderSearchTool,
  createPingTool,
  createWeatherLookupTool,
} from "../userland/showcase/index.js";

describe("userland/showcase: Typed Tools, Dynamic Factory, Parallel Batch & Error Self-Recovery", () => {
  it("executes typed tools, dynamic schema tools, parallel batch tool calls, and error self-healing", async () => {
    const um = createUmProviderArch({ providerId: "um-showcase" });
    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [um.arch],
    });

    const dynamicTicketTool = createDynamicApiTool({
      name: "lookup_ticket",
      description: "Query support ticket by ID",
      stringParams: { ticketId: "Ticket ID" },
      handler: ({ ticketId }) => `Ticket ${ticketId}: OPEN`,
    });

    const tools = [
      createPingTool(),
      createWeatherLookupTool(),
      createOrderSearchTool(),
      ...createOrderDatabaseTools(),
      dynamicTicketTool,
      createExchangeRateTool(),
      createCalculatorTool(),
    ];

    um.faux.setResponses([
      // Multi-tool batch including a deliberate divide-by-zero error
      fauxAssistantMessage([
        fauxToolCall("ping", {}),
        fauxToolCall("get_weather", { city: "Tokyo", unit: "CELSIUS" }),
        fauxToolCall("convert_currency", { amount: 100, from: "USD", to: "JPY" }),
        fauxToolCall("lookup_ticket", { ticketId: "T-42" }),
        fauxToolCall("divide", { a: 10, b: 0 }),
      ]),
      // Self-recovery on divide + schema discovery & search
      fauxAssistantMessage([
        fauxToolCall("divide", { a: 10, b: 2 }),
        fauxToolCall("search_orders", {
          filter: { tier: "VIP", requiredTags: ["overseas"], minAmount: 1000 },
        }),
        fauxToolCall("describe_order_schema", {}),
      ]),
      fauxAssistantMessage("All showcase checks succeeded."),
    ]);

    const res = await executeTask({
      runtime,
      model: um.getModel(),
      prompt: "Run showcase tools",
      tools,
    });

    assert.equal(res.stoppedBy, "model");
    assert.equal(res.iterations, 3);
    assert.equal(res.trace[0]!.toolEvents.length, 5);
    assert.equal(res.trace[0]!.toolEvents[4]!.isError, true);
    assert.equal(res.trace[1]!.toolEvents[0]!.isError, false);
    assert.equal(res.trace[1]!.toolEvents[0]!.result, "5");
    assert.ok(res.trace[1]!.toolEvents[1]!.result.includes("ORD-1001"));
  });
});
