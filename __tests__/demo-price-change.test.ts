import { afterEach, describe, expect, it, vi } from "vitest";
import { generateObject } from "ai";

import { POST as orchestrate } from "@/app/api/orchestrator/route";
import { POST as execute } from "@/app/api/orchestrator/execute/route";
import { POST as rollback } from "@/app/api/orchestrator/rollback/route";
import { computeChange, formatValue } from "@/components/changeset/diff-view";
import { applyDiffsToProducts, type Product } from "@/components/workspace/workspace-provider";
import type { ChangeSet } from "@/lib/changeset/types";
import { keywordMatch } from "@/lib/demo/classifier";
import { parsePriceIntent, splitDemoMessage } from "@/lib/demo/price-intent";
import { DEMO_SCENARIOS, DEMO_SUGGESTIONS } from "@/lib/demo/scenarios";
import { RiskTier } from "@/lib/policy/types";
import { resolvePriceChange } from "@/lib/price";

vi.mock("@/lib/demo/config.server", () => ({ isDemoSession: async () => true }));
vi.mock("@/lib/auth0", () => ({ auth0: { getSession: vi.fn() } }));
vi.mock("@/lib/agents/orchestrator", () => ({ runOrchestratorAgent: vi.fn() }));
vi.mock("@/lib/agents/writer", () => ({ runWriterAgent: vi.fn() }));
vi.mock("@/lib/agents/reader", () => ({ runReaderAgent: vi.fn() }));
vi.mock("@/lib/agents/notifier", () => ({
  runNotifierAgent: vi.fn(),
  sendExecutionReceipt: vi.fn(),
}));
vi.mock("@auth0/ai-vercel", () => ({ setAIContext: vi.fn(), Auth0AI: class {} }));
// The Haiku fallback must never run for these prompts (and never hit the network).
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateObject: vi.fn(async () => ({ object: { scenarioIndex: 0 } })),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const SELECTED = "\n\nSelected products: Classic Runner (STR-001)";

async function call<T>(handler: (r: Request) => Promise<Response>, path: string, body: unknown): Promise<{ status: number; json: T }> {
  vi.useFakeTimers();
  const pending = handler(new Request(`http://localhost:3204${path}`, {
    method: "POST",
    headers: { "x-demo-session": "1" },
    body: JSON.stringify(body),
  }));
  await vi.runAllTimersAsync();
  const response = await pending;
  vi.useRealTimers();
  return { status: response.status, json: (await response.json()) as T };
}

interface OrchestratorJson {
  changeSet: ChangeSet | null;
  reasoning: string;
  readerText?: string;
}

const plan = (message: string) => call<OrchestratorJson>(orchestrate, "/api/orchestrator", { message });

function expectBasePriceChange(changeSet: ChangeSet | null, prompt: string) {
  expect(changeSet).not.toBeNull();
  const cs = changeSet!;
  expect(cs.originalPrompt).toBe(prompt);
  expect(cs.operations).toHaveLength(1);
  const [op] = cs.operations;
  expect(op).toMatchObject({
    agent: "writer",
    action: "update_base_price",
    target: "STR-001 Classic Runner",
    tier: RiskTier.WRITE,
    diff: [{ field: "Base Price", before: 129.99, after: 139.99 }],
    rollback: { action: "update_base_price", params: { target: "STR-001 Classic Runner", price: 129.99 } },
  });
  expect(op.policyExplanation.ruleName).toBe("write-single-record");
  // Not the canned 20% discount: no promo toggle, no Promo Price, no 103.99.
  const fields = cs.operations.flatMap((o) => o.diff.map((d) => d.field));
  expect(fields).not.toContain("Promo Active");
  expect(fields).not.toContain("Promo Price");
  expect(JSON.stringify(cs)).not.toContain("103.99");
  // Fresh IDs, not the scenario fixture.
  expect(DEMO_SCENARIOS.some((s) => s.changeSet.id === cs.id)).toBe(false);
  expect(cs.riskSummary).toMatchObject({ maxTier: RiskTier.WRITE, requiresCIBA: true, approvalRequiredOps: 1 });
}

