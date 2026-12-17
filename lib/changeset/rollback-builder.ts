/**
 * Rollback builder — converts a completed changeset into a reversal draft.
 *
 * Takes each successfully-executed writer operation, inverts its diffs
 * (swap before/after), and runs the result through the standard
 * buildChangeSet() pipeline so policy evaluation, risk tiers, and new
 * rollback instructions are computed normally.
 */

import { buildChangeSet } from "./builder";
import type { ParsedOperation } from "./builder";
import type { ChangeSet, OperationDiff } from "./types";

/** Thrown for known validation failures that should surface as 400. */
export class RollbackValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RollbackValidationError";
  }
}

/**
 * Compute the maximum absolute price change percent across a set of
 * inverted diffs. Returns undefined if no valid numeric pairs exist.
 */
export function maxPriceChangePercent(
  diffs: OperationDiff[]
): number | undefined {
  let max: number | undefined;
  for (const d of diffs) {
    const from = Number(d.before);
    const to = Number(d.after);
    if (from > 0 && Number.isFinite(from) && Number.isFinite(to)) {
      const pct = Math.abs(((from - to) / from) * 100);
      if (max === undefined || pct > max) {
        max = pct;
      }
    }
  }
  return max;
}

/**
 * Build a reversal changeset from an executed original.
 *
 * Only writer operations reported as successful are reversed. A failed
 * multi-row write may need manual reconciliation. The draft goes through
 * the normal execution pipeline (including CIBA approval for writes).
 */
export async function buildRollbackChangeSet(
  original: ChangeSet,
  initiator: string,
): Promise<ChangeSet> {
  if (original.status !== "completed" && original.status !== "partial_failure") {
    throw new RollbackValidationError(
      `Cannot roll back a changeset with status "${original.status}". ` +
        `Only "completed" or "partial_failure" changesets can be rolled back.`
    );
  }

  if (!original.execution) {
    throw new RollbackValidationError(
      "Cannot roll back a changeset with no execution data."
    );
  }

  if (original.rollbackOf) {
    throw new RollbackValidationError(
      "Cannot roll back a rollback changeset."
    );
  }

  const { results, receipt } = original.execution;
  const ids = new Set(original.operations.map((op) => op.id));
  const writers = original.operations.filter((op) => op.agent === "writer");
  const statuses = new Map(results.map((r) => [r.operationId, r.status]));
  if (
    receipt.changeSetId !== original.id ||
    ids.size !== original.operations.length ||
    statuses.size !== results.length ||
    statuses.size !== writers.length ||
    writers.some((op) => !statuses.has(op.id))
  ) {
    throw new RollbackValidationError(
      "Expected a matching receipt and one result per unique writer operation."
    );
  }

  const succeeded = writers.filter((op) => statuses.get(op.id) === "success");
  if (succeeded.length === 0) {
    throw new RollbackValidationError(
      "No successfully-executed writer operations to roll back."
    );
  }

  // Unwind sequential writes to the same cell in last-in, first-out order.
  const reversedOps: ParsedOperation[] = succeeded.reverse().map((op) => {
    if (
      op.rollback.action !== op.action ||
      !["update_base_price", "update_price", "bulk_price_change", "set_promo_status", "update_inventory_flag"].includes(op.action)
    ) {
      throw new RollbackValidationError(
        `Operation "${op.action}" requires manual rollback review.`
      );
    }
    const invertedDiffs = op.diff.map((d) => ({
      field: d.field,
      before: d.after,
      after: d.before,
    }));

    const affectedRecords =
      op.action === "bulk_price_change" ? op.diff.length : 1;

    let priceChangePercent: number | undefined;
    if (
      op.action === "update_base_price" ||
      op.action === "update_price" ||
      op.action === "bulk_price_change"
    ) {
      priceChangePercent = maxPriceChangePercent(invertedDiffs);
    }

    return {
      agent: "writer" as const,
      action: op.action,
      target: op.target,
      diff: invertedDiffs,
      operationType: "write" as const,
      affectedRecords,
      priceChangePercent,
    };
  });

  console.log(
    `[rollback-builder] Building reversal for ${original.id.slice(0, 8)} — ` +
      `${reversedOps.length} operation(s) to reverse`
  );

  const reversal = await buildChangeSet({
    requestedBy: initiator,
    originalPrompt: `Rollback of changeset ${original.id.slice(0, 8)}`,
    operations: reversedOps,
  });

  reversal.rollbackOf = original.id;

  return reversal;
}
