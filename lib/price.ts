/**
 * Price parsing for values that arrive from Google Sheets cells, orchestrator
 * diffs, and demo scenarios.
 *
 * Those sources mix numbers (`129.99`), currency strings (`"$109.99"`,
 * `"$1,299.00"`), and blanks (`""` for "no promo price set"). A bare
 * `parseFloat` turns a blank into `NaN`, and `NaN.toFixed(2)` renders as
 * `"$NaN"`, so every display path should go through `parsePrice` and handle
 * the `null` it returns for anything that is not a price.
 */

/** Parse a price, or return `null` for blanks and non-numeric values. */
export function parsePrice(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  // Strip currency symbols, thousands separators, and whitespace.
  const cleaned = value.replace(/[^0-9.-]/g, "");
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface PriceChange {
  /** Price before the change, falling back to the product's current price. */
  before: number;
  /** Price after the change, falling back to the product's current price. */
  after: number;
  /** Percent change, or `null` when there is no change or no usable base. */
  change: { pct: number; direction: "up" | "down" } | null;
}

/**
 * Resolve both sides of a price diff into displayable numbers.
 *
 * A blank side means the field had (or will have) no value: a promo price
 * being set for the first time has `before: ""`, and a rollback that clears
 * the promo has `after: ""`. The price the shopper actually sees on that side
 * is then the product's base price, so that is the fallback.
 */
export function resolvePriceChange(
  before: unknown,
  after: unknown,
  currentPrice: number
): PriceChange {
  const b = parsePrice(before) ?? currentPrice;
  const a = parsePrice(after) ?? currentPrice;
  const pct = b === 0 ? 0 : ((a - b) / b) * 100;
  return {
    before: b,
    after: a,
    change:
      pct === 0 || !Number.isFinite(pct)
        ? null
        : { pct: Math.abs(pct), direction: pct > 0 ? "up" : "down" },
  };
}

/** Format a parsed price for display, e.g. `129.99` → `"$129.99"`. */
export function formatPrice(value: number): string {
  return `$${value.toFixed(2)}`;
}
