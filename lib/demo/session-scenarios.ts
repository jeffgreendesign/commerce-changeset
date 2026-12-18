/**
 * Plans a matched demo scenario against the visitor's current catalog.
 *
 * The canned scenarios in ./scenarios describe what each demo flow does
 * (which products, which fields, what percentage), but their diffs were
 * written against a fixed starting point. Planning them here instead means
 * every draft:
 *
 * - diffs from the current session state, so chained edits stack and a
 *   rollback restores the values that were actually replaced;
 * - gets fresh changeset and operation IDs, so two runs of the same prompt
 *   are separate timeline entries;
 * - goes through buildChangeSet(), so policy tiers, rollback instructions
 *   and proactive checks are computed the same way as for live drafts.
 */

import { buildChangeSet, type ParsedOperation } from "@/lib/changeset/builder";
import type { ChangeSet, Operation } from "@/lib/changeset/types";
import { formatPrice, parsePrice } from "@/lib/price";
import type { RepetitionSignal } from "@/lib/voice/types";

import { catalogRecords, describeProduct } from "./catalog";
import type { MockProduct } from "./mock-data";
import { ROLLBACK_GUIDANCE } from "./rollback-intent";
import type { DemoScenario } from "./scenarios";

const DEMO_USER = "auth0|demo-user-001";

export type DemoPlan =
  | { kind: "changeset"; changeSet: ChangeSet; reasoning: string; readerText: string }
  | { kind: "info"; reasoning: string; readerText?: string };

