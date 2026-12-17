/**
 * Deterministic demo handling for explicit price-change requests.
 *
 * The canned demo scenarios cannot express "change the price to $139.99":
 * the closest one is a 20% promo discount. Requests that name a target
 * amount (and no percentage) are parsed here instead, before keyword
 * matching, and turned into a real changeset through buildChangeSet().
 *
 * - A plain price change updates the Base Price (update_base_price).
 * - Only an explicit promo/sale/discount price updates the Promo Price
 *   (update_price), plus set_promo_status when the promo is not active.
 */

import { buildChangeSet, type ParsedOperation } from "@/lib/changeset/builder";
import type { ChangeSet } from "@/lib/changeset/types";
import { formatPrice, parsePrice } from "@/lib/price";

import { MOCK_PRODUCTS } from "./mock-data";

const DEMO_USER = "auth0|demo-user-001";

/** Context the workspace appends to a user message. */
const SELECTED_MARKER = "\n\nSelected products:";

export interface DemoMessage {
  /** What the user actually typed. */
  userText: string;
  /** SKUs from the appended "Selected products" context, if any. */
  selectedSkus: string[];
}

/** Split the user's own text from the appended selection context. */
export function splitDemoMessage(message: string): DemoMessage {
  const at = message.indexOf(SELECTED_MARKER);
  if (at === -1) return { userText: message.trim(), selectedSkus: [] };
  const context = message.slice(at + SELECTED_MARKER.length);
  const selectedSkus = [...context.matchAll(/\((STR-\d{3})\)/gi)].map((m) => m[1].toUpperCase());
  return { userText: message.slice(0, at).trim(), selectedSkus: [...new Set(selectedSkus)] };
}

// ── Intent parsing ──────────────────────────────────────────────────

export interface PriceIntent {
  amount: number;
  /** True when the user asked for a promo/sale/discount price. */
  promo: boolean;
}

