import { describe, expect, it } from "vitest";

import { DEMO_SCENARIOS } from "@/lib/demo/scenarios";
import { formatPrice, parsePrice, resolvePriceChange } from "@/lib/price";

describe("parsePrice", () => {
  it.each([
    [129.99, 129.99],
    ["129.99", 129.99],
    ["$109.99", 109.99],
    [" $1,299.00 ", 1299],
    ["0", 0],
  ])("parses %j", (input, expected) => {
    expect(parsePrice(input)).toBe(expected);
  });

  it.each([[""], ["   "], ["—"], ["N/A"], ["TRUE"], [true], [null], [undefined], [NaN], ["1.2.3"]])(
    "returns null for non-price %j",
    (input) => {
      expect(parsePrice(input)).toBeNull();
    }
  );
});

describe("resolvePriceChange", () => {
  it("falls back to the current price when the before side is blank", () => {
    // First-time promo price: there was no promo price before.
    const result = resolvePriceChange("", 103.99, 129.99);
    expect(result.before).toBe(129.99);
    expect(result.after).toBe(103.99);
    expect(result.change?.direction).toBe("down");
    expect(Math.round(result.change?.pct ?? 0)).toBe(20);
  });

  it("falls back to the current price when the after side is blank", () => {
    // Rollback clearing a promo price back to blank.
    const result = resolvePriceChange(103.99, "", 129.99);
    expect(result.before).toBe(103.99);
    expect(result.after).toBe(129.99);
    expect(result.change?.direction).toBe("up");
  });

  it("reports no change for equal prices or a zero base", () => {
    expect(resolvePriceChange("$50.00", 50, 50).change).toBeNull();
    expect(resolvePriceChange(0, 10, 0).change).toBeNull();
  });
});

describe("STR-001 Classic Runner demo discount (regression: $NaN)", () => {
  const scenario = DEMO_SCENARIOS.find((s) => s.id === "scenario-1");

  it("renders finite prices for every STR-001 price diff", () => {
    expect(scenario).toBeDefined();
    const ops = scenario!.changeSet.operations.filter((op) =>
      op.target.startsWith("STR-001")
    );
    expect(ops.length).toBeGreaterThan(0);

    // The workspace keys operations by SKU and the last one wins, which is
    // the Promo Price update whose `before` is "" (no promo yet). Check them
    // all so a reordering cannot hide the regression.
    const priceDiffs = ops.flatMap((op) =>
      op.diff.filter((d) => /price/i.test(d.field))
    );
    expect(priceDiffs.some((d) => d.before === "")).toBe(true);

    for (const d of priceDiffs) {
      const { before, after } = resolvePriceChange(d.before, d.after, 129.99);
      const rendered = [formatPrice(before), formatPrice(after)].join(" ");
      expect(rendered).not.toContain("NaN");
      expect(Number.isFinite(before) && Number.isFinite(after)).toBe(true);
    }
  });
});
