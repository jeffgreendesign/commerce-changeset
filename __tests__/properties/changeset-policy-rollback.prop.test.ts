import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fc from "fast-check";

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

import { evaluatePolicy } from "@/lib/policy/engine";
import { RiskTier } from "@/lib/policy/types";
import { buildChangeSet, type ParsedOperation } from "@/lib/changeset/builder";
import {
  buildBindingMessage,
  sanitizeBindingMessage,
} from "@/lib/changeset/approval";
import {
  buildRollbackChangeSet,
  maxPriceChangePercent,
  RollbackValidationError,
} from "@/lib/changeset/rollback-builder";
import {
  buildVerificationChecks,
  mapApprovalCodeToStatus,
} from "@/lib/changeset/executor";
import type { ChangeSet, Operation, OperationDiff } from "@/lib/changeset/types";

describe("Policy engine threshold & fail-closed properties (e350a54, 7a3dd29)", () => {
  it("read ops always auto-approve at Tier 0 and notify ops at Tier 1 regardless of stress/fatigue/price", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("read" as const, "notify" as const),
        fc.integer({ min: 0, max: 500 }),
        fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 500, noNaN: true, noDefaultInfinity: true }),
        async (opType, records, pct, stress, duration) => {
          const decision = await evaluatePolicy({
            operationType: opType,
            affectedRecords: records,
            priceChangePercent: pct,
            userStressLevel: stress,
            sessionDurationMinutes: duration,
          });
          expect(decision.decision).toBe("auto-approve");
          expect(decision.tier).toBe(
            opType === "read" ? RiskTier.READ : RiskTier.NOTIFY,
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  it("write ops escalate to Tier 3 iff records > 1 OR priceChangePercent > 25 OR stress > 0.7 OR sessionDurationMinutes > 60", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 20 }),
        fc.option(
          fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
          { nil: undefined },
        ),
        fc.option(
          fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
          { nil: undefined },
        ),
        fc.option(
          fc.double({ min: 0, max: 180, noNaN: true, noDefaultInfinity: true }),
          { nil: undefined },
        ),
        async (affectedRecords, priceChangePercent, userStressLevel, sessionDurationMinutes) => {
          const decision = await evaluatePolicy({
            operationType: "write",
            affectedRecords,
            priceChangePercent,
            userStressLevel,
            sessionDurationMinutes,
          });

          const shouldEscalate =
            affectedRecords > 1 ||
            (priceChangePercent !== undefined && priceChangePercent > 25) ||
            (userStressLevel !== undefined && userStressLevel > 0.7) ||
            (sessionDurationMinutes !== undefined && sessionDurationMinutes > 60);

          if (shouldEscalate) {
            expect(decision.tier).toBe(RiskTier.BULK);
            expect(decision.decision).toBe("ciba-escalated");
          } else {
            expect(decision.tier).toBe(RiskTier.WRITE);
            expect(decision.decision).toBe("ciba-required");
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it("unknown operation types always fail closed to Tier 3 default-deny", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc
          .string({ minLength: 1, maxLength: 30 })
          .filter((s) => s !== "read" && s !== "notify" && s !== "write"),
        async (unknownType) => {
          const decision = await evaluatePolicy({
            operationType: unknownType as "write",
          });
          expect(decision.tier).toBe(RiskTier.BULK);
          expect(decision.decision).toBe("ciba-escalated");
          expect(decision.ruleName).toBe("default-deny");
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("ChangeSet builder no-op filtering, session fatigue & rollback actions (117761c, e350a54, e5aa279)", () => {
  it("drops operations where every diff has case/whitespace-insensitive before === after, retains changed ops", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[A-Za-z0-9.]{1,12}$/),
        fc.constantFrom("", " ", "  "),
        fc.constantFrom("", " ", "  "),
        fc.boolean(),
        async (val, padL, padR, upper) => {
          const noOpAfter = `${padL}${upper ? val.toUpperCase() : val.toLowerCase()}${padR}`;
          const changedAfter = `${val}_changed`;

          const ops: ParsedOperation[] = [
            {
              agent: "writer",
              action: "update_price",
              target: "STR-001 Classic Runner",
              diff: [{ field: "Promo Price", before: val, after: noOpAfter }],
              operationType: "write",
              affectedRecords: 1,
            },
            {
              agent: "writer",
              action: "update_price",
              target: "STR-002 Court Essential",
              diff: [{ field: "Promo Price", before: val, after: changedAfter }],
              operationType: "write",
              affectedRecords: 1,
            },
          ];

          const cs = await buildChangeSet({
            requestedBy: "user@test",
            originalPrompt: "test",
            operations: ops,
          });

          expect(cs.operations).toHaveLength(1);
          expect(cs.operations[0].target).toBe("STR-002 Court Essential");
        },
      ),
      { numRuns: 80 },
    );
  });

  it("threads sessionDurationMinutes into policy evaluation (e350a54) and uses manual_review for create_product rollback (e5aa279)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.double({ min: 61, max: 300, noNaN: true, noDefaultInfinity: true }),
        fc.stringMatching(/^STR-\d{3}$/),
        async (duration, sku) => {
          const cs = await buildChangeSet({
            requestedBy: "user@test",
            originalPrompt: "add product",
            sessionDurationMinutes: duration,
            operations: [
              {
                agent: "writer",
                action: "create_product",
                target: `${sku} New Shoe`,
                diff: [
                  { field: "SKU", before: "", after: sku },
                  { field: "Name", before: "", after: "New Shoe" },
                ],
                operationType: "write",
                affectedRecords: 1,
              },
            ],
          });

          expect(cs.operations).toHaveLength(1);
          expect(cs.operations[0].tier).toBe(RiskTier.BULK);
          expect(cs.operations[0].rollback.action).toBe("manual_review");
          expect(cs.operations[0].rollback.params.sku).toBe(sku);
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe("CIBA binding message sanitization properties (117761c)", () => {
  it("sanitizeBindingMessage always returns <= 64 chars, trimmed, with only allowed charset", async () => {
    await fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 200 }), (raw) => {
        const sanitized = sanitizeBindingMessage(raw);
        expect(sanitized.length).toBeLessThanOrEqual(64);
        expect(sanitized).toBe(sanitized.trim());
        expect(/^[a-zA-Z0-9\s+\-_.,:#]*$/.test(sanitized)).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  it("buildBindingMessage handles 0 writer ops and arbitrary target lists within 64 chars", async () => {
    const emptyCs: ChangeSet = {
      id: "cs-1",
      requestedBy: "u",
      originalPrompt: "p",
      createdAt: new Date().toISOString(),
      status: "draft",
      operations: [],
      riskSummary: {
        maxTier: RiskTier.READ,
        operationsByTier: {},
        requiresCIBA: false,
        autonomousOps: 0,
        approvalRequiredOps: 0,
      },
    };
    expect(buildBindingMessage(emptyCs)).toBe("Approve change set execution");

    await fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 1, maxLength: 60 }), {
          minLength: 1,
          maxLength: 10,
        }),
        (targets) => {
          const ops: Operation[] = targets.map((target, i) => ({
            id: `op-${i}`,
            agent: "writer",
            action: "update_price",
            target,
            tier: RiskTier.WRITE,
            policyExplanation: {
              tier: RiskTier.WRITE,
              decision: "ciba-required",
              reason: "r",
              ruleName: "write-single-record",
              scopeRequested: "write",
            },
            diff: [{ field: "Promo Price", before: 100, after: 80 }],
            rollback: { action: "update_price", params: {} },
          }));

          const msg = buildBindingMessage({ ...emptyCs, operations: ops });
          expect(msg.length).toBeGreaterThan(0);
          expect(msg.length).toBeLessThanOrEqual(64);
          expect(msg).toBe(msg.trim());
          expect(/^[a-zA-Z0-9\s+\-_.,:#]+$/.test(msg)).toBe(true);
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe("Rollback builder & maxPriceChangePercent properties (5ae7038, 1e5fe4e)", () => {
  it("maxPriceChangePercent never returns NaN/Infinity and finds max across all diffs even when non-numeric diffs appear first", async () => {
    const diffArb: fc.Arbitrary<OperationDiff> = fc.record({
      field: fc.string({ minLength: 1, maxLength: 20 }),
      before: fc.oneof(
        fc.double({ min: 0.01, max: 10_000, noNaN: true, noDefaultInfinity: true }),
        fc.constantFrom("", "$129.99", "N/A", "Infinity", Number.POSITIVE_INFINITY),
      ),
      after: fc.oneof(
        fc.double({ min: 0, max: 10_000, noNaN: true, noDefaultInfinity: true }),
        fc.constantFrom("", "$99.99", "N/A", "Infinity", Number.POSITIVE_INFINITY),
      ),
    });

    await fc.assert(
      fc.property(fc.array(diffArb, { minLength: 0, maxLength: 8 }), (diffs) => {
        const result = maxPriceChangePercent(diffs);
        if (result !== undefined) {
          expect(Number.isFinite(result)).toBe(true);
          expect(result).toBeGreaterThanOrEqual(0);
        }

        // Keep fractional percentages so a change just above 25% still escalates.
        const validPcts: number[] = [];
        for (const d of diffs) {
          const from = Number(d.before);
          const to = Number(d.after);
          if (Number.isFinite(from) && from > 0 && Number.isFinite(to)) {
            validPcts.push(Math.abs(((from - to) / from) * 100));
          }
        }
        if (validPcts.length === 0) {
          expect(result).toBeUndefined();
        } else {
          expect(result).toBe(Math.max(...validPcts));
        }
      }),
      { numRuns: 300 },
    );
  });

  it("buildRollbackChangeSet rejects invalid statuses, missing execution, or rollback-of-rollback with RollbackValidationError", async () => {
    const nonRollbackStatuses = [
      "draft",
      "pending_approval",
      "approved",
      "executing",
      "expired",
      "denied",
      "rolled_back",
    ] as const;

    const baseCs: ChangeSet = {
      id: "cs-orig-1234",
      requestedBy: "original-author@test",
      originalPrompt: "discount",
      createdAt: new Date().toISOString(),
      status: "completed",
      operations: [],
      riskSummary: {
        maxTier: RiskTier.WRITE,
        operationsByTier: {},
        requiresCIBA: true,
        autonomousOps: 0,
        approvalRequiredOps: 1,
      },
      execution: {
        executedAt: new Date().toISOString(),
        results: [],
        receipt: {
          changeSetId: "cs-orig-1234",
          executedBy: "original-author@test",
          executedAt: new Date().toISOString(),
          oboChain: { user: "u", delegatedTo: [] },
          agentDelegations: [],
          verification: { checksRun: 0, checksPassed: 0, results: [] },
          rollbackInstructions: "",
          auditHash: "sha256:0",
        },
      },
    };

    for (const status of nonRollbackStatuses) {
      await expect(
        buildRollbackChangeSet({ ...baseCs, status }, "initiator@test"),
      ).rejects.toThrow(RollbackValidationError);
    }

    await expect(
      buildRollbackChangeSet({ ...baseCs, execution: undefined }, "initiator@test"),
    ).rejects.toThrow(RollbackValidationError);

    await expect(
      buildRollbackChangeSet({ ...baseCs, rollbackOf: "prev-cs" }, "initiator@test"),
    ).rejects.toThrow(RollbackValidationError);
  });

  it("buildRollbackChangeSet inverts only succeeded writer ops, preserves initiator, sets rollbackOf, and escalates when later bulk diff > 25%", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 3, maxLength: 30 }),
        fc.string({ minLength: 3, maxLength: 30 }),
        fc.integer({ min: 50, max: 200 }),
        async (origAuthor, initiator, basePrice) => {
          fc.pre(origAuthor !== initiator);
          // First diff is tiny (5%), second diff is huge (50% after inversion)
          const smallPromo = Number((basePrice * 0.95).toFixed(2));
          const bigPromo = Number((basePrice * 0.5).toFixed(2));

          const succeededOp: Operation = {
            id: "op-ok",
            agent: "writer",
            action: "bulk_price_change",
            target: "Running Shoes",
            tier: RiskTier.BULK,
            policyExplanation: {
              tier: RiskTier.BULK,
              decision: "ciba-escalated",
              reason: "r",
              ruleName: "write-bulk-records",
              scopeRequested: "write",
            },
            diff: [
              { field: "Promo Price (STR-001)", before: basePrice, after: smallPromo },
              { field: "Promo Price (STR-002)", before: basePrice, after: bigPromo },
            ],
            rollback: { action: "bulk_price_change", params: {} },
          };

          const failedOp: Operation = {
            ...succeededOp,
            id: "op-fail",
            action: "update_price",
            target: "STR-003 Failed Shoe",
            diff: [{ field: "Promo Price", before: 100, after: 80 }],
            rollback: { action: "update_price", params: {} },
          };

          const original: ChangeSet = {
            id: "cs-12345678",
            requestedBy: origAuthor,
            originalPrompt: "bulk discount",
            createdAt: new Date().toISOString(),
            status: "partial_failure",
            operations: [succeededOp, failedOp],
            riskSummary: {
              maxTier: RiskTier.BULK,
              operationsByTier: { 3: 2 },
              requiresCIBA: true,
              autonomousOps: 0,
              approvalRequiredOps: 2,
            },
            execution: {
              executedAt: new Date().toISOString(),
              results: [
                { operationId: "op-ok", status: "success", duration: 10 },
                { operationId: "op-fail", status: "failure", duration: 5, error: "err" },
              ],
              receipt: {
                changeSetId: "cs-12345678",
                executedBy: origAuthor,
                executedAt: new Date().toISOString(),
                oboChain: { user: origAuthor, delegatedTo: ["writer"] },
                agentDelegations: [],
                verification: { checksRun: 1, checksPassed: 1, results: [] },
                rollbackInstructions: "",
                auditHash: "sha256:abc",
              },
            },
          };

          const reversal = await buildRollbackChangeSet(original, initiator);
          expect(reversal.requestedBy).toBe(initiator);
          expect(reversal.rollbackOf).toBe(original.id);
          expect(reversal.operations).toHaveLength(1);
          expect(reversal.operations[0].diff[0].before).toBe(smallPromo);
          expect(reversal.operations[0].diff[0].after).toBe(basePrice);
          expect(reversal.operations[0].diff[1].before).toBe(bigPromo);
          expect(reversal.operations[0].diff[1].after).toBe(basePrice);
          expect(reversal.operations[0].tier).toBe(RiskTier.BULK);
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe("Executor verification read-back & approval status mapping (56d0e22, 6cb11e8)", () => {
  it("buildVerificationChecks matches both get_products and get_pricing tool results", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom("get_products" as const, "get_pricing" as const),
        fc.stringMatching(/^STR-\d{3}$/),
        fc.integer({ min: 10, max: 500 }).map((n) => `${n}.99`),
        (toolName, sku, promoPrice) => {
          const op: Operation = {
            id: "op-1",
            agent: "writer",
            action: "update_price",
            target: `${sku} Test Shoe`,
            tier: RiskTier.WRITE,
            policyExplanation: {
              tier: RiskTier.WRITE,
              decision: "ciba-required",
              reason: "r",
              ruleName: "write-single-record",
              scopeRequested: "write",
            },
            diff: [{ field: "Promo Price", before: "120.00", after: promoPrice }],
            rollback: { action: "update_price", params: {} },
          };

          const payload =
            toolName === "get_products"
              ? { products: [{ SKU: sku, "Promo Price": promoPrice }] }
              : { pricing: [{ SKU: sku, "Promo Price": promoPrice }] };

          const checks = buildVerificationChecks([op], [{ toolName, result: payload }]);
          expect(checks).toHaveLength(1);
          expect(checks[0].status).toBe("pass");
          expect(checks[0].actual).toBe(promoPrice);

          // Missing product data yields warnings, never throws
          const missingChecks = buildVerificationChecks([op], []);
          expect(missingChecks).toHaveLength(1);
          expect(missingChecks[0].status).toBe("warning");
        },
      ),
      { numRuns: 100 },
    );
  });

  it("mapApprovalCodeToStatus maps expired->expired, access_denied->denied, all others->draft", async () => {
    await fc.assert(
      fc.property(fc.string(), (code) => {
        const status = mapApprovalCodeToStatus(code);
        if (code === "expired") expect(status).toBe("expired");
        else if (code === "access_denied") expect(status).toBe("denied");
        else expect(status).toBe("draft");
      }),
      { numRuns: 200 },
    );
  });
});