const CHANGE_VERB = /\b(change|changing|set|setting|make|update|raise|increase|lower|decrease|drop|reduce|bump|adjust|put|move|reprice)\b/i;
const PROMO_WORDS = /\b(promo|promotional|promotion|sale|discount|discounted|markdown|clearance)\b/i;
// Bulk, relative, and non-price requests are not single target prices.
const NOT_A_TARGET = /\b(all|every|each|by\s+\$?\d+|off|inventory|stock|units?|quantity|qty)\b/i;
const PRICE_WORDS = /\b(price|priced|pricing|cost)\b/i;
const AMOUNT = String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)`;

/**
 * Parse an explicit "set the price to X" request. Returns null for anything
 * else (percentages, relative changes, bulk requests, questions).
 *
 * A bare number counts as a price only when the text says "price" or the
 * number has cents ("change to 139.99"), so "move the launch to 12" is not
 * read as a price.
 */
export function parsePriceIntent(userText: string): PriceIntent | null {
  if (userText.includes("%")) return null;
  if (!CHANGE_VERB.test(userText)) return null;
  if (NOT_A_TARGET.test(userText)) return null;

  // Prefer the amount after "to"/"at"/"for" ("from $129.99 to $139.99").
  const toAmount = new RegExp(String.raw`\b(?:to|at|for)\s+(\$?)\s*${AMOUNT}(?![\d.,]*\d)`, "i").exec(userText);
  let raw: string | undefined;
  if (toAmount) {
    const [, dollar, value] = toAmount;
    if (dollar || PRICE_WORDS.test(userText) || /\.\d{2}$/.test(value)) raw = value;
  }
  if (!raw) {
    const dollars = [...userText.matchAll(new RegExp(String.raw`\$\s*${AMOUNT}(?![\d.,]*\d)`, "g"))].map((m) => m[1]);
    if (new Set(dollars).size !== 1) return null;
    raw = dollars[0];
  }

  const amount = parsePrice(raw);
  if (amount === null || amount <= 0) return null;
  return { amount: Math.round(amount * 100) / 100, promo: PROMO_WORDS.test(userText) };
}

// ── Target resolution ───────────────────────────────────────────────

type MockProduct = (typeof MOCK_PRODUCTS)[number];

/** SKUs named in the text, by SKU or by full product name. */
function namedSkus(userText: string): string[] {
  const lower = userText.toLowerCase();
  const skus = new Set<string>();
  for (const m of userText.matchAll(/\bSTR-\d{3}\b/gi)) skus.add(m[0].toUpperCase());
  for (const p of MOCK_PRODUCTS) {
    if (lower.includes(p.Name.toLowerCase())) skus.add(p.SKU);
  }
  return [...skus];
}

/**
 * The product a price request applies to: one named in the text, else the
 * single selected product. Anything ambiguous or unknown returns null.
 */
export function resolveTarget(message: DemoMessage): MockProduct | null {
  const named = namedSkus(message.userText);
  const candidates = named.length > 0 ? named : message.selectedSkus;
  if (candidates.length !== 1) return null;
  return MOCK_PRODUCTS.find((p) => p.SKU === candidates[0]) ?? null;
}

// ── Changeset assembly ──────────────────────────────────────────────

export type DemoPriceResult =
  | { kind: "changeset"; changeSet: ChangeSet; reasoning: string; readerText: string }
  | { kind: "clarify"; reasoning: string };

function percent(from: number, to: number): number {
  return Math.round((Math.abs(to - from) / from) * 10000) / 100;
}

function productLine(p: MockProduct): string {
  const promo = parsePrice(p["Promo Price"]);
  const promoText = promo === null ? "no promo price" : `Promo Price ${formatPrice(promo)}`;
  return `${p.Name} (${p.SKU}): Base Price ${formatPrice(p["Base Price"])}, ${promoText}, Promo Active ${p["Promo Active"]}, Inventory ${p.Inventory}.`;
}

function productRecords(): Record<string, string>[] {
  return MOCK_PRODUCTS.map((p) => ({
    SKU: p.SKU,
    Name: p.Name,
    Category: p.Category,
    "Base Price": String(p["Base Price"]),
    "Promo Price": p["Promo Price"],
    "Promo Active": p["Promo Active"],
    Inventory: p.Inventory,
  }));
}

function planOperations(product: MockProduct, intent: PriceIntent): { operations: ParsedOperation[]; reasoning: string } {
  const target = `${product.SKU} ${product.Name}`;
  const base = product["Base Price"];
  const label = `${product.Name} (${product.SKU})`;

  if (!intent.promo) {
    if (intent.amount === base) {
      return { operations: [], reasoning: `${label} base price is already ${formatPrice(base)}. No change needed.` };
    }
    const direction = intent.amount > base ? "+" : "-";
    return {
      operations: [{
        agent: "writer",
        action: "update_base_price",
        target,
        diff: [{ field: "Base Price", before: base, after: intent.amount }],
        operationType: "write",
        affectedRecords: 1,
        priceChangePercent: percent(base, intent.amount),
      }],
      reasoning:
        `Changing ${label} base price from ${formatPrice(base)} to ${formatPrice(intent.amount)} ` +
        `(${direction}${percent(base, intent.amount).toFixed(1)}%). This is a plain price change, so Promo Price and Promo Active stay as they are.`,
    };
  }

  const currentPromo = parsePrice(product["Promo Price"]);
  const promoActive = product["Promo Active"].toUpperCase() === "TRUE";
  if (promoActive && currentPromo === intent.amount) {
    return { operations: [], reasoning: `${label} already has an active promo price of ${formatPrice(intent.amount)}. No change needed.` };
  }

  const operations: ParsedOperation[] = [];
  if (!promoActive) {
    operations.push({
      agent: "writer",
      action: "set_promo_status",
      target,
      diff: [{ field: "Promo Active", before: product["Promo Active"], after: "TRUE" }],
      operationType: "write",
      affectedRecords: 1,
    });
  }
  if (currentPromo !== intent.amount) {
    operations.push({
      agent: "writer",
      action: "update_price",
      target,
      diff: [{ field: "Promo Price", before: currentPromo ?? "", after: intent.amount }],
      operationType: "write",
      affectedRecords: 1,
      priceChangePercent: percent(base, intent.amount),
    });
  }
  return {
    operations,
    reasoning:
      `Setting ${label} promo price to ${formatPrice(intent.amount)} ` +
      `(${percent(base, intent.amount).toFixed(1)}% off the ${formatPrice(base)} base price)` +
      (promoActive ? "." : " and activating the promotion."),
  };
}

/**
 * Build a demo changeset for an explicit price-change request, or return
 * null when the message is not one (the caller then uses the classifier).
 */
export async function buildDemoPriceChange(message: string): Promise<DemoPriceResult | null> {
  const parsed = splitDemoMessage(message);
  const intent = parsePriceIntent(parsed.userText);
  if (!intent) return null;

  const product = resolveTarget(parsed);
  if (!product) {
    return {
      kind: "clarify",
      reasoning:
        `Which product should be set to ${formatPrice(intent.amount)}? ` +
        `Select a single product or name it, for example "Change price of STR-001 to ${formatPrice(intent.amount)}".`,
    };
  }

  if (intent.promo && intent.amount >= product["Base Price"]) {
    return {
      kind: "clarify",
      reasoning:
        `A promo price must be below the base price. ${product.Name} (${product.SKU}) has a base price of ${formatPrice(product["Base Price"])}. ` +
        `To change the regular price instead, ask to "change the price to ${formatPrice(intent.amount)}".`,
    };
  }

  const { operations, reasoning } = planOperations(product, intent);
  const changeSet = await buildChangeSet({
    requestedBy: DEMO_USER,
    originalPrompt: parsed.userText,
    operations,
    productData: productRecords(),
  });
  return { kind: "changeset", changeSet, reasoning, readerText: productLine(product) };
}
