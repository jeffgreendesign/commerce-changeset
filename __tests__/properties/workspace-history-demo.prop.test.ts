import { afterEach, describe, expect, it, vi } from "vitest";
import * as fc from "fast-check";

import {
  applyDiffsToProducts,
  successfulWrites,
  inventoryLabel,
  parseProductsFromMarkdown,
  parseProductsFromToolResults,
  type Product,
} from "@/components/workspace/workspace-provider";
import {
  buildChatSession,
  deleteChatSession,
  debouncedSave,
  generateTitle,
  loadAllSessions,
  saveChatSession,
  type ChatSession,
} from "@/lib/chat-history";
import {
  cappedAppend,
  getTimelineServerSnapshot,
  type TimelineEntry,
} from "@/lib/timeline-history";
import {
  DELEGATION_STATUS_CONFIG,
  deriveDelegationStatus,
} from "@/components/changeset/delegation-status";
import { keywordMatch } from "@/lib/demo/classifier";
import { DEMO_SCENARIOS } from "@/lib/demo/scenarios";
import { buildMockReaderText, MOCK_PRODUCTS } from "@/lib/demo/mock-data";
import { RiskTier } from "@/lib/policy/types";
import type { AgentDelegation, ChangeSet, Operation } from "@/lib/changeset/types";

function makeMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Workspace inventoryLabel & product parsing properties (18ad315, 533b196, 16a0057, 566f40b)", () => {
  it("inventoryLabel always returns a string, never turns whitespace into '0 units', never returns '∞ units', and maps all 5 flags", async () => {
    const flagLabels: Record<string, string> = {
      in_stock: "In Stock",
      low_stock: "Low Stock",
      out_of_stock: "Out of Stock",
      discontinued: "Discontinued",
      pre_order: "Pre-Order",
    };

    for (const [flag, label] of Object.entries(flagLabels)) {
      expect(inventoryLabel(flag)).toBe(label);
      expect(inventoryLabel(`  ${flag}  `)).toBe(label);
    }

    // Blank / whitespace must NEVER become "0 units" (533b196)
    await fc.assert(
      fc.property(fc.stringMatching(/^\s{0,10}$/), (blank) => {
        const out = inventoryLabel(blank);
        expect(typeof out).toBe("string");
        expect(out).not.toContain("units");
        expect(out).toBe(blank);
      }),
      { numRuns: 50 },
    );

    // Arbitrary strings (including Object.prototype keys & "Infinity") always return a string without "∞ units"
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ minLength: 0, maxLength: 40 }),
          fc.constantFrom(
            "toString",
            "constructor",
            "valueOf",
            "hasOwnProperty",
            "Infinity",
            "-Infinity",
          ),
        ),
        (raw) => {
          const out = inventoryLabel(raw);
          expect(typeof out).toBe("string");
          expect(out).not.toContain("∞");
          expect(out).not.toContain("Infinity units");
        },
      ),
      { numRuns: 200 },
    );

    // Finite integers format as "<num> units"
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 100_000 }), (count) => {
        expect(inventoryLabel(String(count))).toBe(`${count.toLocaleString()} units`);
      }),
      { numRuns: 100 },
    );
  });

  it("parseProductsFromToolResults defaults empty Inventory to 'in_stock' consistently with parseProductsFromMarkdown (533b196, 16a0057)", async () => {
    await fc.assert(
      fc.property(
        fc.stringMatching(/^STR-\d{3}$/),
        fc.stringMatching(/^[A-Za-z ]{3,20}$/).filter((s) => s.trim().length > 0),
        fc.integer({ min: 10, max: 500 }),
        (sku, rawName, price) => {
          const name = rawName.trim();
          const toolParsed = parseProductsFromToolResults([
            {
              toolName: "get_products",
              result: {
                products: [
                  {
                    SKU: sku,
                    Name: name,
                    Category: "Running",
                    "Base Price": `$${price}.00`,
                    "Promo Price": "",
                    "Promo Active": "FALSE",
                    Inventory: "",
                    "Image URL": "",
                  },
                ],
              },
            },
          ]);

          const md = [
            "| SKU | Name | Category | Base Price | Promo Price | Promo Active | Inventory | Image URL |",
            "|---|---|---|---|---|---|---|---|",
            `| ${sku} | ${name} | Running | $${price}.00 | | FALSE | | |`,
          ].join("\n");
          const mdParsed = parseProductsFromMarkdown(md);

          expect(toolParsed).toHaveLength(1);
          expect(mdParsed).toHaveLength(1);
          expect(toolParsed[0].inventory).toBe("in_stock");
          expect(mdParsed[0].inventory).toBe("in_stock");
          expect(toolParsed[0].price).toBe(price);
          expect(mdParsed[0].price).toBe(price);
          expect(toolParsed[0].promoPrice).toBeNull();
          expect(mdParsed[0].promoPrice).toBeNull();
        },
      ),
      { numRuns: 80 },
    );

    // All 13 MOCK_PRODUCTS parse cleanly from both tool results and markdown
    const mockFromMd = parseProductsFromMarkdown(buildMockReaderText());
    expect(mockFromMd).toHaveLength(MOCK_PRODUCTS.length);
    for (const p of mockFromMd) {
      expect(inventoryLabel(p.inventory)).not.toContain("NaN");
    }
  });
});

