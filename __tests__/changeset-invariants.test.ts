import { describe, expect, it } from "vitest";
import { buildChangeSet, type ParsedOperation } from "@/lib/changeset/builder";
import { buildRollbackChangeSet, RollbackValidationError } from "@/lib/changeset/rollback-builder";
import type { ChangeSet } from "@/lib/changeset/types";
import { DEMO_SCENARIOS } from "@/lib/demo/scenarios";
import { RiskTier } from "@/lib/policy/types";
import { TIER_CONFIG } from "@/lib/risk-tier-config";

const price: ParsedOperation = {
  agent: "writer",
  action: "update_price",
  operationType: "write",
  target: "STR-001 Classic Runner",
  diff: [{ field: "Promo Price", before: "", after: 100 }],
};

function build(...operations: ParsedOperation[]) {
  return buildChangeSet({ requestedBy: "user", originalPrompt: "Adjust prices", operations });
}

describe("draft policy", () => {
  it("uses writer semantics and actual bulk size despite inconsistent model hints", async () => {
    const draft = await build(
      { ...price, operationType: "read" },
      {
        ...price, action: "bulk_price_change", affectedRecords: 1, target: "2 products",
        diff: ["STR-002", "STR-003"].map((sku) => ({
          field: `Promo Price (${sku})`, before: "", after: 80,
        })),
      },
    );
    expect(draft.operations.map((op) => op.tier)).toEqual([RiskTier.WRITE, RiskTier.BULK]);
    expect(draft.riskSummary).toEqual({
      maxTier: RiskTier.BULK, requiresCIBA: true,
      autonomousOps: 0, approvalRequiredOps: 2,
      operationsByTier: { [RiskTier.WRITE]: 1, [RiskTier.BULK]: 1 },
    });
  });

  it("filters normalized no-ops before counting or escalating", async () => {
    const draft = await build({
      ...price, action: "set_promo_status",
      diff: [{ field: "Promo Active", before: " TRUE ", after: true }],
    });
    expect(draft.operations).toEqual([]);
    expect(draft.riskSummary).toEqual({
      maxTier: RiskTier.READ, requiresCIBA: false,
      autonomousOps: 0, approvalRequiredOps: 0, operationsByTier: {},
    });
  });

  it("applies the absolute price threshold", async () => {
    const draft = await build({ ...price, priceChangePercent: -25.1 });
    expect(draft.riskSummary.maxTier).toBe(RiskTier.BULK);
  });

  it("has a display label for every policy tier", () => {
    for (const tier of Object.values(RiskTier)) expect(TIER_CONFIG[tier].label).toBeTruthy();
  });
});

async function executed() {
  const first = DEMO_SCENARIOS[0].executionResult!;
  const draft = await build(price, {
    ...price, diff: [{ field: "Promo Price", before: 100, after: 80 }],
  });
  const execution = {
    ...first,
    receipt: { ...first.receipt, changeSetId: draft.id },
    results: draft.operations.map((op) => ({
      operationId: op.id, duration: 1, status: "success" as const,
    })),
  };
  return { ...draft, status: "completed" as const, execution } satisfies ChangeSet;
}

describe("rollback", () => {
  it("unwinds consecutive successful writes, restores a blank, and creates a fresh draft", async () => {
    const original = await executed();
    const reversal = await buildRollbackChangeSet(original, "reviewer");
    expect(reversal).toMatchObject({ status: "draft", requestedBy: "reviewer", rollbackOf: original.id });
    expect(reversal.operations.map((op) => op.diff[0])).toEqual([
      { field: "Promo Price", before: 80, after: 100 },
      { field: "Promo Price", before: 100, after: "" },
    ]);
    expect(reversal.operations[0].tier).toBe(RiskTier.WRITE);
    expect(reversal.riskSummary.requiresCIBA).toBe(true);
    expect(reversal.execution).toBeUndefined();
    expect(reversal.approval).toBeUndefined();
    const ids = [original, reversal].flatMap((cs) => [cs.id, ...cs.operations.map((op) => op.id)]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("matches results by ID and escalates a fractional change above 25%", async () => {
    const original = await executed();
    original.operations[1].diff[0].after = 79.9;
    const [first, second] = original.execution.results;
    const reversal = await buildRollbackChangeSet({
      ...original, status: "partial_failure",
      execution: { ...original.execution, results: [second, { ...first, status: "failure" }] },
    }, "reviewer");
    expect(reversal.operations).toHaveLength(1);
    expect(reversal.operations[0]).toMatchObject({
      tier: RiskTier.BULK, diff: [{ before: 79.9, after: 100 }],
    });
  });

  it("rejects ambiguous, unrelated or incomplete results and unsupported inverses", async () => {
    const original = await executed();
    const { operations: [first], execution } = original;
    const [result] = execution.results;
    const invalid: ChangeSet[] = [
      { ...original, status: "denied" },
      { ...original, rollbackOf: "earlier" },
      { ...original, execution: undefined },
      { ...original, operations: [first, first] },
      { ...original, execution: { ...execution, results: [result, result] } },
      { ...original, execution: { ...execution, results: [result] } },
      { ...original, id: "unrelated" },
      { ...original, operations: original.operations.map((op) => ({
        ...op, action: "create_product", rollback: { action: "manual_review", params: {} },
      })) },
    ];
    for (const cs of invalid) {
      await expect(buildRollbackChangeSet(cs, "reviewer")).rejects.toThrow(RollbackValidationError);
    }
  });
});
