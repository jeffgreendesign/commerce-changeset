import { afterEach, describe, expect, it, vi } from "vitest";

import { POST as execute } from "@/app/api/orchestrator/execute/route";
import { runWriterAgent } from "@/lib/agents/writer";
import { buildChangeSet, type ParsedOperation } from "@/lib/changeset/builder";
import { buildVerificationChecks } from "@/lib/changeset/executor";
import { buildRollbackChangeSet } from "@/lib/changeset/rollback-builder";
import type { ChangeSet } from "@/lib/changeset/types";
import { fetchSheetRows, updateSheetCell } from "@/lib/sheets";
import { RiskTier } from "@/lib/policy/types";

const { session } = vi.hoisted(() => ({ session: vi.fn() }));

vi.mock("@/lib/sheets", () => ({
  fetchSheetRows: vi.fn(async () => [["SKU"], ["STR-001"], ["STR-002"]]),
  updateSheetCell: vi.fn(async () => undefined),
  appendSheetRow: vi.fn(async () => undefined),
}));
vi.mock("@auth0/ai-vercel", () => ({
  setAIContext: vi.fn(),
  getAccessTokenFromTokenVault: () => "vault-token",
  // Token Vault wrapper is a pass-through: the writer invokes the tool's execute directly.
  Auth0AI: class {
    withTokenVault() {
      return <T>(t: T) => t;
    }
  },
}));
vi.mock("@/lib/demo/config.server", () => ({ isDemoSession: async () => false }));
vi.mock("@/lib/auth0", () => ({ auth0: { getSession: session } }));
vi.mock("@/lib/agents/reader", () => ({ runReaderAgent: vi.fn() }));
vi.mock("@/lib/agents/notifier", () => ({
  runNotifierAgent: vi.fn(),
  sendExecutionReceipt: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
});

const basePrice: ParsedOperation = {
  agent: "writer",
  action: "update_base_price",
  target: "STR-001 Classic Runner",
  diff: [{ field: "Base Price", before: 129.99, after: 139.99 }],
  operationType: "write",
  affectedRecords: 1,
};

function draft(...operations: ParsedOperation[]) {
  return buildChangeSet({ requestedBy: "user", originalPrompt: "Change price to $139.99", operations });
}

function complete(cs: ChangeSet): ChangeSet {
  return {
    ...cs,
    status: "completed",
    execution: {
      executedAt: "2026-12-17T00:00:00.000Z",
      results: cs.operations.map((op) => ({ operationId: op.id, status: "success" as const, duration: 1 })),
      receipt: {
        changeSetId: cs.id,
        executedBy: "user",
        executedAt: "2026-12-17T00:00:00.000Z",
        oboChain: { user: "user", delegatedTo: ["writer"] },
        agentDelegations: [],
        verification: { checksRun: 0, checksPassed: 0, results: [] },
        rollbackInstructions: "",
        auditHash: "sha256:0",
      },
    },
  };
}

describe("update_base_price writer action", () => {
  it("writes the Base Price to column D of the product's row", async () => {
    const cs = await draft(basePrice);
    const { results } = await runWriterAgent(cs.operations, "refresh");
    expect(results).toMatchObject([{ operationId: cs.operations[0].id, status: "success" }]);
    expect(fetchSheetRows).toHaveBeenCalledWith("Products!A:A", "vault-token");
    expect(updateSheetCell).toHaveBeenCalledExactlyOnceWith("Products!D2", "139.99", "vault-token");
  });

  it.each([0, -5, "abc", true])("rejects a Base Price of %j without writing", async (after) => {
    const [op] = (await draft({ ...basePrice, diff: [{ field: "Base Price", before: 129.99, after }] })).operations;
    const { results } = await runWriterAgent([op], "refresh");
    expect(results[0].status).toBe("failure");
    expect(updateSheetCell).not.toHaveBeenCalled();
  });

  it("gets the same single-record write policy as other price writes, escalating past 25%", async () => {
    const small = await draft(basePrice);
    expect(small.operations[0]).toMatchObject({ tier: RiskTier.WRITE, policyExplanation: { ruleName: "write-single-record" } });

    // The percent comes from the diff, so a low model hint cannot hide a large change.
    const large = await draft({ ...basePrice, priceChangePercent: 1, diff: [{ field: "Base Price", before: 129.99, after: 199.99 }] });
    expect(large.operations[0]).toMatchObject({ tier: RiskTier.BULK, policyExplanation: { ruleName: "write-large-price-change" } });
  });

  it("stores Sheets currency strings as numbers so a rollback writes a valid price", async () => {
    const cs = await draft({ ...basePrice, diff: [{ field: "Base Price", before: "$129.99", after: "$139.99" }] });
    expect(cs.operations[0].diff).toEqual([{ field: "Base Price", before: 129.99, after: 139.99 }]);
    expect(cs.operations[0].rollback).toEqual({
      action: "update_base_price",
      params: { target: "STR-001 Classic Runner", price: 129.99 },
    });
  });

  it("rolls back a Base Price change by restoring the previous value", async () => {
    const original = await draft(basePrice);
    const reversal = await buildRollbackChangeSet(complete(original), "user");
    expect(reversal.rollbackOf).toBe(original.id);
    expect(reversal.operations).toHaveLength(1);
    expect(reversal.operations[0]).toMatchObject({
      action: "update_base_price",
      target: "STR-001 Classic Runner",
      tier: RiskTier.WRITE,
      diff: [{ field: "Base Price", before: 139.99, after: 129.99 }],
      rollback: { action: "update_base_price", params: { price: 139.99 } },
    });

    await runWriterAgent(reversal.operations, "refresh");
    expect(updateSheetCell).toHaveBeenCalledExactlyOnceWith("Products!D2", "129.99", "vault-token");
  });

  it("verifies the Base Price column after execution", async () => {
    const [op] = (await draft(basePrice)).operations;
    const checks = buildVerificationChecks([op], [
      { toolName: "get_products", result: { products: [{ SKU: "STR-001", "Base Price": "139.99", "Promo Price": "$109.99" }] } },
    ]);
    expect(checks).toMatchObject([{ field: "Base Price", expected: 139.99, actual: "139.99", status: "pass" }]);
  });
});

describe("signed-in execute validation for update_base_price", () => {
  async function post(changeSet: ChangeSet) {
    return execute(new Request("http://localhost:3204/api/orchestrator/execute", {
      method: "POST",
      body: JSON.stringify({ changeSet }),
    }));
  }

  it("accepts a Base Price write and proceeds to the credential check", async () => {
    // No refresh token: a valid write gets past validation and stops at 403.
    session.mockResolvedValue({ tokenSet: {} });
    expect((await post(await draft(basePrice))).status).toBe(403);
  });

  it.each([
    ["Promo Price field", { diff: [{ field: "Promo Price", before: 129.99, after: 139.99 }] }],
    ["extra field", { diff: [...basePrice.diff, { field: "Promo Active", before: "TRUE", after: "FALSE" }] }],
    ["bad target", { target: "Classic Runner" }],
  ])("rejects a Base Price write with %s", async (_, patch) => {
    session.mockResolvedValue({ tokenSet: {} });
    const cs = await draft(basePrice);
    const op = { ...cs.operations[0], ...patch };
    expect((await post({ ...cs, operations: [op] })).status).toBe(400);
  });
});
