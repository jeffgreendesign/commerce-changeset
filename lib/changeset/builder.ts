/**
 * Change Set builder — assembles a complete ChangeSet from parsed operations.
 *
 * For each operation: evaluates policy, computes rollback instructions,
 * and produces a risk summary. Returns a draft ChangeSet ready for review.
 */

import { evaluatePolicy } from "@/lib/policy/engine";
import { parsePrice } from "@/lib/price";
import { RiskTier } from "@/lib/policy/types";
import type { PolicyFact } from "@/lib/policy/types";
import { runProactiveChecks } from "@/lib/voice/proactive-insights";
import type { VoiceUserContext } from "@/lib/voice/types";
import type {
  ChangeSet,
  Operation,
  OperationDiff,
  RiskSummary,
  RollbackInstruction,
} from "./types";

// ── Input types ─────────────────────────────────────────────────────

/** A single operation parsed from the user's request by the LLM. */
export interface ParsedOperation {
  agent: "reader" | "writer" | "notifier";
  action: string;
  target: string;
  diff: OperationDiff[];
  operationType: PolicyFact["operationType"];
  affectedRecords?: number;
  priceChangePercent?: number;
}

export interface BuildChangeSetInput {
  requestedBy: string;
  originalPrompt: string;
  operations: ParsedOperation[];
  /** Voice-derived user context for stress-aware policy evaluation. */
  voiceContext?: VoiceUserContext;
  /** Current product data from reader agent, for proactive checks. */
  productData?: Record<string, string>[];
  /** Duration of the current voice session in minutes (for fatigue detection). */
  sessionDurationMinutes?: number;
}

// ── Rollback generation ─────────────────────────────────────────────

function generateRollback(op: ParsedOperation): RollbackInstruction {
  const firstDiff = op.diff[0];

  switch (op.action) {
    case "update_base_price":
      return {
        action: "update_base_price",
        params: {
          target: op.target,
          price: firstDiff?.before ?? 0,
        },
      };
    case "update_price":
      return {
        action: "update_price",
        params: {
          target: op.target,
          price: firstDiff?.before ?? 0,
        },
      };
    case "set_promo_status":
      return {
        action: "set_promo_status",
        params: {
          target: op.target,
          status: firstDiff?.before ?? false,
        },
      };
    case "update_inventory_flag":
      return {
        action: "update_inventory_flag",
        params: {
          target: op.target,
          inventory: firstDiff?.before ?? "",
        },
      };
    case "bulk_price_change":
      return {
        action: "bulk_price_change",
        params: {
          target: op.target,
          prices: Object.fromEntries(
            op.diff.map((d) => [d.field, d.before])
          ),
        },
      };
    case "create_product":
      return {
        action: "manual_review",
        params: {
          note: "Remove the created row from the Products sheet. Automatic deletion requires manual review.",
          target: op.target,
          sku: op.diff.find((d) => d.field === "SKU")?.after ?? "unknown",
        },
      };
    default:
      return {
        action: "manual_review",
        params: {
          note: `Automatic rollback not available for "${op.action}". Manual review required.`,
          target: op.target,
          originalValues: Object.fromEntries(
            op.diff.map((d) => [d.field, d.before])
          ),
        },
      };
  }
}

// ── Price change magnitude ──────────────────────────────────────────

/**
 * Percent change of a Base Price write, computed from its own diff. A base
 * price is always set, so both sides are numeric and the magnitude does not
 * need to come from the model.
 */
function basePriceChangePercent(op: ParsedOperation): number | undefined {
  const diff = op.diff[0];
  if (!diff) return undefined;
  const from = Number(diff.before);
  const to = Number(diff.after);
  if (!(from > 0) || !Number.isFinite(from) || !Number.isFinite(to)) return undefined;
  return Math.abs(((to - from) / from) * 100);
}

/**
 * Sheets may hold a base price as "$129.99". Store both sides as numbers so
 * the policy percent can be computed and a rollback writes a valid price.
 */
function normalizeBasePriceDiff(op: ParsedOperation): ParsedOperation {
  if (op.action !== "update_base_price") return op;
  return {
    ...op,
    diff: op.diff.map((d) => ({
      ...d,
      before: parsePrice(d.before) ?? d.before,
      after: parsePrice(d.after) ?? d.after,
    })),
  };
}