/** Percentage off the current base price, per discount scenario. */
const DISCOUNT_PERCENT: Record<string, number> = {
  "scenario-1": 20,
  "scenario-2": 15,
  "scenario-6": 90,
  "scenario-8": 40,
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** SKUs a scenario's template operations touch, in first-seen order. */
function templateSkus(template: ChangeSet): string[] {
  return [...new Set(template.operations.flatMap((op) => op.target.match(/STR-\d{3}/g) ?? []))];
}

function findProducts(catalog: readonly MockProduct[], skus: string[]): MockProduct[] {
  return skus.flatMap((sku) => catalog.find((p) => p.SKU === sku) ?? []);
}

/** A copy of a template with fresh IDs, for scenarios that are not rebased. */
function withFreshIds(template: ChangeSet): ChangeSet {
  const cs = structuredClone(template);
  cs.id = crypto.randomUUID();
  cs.createdAt = new Date().toISOString();
  cs.operations = cs.operations.map((op: Operation) => ({ ...op, id: crypto.randomUUID() }));
  return cs;
}

// ── Discount scenarios ──────────────────────────────────────────────

async function planDiscount(
  scenario: DemoScenario,
  catalog: readonly MockProduct[],
  percent: number,
): Promise<DemoPlan> {
  const template = scenario.changeSet;
  const products = findProducts(catalog, templateSkus(template));
  const isBulk = template.operations.some((op) => op.action === "bulk_price_change");
  const rows = products.map((p) => ({
    p,
    base: p["Base Price"],
    promo: parsePrice(p["Promo Price"]),
    active: p["Promo Active"].toUpperCase() === "TRUE",
    next: round2(p["Base Price"] * (1 - percent / 100)),
  }));

  const statusOps: ParsedOperation[] = rows
    .filter((r) => !r.active)
    .map((r) => ({
      agent: "writer",
      action: "set_promo_status",
      target: `${r.p.SKU} ${r.p.Name}`,
      diff: [{ field: "Promo Active", before: r.p["Promo Active"], after: "TRUE" }],
      operationType: "write",
      affectedRecords: 1,
    }));

  const repriced = rows.filter((r) => r.promo !== r.next);
  const priceOps: ParsedOperation[] = [];
  const bulkTarget = template.operations.find((op) => op.action === "bulk_price_change")?.target;
  if (isBulk && repriced.length >= 2 && bulkTarget) {
    priceOps.push({
      agent: "writer",
      action: "bulk_price_change",
      target: bulkTarget,
      diff: repriced.map((r) => ({ field: `Promo Price (${r.p.SKU})`, before: r.promo ?? "", after: r.next })),
      operationType: "write",
      affectedRecords: repriced.length,
      priceChangePercent: percent,
    });
  } else {
    for (const r of repriced) {
      priceOps.push({
        agent: "writer",
        action: "update_price",
        target: `${r.p.SKU} ${r.p.Name}`,
        diff: [{ field: "Promo Price", before: r.promo ?? "", after: r.next }],
        operationType: "write",
        affectedRecords: 1,
        priceChangePercent: percent,
      });
    }
  }

  const readerText = products.map(describeProduct).join("\n");
  const label = rows.length === 1 ? `${rows[0].p.Name} (${rows[0].p.SKU})` : `${rows.length} products`;
  if (statusOps.length + priceOps.length === 0) {
    return {
      kind: "info",
      reasoning: `${label} already ${rows.length === 1 ? "has" : "have"} an active ${percent}% promo price. No change needed.`,
      readerText,
    };
  }

  const changeSet = await buildChangeSet({
    requestedBy: DEMO_USER,
    originalPrompt: template.originalPrompt,
    operations: [...statusOps, ...priceOps],
    productData: catalogRecords(catalog),
  });

  let reasoning: string;
  if (rows.length === 1) {
    const r = rows[0];
    reasoning =
      `Applying a ${percent}% discount to ${label}: set the promo price to ${formatPrice(r.next)} ` +
      `(${percent}% off the current ${formatPrice(r.base)} base price)` +
      (r.active ? "" : " and activate the promotion") +
      "." +
      (r.active && r.promo !== null ? ` The current promo price is ${formatPrice(r.promo)}.` : "");
  } else {
    reasoning =
      `Applying a ${percent}% discount across ${label} (${rows.map((r) => r.p.SKU).join(", ")}), ` +
      `computed from each product's current base price.` +
      (statusOps.length > 0
        ? ` ${statusOps.length} promotion${statusOps.length === 1 ? " needs" : "s need"} activating first.`
        : "");
  }
  if (percent > 25) {
    reasoning += " A price change above 25% escalates to the BULK tier and needs escalated approval.";
  }
  const issues = changeSet.proactiveIssues?.length ?? 0;
  if (issues > 0) {
    reasoning += ` Proactive checks flagged ${issues} issue${issues === 1 ? "" : "s"} to review before approving.`;
  }

  if (template.repetitionSignal && statusOps.length >= 2) {
    const signal: RepetitionSignal = {
      isRepetitive: true,
      patternDescription: `${statusOps.length} set_promo_status operations detected, all activating promotions for the same discount.`,
      suggestedBulkAction: "bulk_price_change",
      affectedTargets: rows.map((r) => r.p.SKU),
      confirmationTable: rows.map((r) => ({
        sku: r.p.SKU,
        productName: r.p.Name,
        currentPrice: r.base,
        proposedPrice: r.next,
        field: "Promo Price",
      })),
    };
    changeSet.repetitionSignal = signal;
  }

  return { kind: "changeset", changeSet, reasoning, readerText };
}

// ── Inventory scenario ──────────────────────────────────────────────

async function planInventory(scenario: DemoScenario, catalog: readonly MockProduct[]): Promise<DemoPlan> {
  const template = scenario.changeSet;
  const operations: ParsedOperation[] = [];
  const notes: string[] = [];
  const products: MockProduct[] = [];
  for (const op of template.operations.filter((o) => o.action === "update_inventory_flag")) {
    const [product] = findProducts(catalog, templateSkus({ ...template, operations: [op] }));
    const after = op.diff[0]?.after;
    if (!product || typeof after !== "string") continue;
    products.push(product);
    const before = product.Inventory;
    const shown = /^\d+$/.test(before) ? `${before} units` : before;
    if (before === after) {
      notes.push(`${product.Name} (${product.SKU}) inventory is already ${after}. No change needed.`);
      continue;
    }
    notes.push(`${product.Name} (${product.SKU}) inventory is currently ${shown}. Updating it to ${after} to reflect restocked inventory.`);
    operations.push({
      agent: "writer",
      action: "update_inventory_flag",
      target: `${product.SKU} ${product.Name}`,
      diff: [{ field: "Inventory", before, after }],
      operationType: "write",
      affectedRecords: 1,
    });
  }

  const readerText = products.map(describeProduct).join("\n");
  if (operations.length === 0) {
    return { kind: "info", reasoning: notes.join(" ") || scenario.reasoning, readerText };
  }
  const changeSet = await buildChangeSet({
    requestedBy: DEMO_USER,
    originalPrompt: template.originalPrompt,
    operations,
    productData: catalogRecords(catalog),
  });
  return { kind: "changeset", changeSet, reasoning: notes.join(" "), readerText };
}

// ── Entry point ─────────────────────────────────────────────────────

export async function planDemoScenario(
  scenario: DemoScenario,
  catalog: readonly MockProduct[],
): Promise<DemoPlan> {
  const percent = DISCOUNT_PERCENT[scenario.id];
  if (percent !== undefined) return planDiscount(scenario, catalog, percent);

  switch (scenario.id) {
    case "scenario-4":
      // The real rollback lives in the client, which knows which change was
      // applied last. A canned reversal here would undo something else.
      return { kind: "info", reasoning: ROLLBACK_GUIDANCE };
    case "scenario-5":
      return planInventory(scenario, catalog);
    case "scenario-3": {
      const product = catalog.find((p) => p.SKU === "STR-001");
      return {
        kind: "changeset",
        changeSet: withFreshIds(scenario.changeSet),
        reasoning: scenario.reasoning,
        readerText: product ? describeProduct(product) : scenario.readerText,
      };
    }
    default:
      return {
        kind: "changeset",
        changeSet: withFreshIds(scenario.changeSet),
        reasoning: scenario.reasoning,
        readerText: scenario.readerText,
      };
  }
}
