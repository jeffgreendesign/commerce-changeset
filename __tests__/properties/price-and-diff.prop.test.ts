import { describe, expect, it } from "vitest";
import * as fc from "fast-check";

import { formatPrice, parsePrice, resolvePriceChange } from "@/lib/price";
import { DEMO_SCENARIOS } from "@/lib/demo/scenarios";
import {
  computeChange,
  formatValue,
  isCurrencyField,
} from "@/components/changeset/diff-view";

describe("Price parsing & diff resolution properties (b24a8f4)", () => {
  it("parsePrice never returns NaN or non-finite numbers for arbitrary inputs", async () => {
    await fc.assert(
      fc.property(fc.anything(), (val) => {
        const result = parsePrice(val);
        if (result !== null) {
          expect(typeof result).toBe("number");
          expect(Number.isFinite(result)).toBe(true);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("parsePrice returns null for huge digit strings that overflow IEEE-754 Infinity", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 310, max: 400 }),
        fc.constantFrom("", "$", " $"),
        (digits, prefix) => {
          const huge = `${prefix}${"9".repeat(digits)}`;
          const result = parsePrice(huge);
          expect(result).toBeNull();
        },
      ),
      { numRuns: 50 },
    );
  });

  it("parsePrice round-trips formatted currency strings with commas and whitespace", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 9_999_999 }),
        fc.constantFrom("", "$", " $ ", "USD "),
        (cents, prefix) => {
          const expected = cents / 100;
          const formatted = `${prefix}${expected.toLocaleString("en-US", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`;
          const parsed = parsePrice(formatted);
          expect(parsed).toBeCloseTo(expected, 2);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("resolvePriceChange falls back to currentPrice on any blank/unparseable side and never produces NaN", async () => {
    const blankOrGarbage = fc.oneof(
      fc.constant(""),
      fc.constant("   "),
      fc.constant("—"),
      fc.constant("N/A"),
      fc.constant("TRUE"),
      fc.constant(null),
      fc.constant(undefined),
      fc.constant(Number.NaN),
      fc.boolean(),
    );
    const finitePrice = fc.double({
      min: 0.01,
      max: 100_000,
      noNaN: true,
      noDefaultInfinity: true,
    });

    await fc.assert(
      fc.property(
        fc.oneof(blankOrGarbage, finitePrice),
        fc.oneof(blankOrGarbage, finitePrice),
        finitePrice,
        (before, after, currentPrice) => {
          const res = resolvePriceChange(before, after, currentPrice);
          expect(Number.isFinite(res.before)).toBe(true);
          expect(Number.isFinite(res.after)).toBe(true);
          expect(formatPrice(res.before)).not.toContain("NaN");
          expect(formatPrice(res.after)).not.toContain("NaN");
          expect(formatPrice(res.before)).not.toContain("Infinity");
          expect(formatPrice(res.after)).not.toContain("Infinity");

          if (parsePrice(before) === null) {
            expect(res.before).toBe(currentPrice);
          }
          if (parsePrice(after) === null) {
            expect(res.after).toBe(currentPrice);
          }

          if (res.change !== null) {
            expect(Number.isFinite(res.change.pct)).toBe(true);
            expect(res.change.pct).toBeGreaterThan(0);
            expect(res.change.direction).toBe(
              res.after > res.before ? "up" : "down",
            );
          } else {
            expect(res.before === 0 || res.before === res.after).toBe(true);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it("every price diff across all demo scenarios resolves without NaN", () => {
    for (const scenario of DEMO_SCENARIOS) {
      for (const op of scenario.changeSet.operations) {
        for (const diff of op.diff) {
          if (!/price/i.test(diff.field)) continue;
          const res = resolvePriceChange(diff.before, diff.after, 100);
          expect(Number.isFinite(res.before)).toBe(true);
          expect(Number.isFinite(res.after)).toBe(true);
          expect(formatPrice(res.before)).not.toContain("NaN");
          expect(formatPrice(res.after)).not.toContain("NaN");
        }
      }
    }
  });
});

describe("DiffView currency field anchoring & formatting properties (06b09cd, 6e0d87c)", () => {
  it("isCurrencyField matches only anchored Price / Base Price / Promo Price (optional parens)", async () => {
    const validCurrencyFields = fc.oneof(
      fc.constant("Price"),
      fc
        .tuple(
          fc.constantFrom("Promo", "Base"),
          fc.constantFrom("", " ", "  "),
          fc.option(
            fc.stringMatching(/^[A-Z]{3}-\d{3}$/).map((sku) => ` (${sku})`),
            { nil: "" },
          ),
        )
        .map(([kind, sp, paren]) => `${kind}${sp}Price${paren}`),
    );

    await fc.assert(
      fc.property(validCurrencyFields, (field) => {
        expect(isCurrencyField(field)).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it("isCurrencyField rejects non-price fields and unanchored suffixes like 'Promo Price Note'", async () => {
    const nonCurrencyFields = fc.oneof(
      fc.constantFrom(
        "Inventory",
        "Promo Active",
        "SKU",
        "Name",
        "Category",
        "Image URL",
      ),
      fc
        .tuple(
          fc.constantFrom("Promo Price", "Base Price", "Price"),
          fc.stringMatching(/^[A-Za-z0-9_]+$/),
        )
        .map(([prefix, suffix]) => `${prefix} ${suffix}`),
    );

    await fc.assert(
      fc.property(nonCurrencyFields, (field) => {
        expect(isCurrencyField(field)).toBe(false);
      }),
      { numRuns: 150 },
    );
  });

  it("formatValue never adds '$' to non-currency fields (e.g. numeric Inventory)", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000 }),
        fc.constantFrom(
          "Inventory",
          "Stock",
          "Promo Price Note",
          "Quantity",
          "SKU",
        ),
        (num, field) => {
          const out = formatValue(num, field);
          expect(out).toBe(String(num));
          expect(out.startsWith("$")).toBe(false);
        },
      ),
      { numRuns: 150 },
    );
  });

  it("computeChange returns null for non-currency fields and never produces NaN/Infinity", async () => {
    await fc.assert(
      fc.property(
        fc.oneof(fc.integer({ min: 0, max: 10_000 }), fc.string()),
        fc.oneof(fc.integer({ min: 0, max: 10_000 }), fc.string()),
        fc.constantFrom("Inventory", "Promo Active", "Base Price Note"),
        (before, after, field) => {
          expect(computeChange(before, after, field)).toBeNull();
        },
      ),
      { numRuns: 150 },
    );

    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000 }).map((c) => (c / 100).toFixed(2)),
        fc.integer({ min: 0, max: 100_000 }).map((c) => (c / 100).toFixed(2)),
        fc.constantFrom(
          "Promo Price",
          "Base Price",
          "Price",
          "Promo Price (STR-001)",
        ),
        (before, after, field) => {
          const res = computeChange(before, after, field);
          if (Number(before) === 0) {
            expect(res).toBeNull();
          } else {
            expect(res).not.toBeNull();
            expect(Number.isFinite(res!.percent)).toBe(true);
            expect(res!.percent).toBeGreaterThanOrEqual(0);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