/** Absolute price-change percent for policy, never lower than the diff shows. */
function policyPriceChangePercent(op: ParsedOperation): number | undefined {
  const hinted = op.priceChangePercent === undefined
    ? undefined
    : Math.abs(op.priceChangePercent);
  if (op.action !== "update_base_price") return hinted;
  const computed = basePriceChangePercent(op);
  if (computed === undefined) return hinted;
  return hinted === undefined ? computed : Math.max(hinted, computed);
}

// ── Risk summary computation ────────────────────────────────────────

export function computeRiskSummary(operations: readonly Operation[]): RiskSummary {
  const operationsByTier: Record<number, number> = {};
  let maxTier: RiskTier = RiskTier.READ;
  let autonomousOps = 0;
  let approvalRequiredOps = 0;

  for (const op of operations) {
    operationsByTier[op.tier] = (operationsByTier[op.tier] ?? 0) + 1;
    if (op.tier > maxTier) {
      maxTier = op.tier;
    }
    if (op.policyExplanation.decision === "auto-approve") {
      autonomousOps++;
    } else {
      approvalRequiredOps++;
    }
  }

  return {
    maxTier,
    operationsByTier,
    requiresCIBA: maxTier >= RiskTier.WRITE,
    autonomousOps,
    approvalRequiredOps,
  };
}

// ── Builder ─────────────────────────────────────────────────────────

// Policy must describe the agent that will actually run. Model-supplied
// operationType and affectedRecords are hints, not execution authority.
const operationTypeByAgent = {
  reader: "read",
  writer: "write",
  notifier: "notify",
} satisfies Record<Operation["agent"], PolicyFact["operationType"]>;

/**
 * Build a complete ChangeSet from parsed operations.
 *
 * Each operation is evaluated against the policy engine and assigned a
 * risk tier, policy explanation, and rollback instruction. The resulting
 * ChangeSet is returned in `draft` status.
 */
export async function buildChangeSet(
  input: BuildChangeSetInput
): Promise<ChangeSet> {
  // Filter out no-op operations where before === after for every diff entry.
  const actionable = input.operations.map(normalizeBasePriceDiff).filter((parsed) => {
    const isNoOp = parsed.diff.every(
      (d) =>
        String(d.before).trim().toLowerCase() ===
        String(d.after).trim().toLowerCase()
    );
    if (isNoOp) {
      console.log(
        `[builder] Skipping no-op: ${parsed.action} on ${parsed.target} (before === after)`
      );
    }
    return !isNoOp;
  });

  const operations: Operation[] = await Promise.all(
    actionable.map(async (parsed) => {
      const fact: PolicyFact = {
        operationType: operationTypeByAgent[parsed.agent],
        affectedRecords: parsed.action === "bulk_price_change" ? parsed.diff.length : 1,
        priceChangePercent: policyPriceChangePercent(parsed),
        // Pass voice context signals into policy evaluation
        userStressLevel: input.voiceContext?.voiceMetrics.stressLevel,
        sessionDurationMinutes: input.sessionDurationMinutes,
      };

      const policyExplanation = await evaluatePolicy(fact);

      const op = {
        id: crypto.randomUUID(),
        agent: parsed.agent,
        action: parsed.action,
        target: parsed.target,
        tier: policyExplanation.tier,
        policyExplanation,
        diff: parsed.diff,
        rollback: generateRollback(parsed),
      };
      console.log(`[builder] Op ${op.action} on ${op.target} → tier ${op.tier}, policy: ${policyExplanation.ruleName}`);
      return op;
    })
  );

  // Run proactive checks if product data is available
  const proactiveIssues = input.productData
    ? runProactiveChecks(actionable, input.productData)
    : [];

  if (proactiveIssues.length > 0) {
    console.log(`[builder] Proactive checks found ${proactiveIssues.length} issue(s): ${proactiveIssues.map((i) => `${i.severity}: ${i.description.slice(0, 60)}`).join("; ")}`);
  }

  return {
    id: crypto.randomUUID(),
    requestedBy: input.requestedBy,
    originalPrompt: input.originalPrompt,
    createdAt: new Date().toISOString(),
    status: "draft",
    operations,
    riskSummary: computeRiskSummary(operations),
    voiceContext: input.voiceContext,
    proactiveIssues: proactiveIssues.length > 0 ? proactiveIssues : undefined,
  };
}