describe("demo price changes (regression: $139.99 became a 20% discount to $103.99)", () => {
  it("routes 'Change price to $139.99' with Classic Runner selected to Base Price 129.99 → 139.99", async () => {
    const { status, json } = await plan(`Change price to $139.99${SELECTED}`);
    expect(status).toBe(200);
    expectBasePriceChange(json.changeSet, "Change price to $139.99");
    expect(json.reasoning).toContain("7.7%");
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("routes the inspector's 'Change price of STR-001 to $139.99' to Base Price 129.99 → 139.99", async () => {
    const { json } = await plan(`Change price of STR-001 to $139.99${SELECTED}`);
    expectBasePriceChange(json.changeSet, "Change price of STR-001 to $139.99");
  });

  it.each([
    "make Classic Runner $139.99",
    "set the price of classic runner to 139.99",
    "Raise STR-001 from $129.99 to $139.99",
  ])("routes %j without a selection", async (prompt) => {
    const { json } = await plan(prompt);
    expectBasePriceChange(json.changeSet, prompt);
  });

  it.each(["set the price to 139.99", "change to 139.99"])(
    "uses the selected product for %j",
    async (prompt) => {
      const { json } = await plan(`${prompt}${SELECTED}`);
      expectBasePriceChange(json.changeSet, prompt);
    },
  );

  it("plans the 20% promo for 'Apply 20% discount to Classic Runner' from the current catalog", async () => {
    const scenario = DEMO_SCENARIOS.find((s) => s.id === "scenario-1")!;
    for (const message of ["Apply 20% discount to Classic Runner", `Apply 20% discount${SELECTED}`]) {
      const { json } = await plan(message);
      // Fresh IDs, and the seed's promo is already active at $109.99.
      expect(json.changeSet?.id).not.toBe(scenario.changeSet.id);
      expect(json.changeSet?.originalPrompt).toBe(scenario.changeSet.originalPrompt);
      expect(json.changeSet?.operations.map((op) => op.diff[0])).toEqual([
        { field: "Promo Price", before: 109.99, after: 103.99 },
      ]);
    }
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("targets Promo Price only for an explicit promo price", async () => {
    // STR-005 Flex Training: base 109.99, promo $99.99, Promo Active FALSE.
    const { json } = await plan("Set the promo price of STR-005 to $89.99");
    expect(json.changeSet?.operations.map((op) => [op.action, op.diff])).toEqual([
      ["set_promo_status", [{ field: "Promo Active", before: "FALSE", after: "TRUE" }]],
      ["update_price", [{ field: "Promo Price", before: 99.99, after: 89.99 }]],
    ]);

    // STR-001 promo is already active, so only the price changes.
    const active = await plan(`Put it on sale for $99.99${SELECTED}`);
    expect(active.json.changeSet?.operations.map((op) => [op.action, op.diff])).toEqual([
      ["update_price", [{ field: "Promo Price", before: 109.99, after: 99.99 }]],
    ]);
  });

  it("returns no operations when the base price already matches", async () => {
    const { json } = await plan(`Change price to $129.99${SELECTED}`);
    expect(json.changeSet?.operations).toEqual([]);
    expect(json.reasoning).toMatch(/already \$129\.99/);
  });

  it("asks for a product instead of guessing when none or several are implied", async () => {
    for (const message of [
      "Change price to $139.99",
      "Change price to $139.99\n\nSelected products: Classic Runner (STR-001), Trail Blazer (STR-002)",
    ]) {
      const { json } = await plan(message);
      expect(json.changeSet).toBeNull();
      expect(json.reasoning).toMatch(/Which product/);
    }
    expect(generateObject).not.toHaveBeenCalled();
  });
});

describe("demo execution and rollback of a parsed Base Price change", () => {
  it("executes the fresh draft and reverses it to the previous Base Price", async () => {
    const { json: planned } = await plan(`Change price to $139.99${SELECTED}`);
    const draft = planned.changeSet!;

    const executed = await call<{ changeSet: ChangeSet }>(execute, "/api/orchestrator/execute", { changeSet: draft });
    expect(executed.status).toBe(200);
    const completed = executed.json.changeSet;
    expect(completed.status).toBe("completed");
    expect(completed.execution?.receipt.changeSetId).toBe(draft.id);
    expect(completed.execution?.results).toEqual([
      { operationId: draft.operations[0].id, status: "success", duration: 400 },
    ]);
    expect(completed.execution?.receipt.verification.results).toMatchObject([
      { operationId: draft.operations[0].id, field: "Base Price", expected: 139.99, status: "pass" },
    ]);
    expect(completed.execution?.receipt.rollbackInstructions).toContain("update_base_price");

    const reversed = await call<{ changeSet: ChangeSet }>(rollback, "/api/orchestrator/rollback", { changeSet: completed });
    expect(reversed.status).toBe(200);
    const reversal = reversed.json.changeSet;
    expect(reversal.rollbackOf).toBe(draft.id);
    expect(reversal.id).not.toBe(DEMO_SCENARIOS.find((s) => s.id === "scenario-4")!.changeSet.id);
    expect(reversal.operations).toHaveLength(1);
    expect(reversal.operations[0]).toMatchObject({
      action: "update_base_price",
      target: "STR-001 Classic Runner",
      tier: RiskTier.WRITE,
      diff: [{ field: "Base Price", before: 139.99, after: 129.99 }],
    });

    const undone = await call<{ changeSet: ChangeSet }>(execute, "/api/orchestrator/execute", { changeSet: reversal });
    expect(undone.json.changeSet.status).toBe("completed");
  });

  it("reverses a canned scenario's own operations instead of returning the canned reversal", async () => {
    const scenario = DEMO_SCENARIOS.find((s) => s.id === "scenario-1")!;
    const executed = await call<{ changeSet: ChangeSet }>(execute, "/api/orchestrator/execute", { changeSet: scenario.changeSet });
    const reversed = await call<{ changeSet: ChangeSet }>(rollback, "/api/orchestrator/rollback", { changeSet: executed.json.changeSet });
    const reversal = reversed.json.changeSet;
    expect(reversal.id).not.toBe(DEMO_SCENARIOS.find((s) => s.id === "scenario-4")!.changeSet.id);
    expect(reversal.rollbackOf).toBe(scenario.changeSet.id);
    expect(reversal.operations.map((op) => [op.action, op.diff[0]])).toEqual([
      ["update_price", { field: "Promo Price", before: 103.99, after: "" }],
      ["set_promo_status", { field: "Promo Active", before: "TRUE", after: "FALSE" }],
    ]);
  });
});

describe("Base Price display math", () => {
  it("shows 129.99 → 139.99 as a plain ~7.7% increase and updates only the base price", async () => {
    const { json } = await plan(`Change price to $139.99${SELECTED}`);
    const [op] = json.changeSet!.operations;
    const [diff] = op.diff;

    // Diff view row
    expect(formatValue(diff.before, diff.field)).toBe("$129.99");
    expect(formatValue(diff.after, diff.field)).toBe("$139.99");
    const change = computeChange(diff.before, diff.after, diff.field);
    expect(change?.direction).toBe("up");
    expect(change?.percent).toBeCloseTo(7.69, 2);

    // Product tile overlay
    const tile = resolvePriceChange(diff.before, diff.after, 129.99);
    expect(tile).toMatchObject({ before: 129.99, after: 139.99, change: { direction: "up" } });
    expect(tile.change?.pct).toBeCloseTo(7.69, 2);

    // After execution the tile shows the new base price; the promo is untouched.
    const product: Product = {
      id: "STR-001", sku: "STR-001", name: "Classic Runner", category: "Running",
      price: 129.99, promoPrice: 109.99, promoStatus: "active", inventory: "450",
    };
    const [updated] = applyDiffsToProducts([product], [op]);
    expect(updated).toMatchObject({ price: 139.99, promoPrice: 109.99, promoStatus: "active" });
  });
});

describe("demo message parsing", () => {
  it("splits the appended selection context from the user's text", () => {
    expect(splitDemoMessage(`Change price to $139.99${SELECTED}`)).toEqual({
      userText: "Change price to $139.99",
      selectedSkus: ["STR-001"],
    });
    expect(splitDemoMessage("Restock Trail Blazer")).toEqual({ userText: "Restock Trail Blazer", selectedSkus: [] });
  });

  it.each([
    "Apply 20% discount to Classic Runner",
    "What's the current price of STR-001?",
    "Reduce Classic Runner by $10",
    "Set all running shoes to $99",
    "Set inventory to 50",
    "Move the launch to 12",
    "Put Classic Runner on sale for 2 weeks",
  ])("does not treat %j as a target price", (prompt) => {
    expect(parsePriceIntent(prompt)).toBeNull();
  });

  it("no longer matches canned scenarios on product names or SKUs", () => {
    for (const name of ["Classic Runner", "STR-001", "Trail Blazer", "STR-002", "Velocity Racer", "STR-013"]) {
      expect(keywordMatch(`Change price of ${name} to $139.99`)?.id).not.toBe("scenario-1");
      expect(keywordMatch(name)).toBeNull();
    }
  });

  it("maps every suggestion chip to its own scenario (the denial chip used to match launch scheduling)", () => {
    expect(DEMO_SUGGESTIONS).toHaveLength(DEMO_SCENARIOS.length);
    DEMO_SUGGESTIONS.forEach((prompt, i) => {
      expect(keywordMatch(prompt)?.id).toBe(DEMO_SCENARIOS[i].id);
    });
  });

  it("keeps the suggestion chips on their intended scenarios", () => {
    expect(keywordMatch(DEMO_SUGGESTIONS[0])?.id).toBe("scenario-1");
    expect(keywordMatch("Restock Trail Blazer and mark it as in stock")?.id).toBe("scenario-5");
    expect(keywordMatch("Apply 90% clearance to Velocity Racer")?.id).toBe("scenario-6");
    expect(keywordMatch("Roll back the last changeset")?.id).toBe("scenario-4");
  });
});