describe("Workspace successfulWrites & applyDiffsToProducts properties (49f5582, d97a6c6, a74df16, 85dbd3e, 581470b)", () => {
  const makeOp = (overrides: Partial<Operation>): Operation => ({
    id: "op-1",
    agent: "writer",
    action: "update_price",
    target: "STR-001 Classic Runner",
    tier: RiskTier.WRITE,
    policyExplanation: {
      tier: RiskTier.WRITE,
      decision: "ciba-required",
      reason: "r",
      ruleName: "write-single-record",
      scopeRequested: "write",
    },
    diff: [{ field: "Promo Price", before: "", after: 103.99 }],
    rollback: { action: "update_price", params: {} },
    ...overrides,
  });

  it("successfulWrites requires a terminal execution and one result per writer, returning only confirmed successes", async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.uuid(),
            status: fc.constantFrom("success" as const, "failure" as const, "skipped" as const),
          }),
          { minLength: 1, maxLength: 10 },
        ),
        (items) => {
          const ops = items.map((x) => makeOp({ id: x.id }));
          const scenario = DEMO_SCENARIOS[0];
          const results = items.map((x) => ({
            operationId: x.id,
            status: x.status,
            duration: 1,
          }));
          if (!scenario.executionResult) throw new Error("Missing demo execution fixture");
          const execution = { ...scenario.executionResult, results };
          const cs: ChangeSet = {
            ...scenario.changeSet,
            status: "partial_failure",
            operations: ops,
            execution,
          };

          expect(successfulWrites({ ...cs, execution: undefined })).toBeNull();
          for (const invalid of [undefined, null, results.slice(1), [...results, results[0]]]) {
            // Exercise malformed wire data that the TypeScript type excludes.
            const malformed = { ...execution };
            Reflect.set(malformed, "results", invalid);
            expect(successfulWrites({ ...cs, execution: malformed })).toBeNull();
          }
          for (const status of ["draft", "executing", "denied", "expired"] as const) {
            expect(successfulWrites({ ...cs, status })).toBeNull();
          }

          const successes = results.map((r) => ({ ...r, status: "success" as const }));
          expect(successfulWrites({
            ...cs,
            status: "completed",
            execution: { ...execution, results: successes },
          })).toEqual(ops);
          const filtered = successfulWrites(cs);
          const expectedIds = new Set(
            items.filter((x) => x.status === "success").map((x) => x.id),
          );
          expect(filtered?.map((o) => o.id)).toEqual(
            ops.filter((o) => expectedIds.has(o.id)).map((o) => o.id),
          );
        },
      ),
      { numRuns: 150 },
    );
  });

  it("applyDiffsToProducts matches SKU-prefixed targets, preserves base price & promoStatus on Promo Price diff, and filters bulk_price_change by SKU FIRST", async () => {
    await fc.assert(
      fc.property(
        fc.double({ min: 50, max: 300, noNaN: true, noDefaultInfinity: true }).map((n) => Number(n.toFixed(2))),
        fc.double({ min: 10, max: 49, noNaN: true, noDefaultInfinity: true }).map((n) => Number(n.toFixed(2))),
        fc.double({ min: 10, max: 49, noNaN: true, noDefaultInfinity: true }).map((n) => Number(n.toFixed(2))),
        fc.constantFrom("active" as const, "inactive" as const),
        (basePrice, promo1, promo2, initialStatus) => {
          const products: Product[] = [
            {
              id: "STR-001",
              sku: "STR-001",
              name: "Classic Runner",
              price: basePrice,
              promoPrice: null,
              inventory: "in_stock",
              promoStatus: initialStatus,
              category: "running",
            },
            {
              id: "STR-002",
              sku: "STR-002",
              name: "Trail Blazer",
              price: basePrice + 20,
              promoPrice: null,
              inventory: "in_stock",
              promoStatus: initialStatus,
              category: "running",
            },
          ];

          // 1) Single-SKU promo price update with target = "STR-001 Classic Runner" (d97a6c6, a74df16, 85dbd3e)
          const singleOp = makeOp({
            action: "update_price",
            target: "STR-001 Classic Runner",
            diff: [{ field: "Promo Price", before: "", after: promo1 }],
          });
          const afterSingle = applyDiffsToProducts(products, [singleOp]);
          expect(afterSingle[0].promoPrice).toBe(promo1);
          expect(afterSingle[0].price).toBe(basePrice); // base price preserved (85dbd3e)
          expect(afterSingle[0].promoStatus).toBe(initialStatus); // promoStatus NOT flipped (a74df16)
          expect(afterSingle[1]).toEqual(products[1]); // untouched

          // 2) bulk_price_change whose target happens to startWith "STR-001" MUST still filter by SKU (581470b)
          const bulkOp = makeOp({
            action: "bulk_price_change",
            target: "STR-001 & STR-002 Bundle",
            diff: [
              { field: "Promo Price (STR-001)", before: basePrice, after: promo1 },
              { field: "Promo Price (STR-002)", before: basePrice + 20, after: promo2 },
            ],
          });
          const afterBulk = applyDiffsToProducts(products, [bulkOp]);
          expect(afterBulk[0].promoPrice).toBe(promo1); // NOT overwritten by promo2!
          expect(afterBulk[1].promoPrice).toBe(promo2);
          expect(afterBulk[0].price).toBe(basePrice);
          expect(afterBulk[1].price).toBe(basePrice + 20);
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe("Chat history & timeline persistence properties (09fddd1, 28f4e4d, c917392, 88b9a79, 1a5f4b7)", () => {
  it("buildChatSession preserves existingCreatedAt & draft fields; generateTitle <= 40 chars without newlines", async () => {
    await fc.assert(
      fc.property(
        fc.uuid(),
        fc.string({ minLength: 1, maxLength: 120 }),
        fc.integer({ min: 1_000_000_000_000, max: 1_800_000_000_000 }),
        (id, prompt, origCreatedAt) => {
          const title = generateTitle(prompt);
          expect(title.length).toBeLessThanOrEqual(40);
          expect(title).not.toMatch(/[\n\r]/);

          const session = buildChatSession(
            id,
            [{ role: "user", content: prompt }],
            undefined,
            { reasoning: "plan", phase: "draft" },
            origCreatedAt,
          );
          expect(session.createdAt).toBe(origCreatedAt);
          expect(session.draftReasoning).toBe("plan");
          expect(session.phase).toBe("draft");
        },
      ),
      { numRuns: 150 },
    );
  });

  it("deleteChatSession cancels pending debouncedSave (28f4e4d) and saveChatSession caps at 50 sessions sorted newest-first", async () => {
    vi.useFakeTimers();
    const storage = makeMemoryStorage();
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", storage);

    // Two concurrent chats have independent debounce timers (c917392),
    // and deleting chatA cancels only chatA's timer (28f4e4d)
    const chatA: ChatSession = buildChatSession("chat-a", [{ role: "user", content: "A" }], "A", undefined, 100);
    const chatB: ChatSession = buildChatSession("chat-b", [{ role: "user", content: "B" }], "B", undefined, 200);
    debouncedSave(chatA, 500);
    debouncedSave(chatB, 500);
    expect(deleteChatSession("chat-a")).toBe(true);

    vi.advanceTimersByTime(600);
    const remaining = loadAllSessions();
    expect(remaining.map((s) => s.id)).toEqual(["chat-b"]);

    // Saving > 50 sessions caps at 50, newest updatedAt first
    storage.clear();
    for (let i = 0; i < 65; i++) {
      const s = buildChatSession(`s-${i}`, [{ role: "user", content: `msg ${i}` }], `T${i}`, undefined, i);
      s.updatedAt = i * 1000;
      expect(saveChatSession(s)).toBe(true);
    }
    const all = loadAllSessions();
    expect(all).toHaveLength(50);
    for (let i = 1; i < all.length; i++) {
      expect(all[i - 1].updatedAt).toBeGreaterThanOrEqual(all[i].updatedAt);
    }
  });

  it("cappedAppend never exceeds 100 timeline entries and retains the newest entries (88b9a79, 1a5f4b7)", async () => {
    expect(getTimelineServerSnapshot()).toEqual([]);

    const makeEntry = (idx: number): TimelineEntry => ({
      changeset: {
        id: `cs-${idx}`,
        requestedBy: "u",
        originalPrompt: `p-${idx}`,
        createdAt: "2026-04-05T00:00:00Z",
        status: "completed",
        operations: [],
        riskSummary: {
          maxTier: RiskTier.READ,
          operationsByTier: {},
          requiresCIBA: false,
          autonomousOps: 0,
          approvalRequiredOps: 0,
        },
      } satisfies ChangeSet,
      completedAt: "2026-04-05T00:00:00Z",
    });

    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 160 }), (total) => {
        let list: TimelineEntry[] = [];
        for (let i = 0; i < total; i++) {
          list = cappedAppend(list, makeEntry(i));
          expect(list.length).toBeLessThanOrEqual(100);
        }
        expect(list.length).toBe(Math.min(total, 100));
        expect(list[list.length - 1].changeset.id).toBe(`cs-${total - 1}`);
        if (total > 100) {
          expect(list[0].changeset.id).toBe(`cs-${total - 100}`);
        }
      }),
      { numRuns: 40 },
    );
  });
});

describe("Delegation status & Demo classifier/scenario invariants (5f75031, 25ef6cb, 6cb11e8, 2d81735)", () => {
  it("deriveDelegationStatus returns a valid DelegationStatus matching DELEGATION_STATUS_CONFIG", async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.stringMatching(/^[a-z_]{2,12}$/),
            fc.constantFrom("failed_write", "ERROR: timeout", "update_price"),
          ),
          { minLength: 0, maxLength: 5 },
        ),
        fc.double({ min: 0, max: 5000, noNaN: true, noDefaultInfinity: true }),
        (ops, duration) => {
          const delegation: AgentDelegation = {
            agent: "writer",
            actingOnBehalfOf: "user",
            toolsGranted: ["update_price"],
            contextReceived: "ops",
            tokenExchangeId: "tx-1",
            operationsPerformed: ops,
            duration,
          };

          const status = deriveDelegationStatus(delegation);
          expect(DELEGATION_STATUS_CONFIG[status]).toBeDefined();

          const hasFail = ops.some(
            (o) =>
              o.toLowerCase().includes("fail") ||
              o.toLowerCase().includes("error"),
          );
          if (hasFail) expect(status).toBe("failed");
          else if (duration > 0 && ops.length > 0) expect(status).toBe("completed");
          else expect(status).toBe("pending");
        },
      ),
      { numRuns: 150 },
    );
  });

  it("keywordMatch matches every scenario keyword case-insensitively and denial scenario omits fabricated executionResult (6cb11e8)", () => {
    expect(DEMO_SCENARIOS).toHaveLength(8);
    for (const scenario of DEMO_SCENARIOS) {
      if (scenario.demoOutcome === "denied") {
        expect(scenario.executionResult).toBeUndefined();
      }
      for (const kw of scenario.keywords) {
        const matched = keywordMatch(`Please ${kw.toUpperCase()} now`);
        expect(matched).not.toBeNull();
      }
    }
  });
});
