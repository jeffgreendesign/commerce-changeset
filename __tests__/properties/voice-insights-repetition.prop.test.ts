import { describe, expect, it } from "vitest";
import * as fc from "fast-check";

import {
  runProactiveChecks,
  type ProactiveCheckOperation,
} from "@/lib/voice/proactive-insights";
import { detectRepetition } from "@/lib/voice/repetition-detector";
import type { ParsedOperation } from "@/lib/changeset/builder";

describe("Proactive insights properties (e350a54, ed90940, 2e66968, 9050c8c, 0f4e709, b84c30c)", () => {
  it("clamps minMarginPercent to [0, 100] with NaN/Infinity fallback to 15 and enforces margin floor only on promo fields", async () => {
    const skuArb = fc
      .tuple(
        fc.stringMatching(/^[A-Z]{2,4}$/),
        fc.integer({ min: 100, max: 9999 }),
      )
      .map(([prefix, num]) => `${prefix}-${num}`);

    await fc.assert(
      fc.property(
        skuArb,
        fc.double({ min: 10, max: 500, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.01, max: 500, noNaN: true, noDefaultInfinity: true }),
        fc.oneof(
          fc.double({ min: -50, max: 150, noNaN: false, noDefaultInfinity: false }),
          fc.constant(15),
        ),
        (sku, basePrice, afterPrice, rawMinMargin) => {
          const safeMargin = Number.isFinite(rawMinMargin)
            ? Math.max(0, Math.min(100, rawMinMargin))
            : 15;

          const products = [
            {
              SKU: sku,
              "Base Price": String(basePrice),
              "Promo Price": "",
              "Promo Active": "TRUE",
            },
          ];

          // Base Price update must NEVER trigger margin floor errors or large discount warnings (9050c8c)
          const baseOp: ProactiveCheckOperation = {
            action: "update_price",
            target: `${sku} Test Shoe`,
            diff: [{ field: "Base Price", before: basePrice, after: afterPrice }],
          };
          const baseIssues = runProactiveChecks([baseOp], products, rawMinMargin);
          expect(baseIssues.filter((i) => i.severity === "error")).toHaveLength(0);

          // Promo Price update enforces exact clamped margin floor
          const promoOp: ProactiveCheckOperation = {
            action: "update_price",
            target: `${sku} Test Shoe`,
            diff: [{ field: "Promo Price", before: basePrice, after: afterPrice }],
          };
          const promoIssues = runProactiveChecks([promoOp], products, rawMinMargin);
          const discountPercent = ((basePrice - afterPrice) / basePrice) * 100;
          const remainingMarginPercent = 100 - discountPercent;

          const errors = promoIssues.filter((i) => i.severity === "error");
          if (remainingMarginPercent < safeMargin) {
            expect(errors).toHaveLength(1);
            expect(errors[0].suggestedFix?.suggestedValue).toBe(
              Number((basePrice * (safeMargin / 100)).toFixed(2)),
            );
          } else {
            expect(errors).toHaveLength(0);
          }

          const largeDiscountWarnings = promoIssues.filter(
            (i) => i.severity === "warning" && i.description.includes("discount"),
          );
          if (discountPercent > 50 && remainingMarginPercent >= safeMargin) {
            expect(largeDiscountWarnings).toHaveLength(1);
          } else {
            expect(largeDiscountWarnings).toHaveLength(0);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("checkInconsistencies iterates ALL diff entries (not just diff[0]) and base-price updates do not suppress missing-promo-price warning (2e66968, 0f4e709)", async () => {
    const skuArb = fc
      .tuple(
        fc.stringMatching(/^[A-Z]{2,4}$/),
        fc.integer({ min: 100, max: 9999 }),
      )
      .map(([prefix, num]) => `${prefix}-${num}`);

    await fc.assert(
      fc.property(skuArb, skuArb, (sku1, sku2) => {
        fc.pre(sku1 !== sku2);
        const products = [
          { SKU: sku1, "Base Price": "100", "Promo Price": "", "Promo Active": "FALSE" },
          { SKU: sku2, "Base Price": "100", "Promo Price": "", "Promo Active": "FALSE" },
        ];

        // Multi-diff set_promo_status where sku2 is in diff[1], plus a Base Price update on sku2
        const ops: ProactiveCheckOperation[] = [
          {
            action: "set_promo_status",
            target: "Batch Promo",
            diff: [
              { field: `Promo Active (${sku1})`, before: "FALSE", after: "TRUE" },
              { field: `Promo Active (${sku2})`, before: "FALSE", after: "TRUE" },
            ],
          },
          {
            action: "update_price",
            target: `${sku2} Item`,
            diff: [{ field: "Base Price", before: 100, after: 95 }],
          },
        ];

        const issues = runProactiveChecks(ops, products);
        const warnedSkus = new Set(
          issues
            .filter(
              (i) =>
                i.severity === "warning" &&
                i.description.includes("no promo price exists"),
            )
            .map((i) => i.operationId),
        );

        // Both sku1 (diff[0]) and sku2 (diff[1], despite Base Price update) MUST be warned
        expect(warnedSkus.has(sku1)).toBe(true);
        expect(warnedSkus.has(sku2)).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it("checkDuplicateTargets preserves colons inside op.target via indexOf/slice (e350a54)", async () => {
    await fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z_]{3,15}$/),
        fc.stringMatching(/^[A-Z]{3}-\d{3}$/),
        fc.stringMatching(/^[A-Za-z0-9 ]{1,15}$/),
        fc.stringMatching(/^[A-Za-z0-9 ]{1,15}$/),
        (action, sku, part1, part2) => {
          const targetWithColons = `${sku} ${part1}: ${part2}: edition`;
          const op: ProactiveCheckOperation = {
            action,
            target: targetWithColons,
            diff: [{ field: "Inventory", before: "in_stock", after: "low_stock" }],
          };
          const issues = runProactiveChecks([op, op], []);
          const dup = issues.find((i) => i.description.includes("duplicate"));
          expect(dup).toBeDefined();
          expect(dup!.operationId).toBe(targetWithColons);
          expect(dup!.description).toContain(targetWithColons);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("Repetition detector properties (e350a54, ed90940, 2e66968, 9050c8c, 0f4e709)", () => {
  it("skips actions without bulk equivalent (including Object.prototype keys like 'toString' or 'constructor')", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(
          "set_promo_status",
          "update_inventory_flag",
          "create_product",
          "toString",
          "constructor",
          "valueOf",
          "hasOwnProperty",
        ),
        (action) => {
          const ops: ParsedOperation[] = [1, 2, 3].map((i) => ({
            agent: "writer",
            action,
            target: `Item ${i}`, // distinct non-SKU targets so category path doesn't trigger
            diff: [{ field: "Inventory", before: "in_stock", after: "low_stock" }],
            operationType: "write",
          }));

          const signal = detectRepetition(ops);
          expect(signal.isRepetitive).toBe(false);
          expect(signal.suggestedBulkAction).toBeUndefined();
        },
      ),
      { numRuns: 50 },
    );
  });

  it("only includes uniform discount label when ALL repeated ops define priceChangePercent within <1% (2e66968)", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 5, max: 50 }),
        fc.boolean(),
        (pct, omitOne) => {
          const ops: ParsedOperation[] = [1, 2, 3].map((i) => ({
            agent: "writer",
            action: "update_price",
            target: `AB-000${i} Product ${i}`,
            diff: [{ field: "Promo Price", before: 100, after: 100 - pct }],
            operationType: "write",
            priceChangePercent: omitOne && i === 3 ? undefined : pct,
          }));

          const signal = detectRepetition(ops);
          expect(signal.isRepetitive).toBe(true);
          expect(signal.suggestedBulkAction).toBe("bulk_price_change");
          // Generalized SKU regex [A-Z]{2,}-\d{3,} extracts AB-0001 etc. (2e66968, 9050c8c)
          expect(signal.affectedTargets).toEqual(["AB-0001", "AB-0002", "AB-0003"]);

          if (omitOne) {
            expect(signal.patternDescription).not.toContain("% discount");
          } else {
            expect(signal.patternDescription).toContain(`(${pct}% discount)`);
          }
        },
      ),
      { numRuns: 80 },
    );
  });

  it("category-path confirmationTable prefers Promo Price diff over arbitrary diff[0] (0f4e709) and supports generalized SKU prefixes (9050c8c)", async () => {
    await fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Z]{2,4}$/),
        fc.integer({ min: 50, max: 200 }),
        (prefix, price) => {
          const ops: ParsedOperation[] = [101, 102, 103].map((num) => ({
            agent: "writer",
            action: "set_promo_status", // no bulk equivalent -> falls through to category path
            target: `${prefix}-${num} Item ${num}`,
            diff: [
              { field: "Promo Active", before: "FALSE", after: "TRUE" },
              { field: "Promo Price", before: price, after: price - 10 },
            ],
            operationType: "write",
          }));

          const signal = detectRepetition(ops);
          expect(signal.isRepetitive).toBe(true);
          expect(signal.affectedTargets).toEqual([
            `${prefix}-101`,
            `${prefix}-102`,
            `${prefix}-103`,
          ]);
          for (const row of signal.confirmationTable) {
            expect(row.field).toBe("Promo Price");
            expect(row.currentPrice).toBe(String(price));
            expect(row.proposedPrice).toBe(String(price - 10));
          }
        },
      ),
      { numRuns: 80 },
    );
  });
});
