/**
 * Demo session: chained edits, latest-first rollback, canned-scenario
 * rollback, reload consistency and reset.
 *
 * The browser half of the flow is simulated with the same pure helpers the
 * workspace provider uses: products are the seed (as loaded from the demo
 * reader) with the demo timeline replayed on top, and the catalog sent with
 * each planning request is derived from those products.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { POST as orchestrate } from "@/app/api/orchestrator/route";
import { POST as execute } from "@/app/api/orchestrator/execute/route";
import { POST as rollback } from "@/app/api/orchestrator/rollback/route";
import { POST as read } from "@/app/api/reader/route";
import {
  applyDiffsToProducts,
  parseProductsFromMarkdown,
  parseProductsFromToolResults,
  replayTimeline,
  successfulWrites,
  type Product,
} from "@/components/workspace/workspace-provider";
import { runOrchestratorAgent } from "@/lib/agents/orchestrator";
import { runReaderAgent } from "@/lib/agents/reader";
import type { ChangeSet } from "@/lib/changeset/types";
import { buildChatSession, deleteDemoSessions, loadAllSessions, saveChatSession } from "@/lib/chat-history";
import { resolveDemoCatalog, toDemoCatalog } from "@/lib/demo/catalog";
import { buildMockReaderText, MOCK_PRODUCTS } from "@/lib/demo/mock-data";
import { isRollbackRequest, ROLLBACK_GUIDANCE } from "@/lib/demo/rollback-intent";
import { DEMO_SCENARIOS } from "@/lib/demo/scenarios";
import {
  createTimelineStore,
  latestRollbackTarget,
  recordExecution,
  rollbackEligibility,
  sessionStats,
  type TimelineStore,
} from "@/lib/timeline-history";

const mode = vi.hoisted(() => ({ demo: true, session: null as unknown }));

vi.mock("@/lib/demo/config.server", () => ({ isDemoSession: async () => mode.demo }));
vi.mock("@/lib/auth0", () => ({ auth0: { getSession: vi.fn(async () => mode.session) } }));
vi.mock("@/lib/agents/orchestrator", () => ({ runOrchestratorAgent: vi.fn() }));
vi.mock("@/lib/agents/writer", () => ({ runWriterAgent: vi.fn() }));
vi.mock("@/lib/agents/reader", () => ({ runReaderAgent: vi.fn() }));
vi.mock("@/lib/agents/notifier", () => ({
  runNotifierAgent: vi.fn(),
  sendExecutionReceipt: vi.fn(),
}));
vi.mock("@auth0/ai-vercel", () => ({ setAIContext: vi.fn(), Auth0AI: class {} }));
// Every prompt here is matched by keyword or the price parser; the Haiku
// fallback must never run (and never hit the network).
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateObject: vi.fn(async () => {
    throw new Error("classifier fallback should not run");
  }),
}));
vi.spyOn(console, "log").mockImplementation(() => {});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  mode.demo = true;
  mode.session = null;
});

type Handler = (r: Request) => Promise<Response>;

async function call<T>(handler: Handler, path: string, body: unknown): Promise<{ status: number; json: T }> {
  vi.useFakeTimers();
  const pending = handler(new Request(`http://localhost:3204${path}`, {
    method: "POST",
    headers: { "x-demo-session": "1" },
    body: JSON.stringify(body),
  }));
  await vi.runAllTimersAsync();
  const response = await pending;
  vi.useRealTimers();
  return { status: response.status, json: (await response.json()) as T };
}

interface PlanJson {
  changeSet: ChangeSet | null;
  reasoning: string;
  readerText?: string;
}

interface ReaderJson {
  text: string;
  toolResults: { toolName: string; result: unknown }[];
}

/** The seed as the workspace loads it in the demo. */
async function loadSeed(): Promise<Product[]> {
  const { json } = await call<ReaderJson>(read, "/api/reader", { message: "Show me all products" });
  return parseProductsFromToolResults(json.toolResults);
}

/** A visitor's browser: demo timeline plus the catalog derived from it. */
class DemoBrowser {
  constructor(readonly seed: Product[], readonly store: TimelineStore = createTimelineStore("test-demo")) {}

  get entries() {
    return this.store.getSnapshot();
  }

  get products() {
    return replayTimeline(this.seed, this.entries);
  }

  product(sku: string): Product {
    return this.products.find((p) => p.sku === sku)!;
  }

  async plan(message: string): Promise<PlanJson> {
    const { status, json } = await call<PlanJson>(orchestrate, "/api/orchestrator", {
      message,
      catalog: toDemoCatalog(this.products),
    });
    expect(status).toBe(200);
    return json;
  }

  async draft(message: string): Promise<ChangeSet> {
    const { changeSet } = await this.plan(message);
    expect(changeSet).not.toBeNull();
    return changeSet!;
  }

  /** Execute a draft and record it the way the workspace provider does. */
  async execute(draft: ChangeSet): Promise<ChangeSet> {
    const { status, json } = await call<{ changeSet: ChangeSet }>(execute, "/api/orchestrator/execute", { changeSet: draft });
    expect(status).toBe(200);
    if (successfulWrites(json.changeSet)) recordExecution(this.store, json.changeSet);
    return json.changeSet;
  }

  /** The provider's rollback: check the timeline, build, then execute. */
  async rollBack(cs: ChangeSet): Promise<ChangeSet> {
    const eligibility = rollbackEligibility(this.entries, cs.id);
    if (!eligibility.ok) throw new Error(eligibility.reason);
    const current = this.entries.find((e) => e.changeset.id === cs.id)!.changeset;
    const built = await call<{ changeSet: ChangeSet }>(rollback, "/api/orchestrator/rollback", { changeSet: current });
    expect(built.status).toBe(200);
    expect(built.json.changeSet.rollbackOf).toBe(cs.id);
    return this.execute(built.json.changeSet);
  }

  status(id: string) {
    return this.entries.find((e) => e.changeset.id === id)?.changeset.status;
  }
}

const diffs = (cs: ChangeSet) => cs.operations.map((op) => [op.action, ...op.diff]);

// ── Chained edits ───────────────────────────────────────────────────

describe("chained demo edits", () => {
  it("diffs each draft from the session catalog and unwinds newest first (acceptance flow)", async () => {
    const seed = await loadSeed();
    const browser = new DemoBrowser(seed);

    // Edit 1: base price 129.99 → 139.99.
    const edit1 = await browser.draft("change price of STR-001 to $139.99");
    expect(diffs(edit1)).toEqual([["update_base_price", { field: "Base Price", before: 129.99, after: 139.99 }]]);
    await browser.execute(edit1);
    expect(browser.product("STR-001").price).toBe(139.99);

    // A second base price change now starts from 139.99.
    const another = await browser.draft("change price of STR-001 to $149.99");
    expect(diffs(another)).toEqual([["update_base_price", { field: "Base Price", before: 139.99, after: 149.99 }]]);

    // Edit 2: the canned 20% discount is computed from the new base price.
    const edit2 = await browser.plan("Apply 20% discount to Classic Runner");
    expect(diffs(edit2.changeSet!)).toEqual([["update_price", { field: "Promo Price", before: 109.99, after: 111.99 }]]);
    expect(edit2.reasoning).toContain("$111.99");
    expect(edit2.reasoning).toContain("$139.99");
    await browser.execute(edit2.changeSet!);
    expect(browser.product("STR-001")).toMatchObject({ price: 139.99, promoPrice: 111.99, promoStatus: "active" });

    // Rollback of Edit 2 restores 139.99 with the previous promo price.
    await browser.rollBack(edit2.changeSet!);
    expect(browser.status(edit2.changeSet!.id)).toBe("rolled_back");
    expect(browser.product("STR-001")).toMatchObject({ price: 139.99, promoPrice: 109.99 });

    // Then rollback of Edit 1 restores the seed.
    await browser.rollBack(edit1);
    expect(browser.product("STR-001").price).toBe(129.99);
    expect(browser.products).toEqual(seed);
  });

  it("answers instead of drafting when the session already matches the request", async () => {
    const browser = new DemoBrowser(await loadSeed());
    await browser.execute(await browser.draft("Apply 20% discount to Classic Runner"));
    const again = await browser.plan("Apply 20% discount to Classic Runner");
    expect(again.changeSet).toBeNull();
    expect(again.reasoning).toContain("already");

    await browser.execute(await browser.draft("Restock Trail Blazer and mark it as in stock"));
    const restock = await browser.plan("Restock Trail Blazer and mark it as in stock");
    expect(restock.changeSet).toBeNull();
    expect(restock.reasoning).toContain("already in_stock");
  });

  it("reports read-only answers from the session catalog", async () => {
    const browser = new DemoBrowser(await loadSeed());
    await browser.execute(await browser.draft("change price of STR-001 to $139.99"));
    const answer = await browser.plan("What's the current price of STR-001?");
    expect(answer.readerText).toContain("Base Price $139.99");
  });
});

// ── Latest-first rollback ───────────────────────────────────────────

describe("demo rollback rules", () => {
  it("only allows the most recent applied changeset, never a reversal or a second rollback", async () => {
    const browser = new DemoBrowser(await loadSeed());
    const first = await browser.execute(await browser.draft("change price of STR-001 to $139.99"));
    const second = await browser.execute(await browser.draft("Restock Trail Blazer and mark it as in stock"));
    // A read-only execution has no writes and does not change the order.
    const read = await browser.execute(await browser.draft("What's the current price of STR-001?"));
    expect(read.operations.every((op) => op.agent === "reader")).toBe(true);

    expect(latestRollbackTarget(browser.entries)?.id).toBe(second.id);
    expect(rollbackEligibility(browser.entries, first.id)).toEqual({ ok: false, reason: "newer_changes" });
    expect(rollbackEligibility(browser.entries, read.id)).toEqual({ ok: false, reason: "no_writes" });
    expect(rollbackEligibility(browser.entries, second.id)).toEqual({ ok: true });
    await expect(browser.rollBack(first)).rejects.toThrow("newer_changes");

    const reversal = await browser.rollBack(second);
    expect(rollbackEligibility(browser.entries, second.id)).toEqual({ ok: false, reason: "already_rolled_back" });
    expect(rollbackEligibility(browser.entries, reversal.id)).toEqual({ ok: false, reason: "is_rollback" });
    expect(latestRollbackTarget(browser.entries)?.id).toBe(first.id);
    expect(rollbackEligibility(browser.entries, "unknown")).toEqual({ ok: false, reason: "not_found" });

    // The server refuses too, whatever the client sends.
    const twice = await call(rollback, "/api/orchestrator/rollback", {
      changeSet: browser.entries.find((e) => e.changeset.id === second.id)!.changeset,
    });
    expect(twice.status).toBe(400);
    const ofReversal = await call<{ error: { message: string } }>(rollback, "/api/orchestrator/rollback", { changeSet: reversal });
    expect(ofReversal.status).toBe(400);
    expect(ofReversal.json.error.message).toContain("rollback");
    const ofDraft = await call(rollback, "/api/orchestrator/rollback", { changeSet: await browser.draft("change price of STR-001 to $99.99") });
    expect(ofDraft.status).toBe(400);

    await browser.rollBack(first);
    expect(latestRollbackTarget(browser.entries)).toBeNull();
    expect(browser.products).toEqual(browser.seed);
  });

  it("routes 'Roll back the last changeset' to guidance, never the canned reversal", async () => {
    const browser = new DemoBrowser(await loadSeed());
    for (const message of ["Roll back the last changeset", "undo that"]) {
      const json = await browser.plan(message);
      expect(json.changeSet).toBeNull();
      expect(json.reasoning).toBe(ROLLBACK_GUIDANCE);
    }
    expect(isRollbackRequest("Roll back the last changeset")).toBe(true);
    expect(isRollbackRequest("Undo my last change")).toBe(true);
    expect(isRollbackRequest("revert STR-001 to $129.99")).toBe(false);
    expect(isRollbackRequest("Apply 20% discount to Classic Runner")).toBe(false);
  });
});

// ── Canned scenarios ────────────────────────────────────────────────

describe("canned scenarios in a demo session", () => {
  it("plans a bulk scenario from current values and reverses exactly what it changed", async () => {
    const browser = new DemoBrowser(await loadSeed());
    await browser.execute(await browser.draft("change price of STR-001 to $139.99"));

    const bulk = await browser.draft("Reduce all running shoes by 15%");
    const template = DEMO_SCENARIOS.find((s) => s.id === "scenario-2")!.changeSet;
    expect(bulk.id).not.toBe(template.id);
    // Only Trail Blazer's promo was inactive in the seed, and Marathon Pro's
    // $169.99 promo already equals 15% off $199.99, so it is not rewritten.
    expect(diffs(bulk)).toEqual([
      ["set_promo_status", { field: "Promo Active", before: "FALSE", after: "TRUE" }],
      ["bulk_price_change",
        { field: "Promo Price (STR-001)", before: 109.99, after: 118.99 },
        { field: "Promo Price (STR-002)", before: "", after: 127.49 },
        { field: "Promo Price (STR-003)", before: 159.99, after: 152.99 }],
    ]);

    const executed = await browser.execute(bulk);
    expect(executed.status).toBe("completed");
    expect(browser.product("STR-002")).toMatchObject({ promoStatus: "active", promoPrice: 127.49 });

    const reversal = await browser.rollBack(bulk);
    expect(reversal.status).toBe("completed");
    expect(browser.product("STR-002")).toMatchObject({ promoStatus: "inactive", promoPrice: null });
    expect(browser.product("STR-001")).toMatchObject({ price: 139.99, promoPrice: 109.99 });
  });

  it("keeps the denial scenario denied and records nothing", async () => {
    const browser = new DemoBrowser(await loadSeed());
    const draft = await browser.draft("Lower all Summer Collection prices by 40%");
    const executed = await browser.execute(draft);
    expect(executed.status).toBe("denied");
    expect(browser.entries).toHaveLength(0);
  });

  it("never applies a canned fixture to a draft whose operations differ from it", async () => {
    const template = DEMO_SCENARIOS.find((s) => s.id === "scenario-1")!.changeSet;

    // Same prompt, different diff: results describe the submitted draft.
    const edited = structuredClone(template);
    edited.id = crypto.randomUUID();
    edited.operations[1].diff[0].after = 104.99;
    const { status, json } = await call<{ changeSet: ChangeSet }>(execute, "/api/orchestrator/execute", { changeSet: edited });
    expect(status).toBe(200);
    expect(json.changeSet.execution?.receipt.changeSetId).toBe(edited.id);
    expect(json.changeSet.execution?.receipt.verification.results).toContainEqual(
      expect.objectContaining({ operationId: edited.operations[1].id, field: "Promo Price", expected: 104.99 }),
    );

    // Same prompt, fewer operations: no longer rejected as "differs from the demo scenario".
    const fewer = { ...structuredClone(template), id: crypto.randomUUID() };
    fewer.operations = fewer.operations.slice(1);
    fewer.riskSummary = { ...fewer.riskSummary, operationsByTier: { 2: 1 }, approvalRequiredOps: 1 };
    const partial = await call<{ changeSet: ChangeSet }>(execute, "/api/orchestrator/execute", { changeSet: fewer });
    expect(partial.status).toBe(200);
    expect(successfulWrites(partial.json.changeSet)).toHaveLength(1);
  });
});

// ── Catalog boundary ────────────────────────────────────────────────

describe("demo catalog boundary", () => {
  it("overlays only mutable fields of known products onto the seed", () => {
    const catalog = resolveDemoCatalog([
      { sku: "STR-001", price: 139.99, promoPrice: null, promoActive: false, inventory: "low_stock" },
      { sku: "STR-999", price: 1, promoPrice: null, promoActive: false, inventory: "1" },
    ]);
    expect(catalog).toHaveLength(MOCK_PRODUCTS.length);
    expect(catalog[0]).toMatchObject({
      SKU: "STR-001",
      Name: "Classic Runner",
      "Base Price": 139.99,
      "Promo Price": "",
      "Promo Active": "FALSE",
      Inventory: "low_stock",
    });
    expect(catalog.slice(1)).toEqual(MOCK_PRODUCTS.slice(1));
    expect(resolveDemoCatalog(undefined)).toBe(MOCK_PRODUCTS);
  });

  it("rejects malformed catalogs and ignores injected fields", async () => {
    const bad = [
      [{ sku: "STR-001", price: -5, promoPrice: null, promoActive: false, inventory: "1" }],
      [{ sku: "STR-001", price: 5, promoPrice: null, promoActive: false, inventory: "lots" }],
      [
        { sku: "STR-001", price: 5, promoPrice: null, promoActive: false, inventory: "1" },
        { sku: "STR-001", price: 6, promoPrice: null, promoActive: false, inventory: "1" },
      ],
    ];
    for (const catalog of bad) {
      const { status } = await call(orchestrate, "/api/orchestrator", { message: "change price of STR-001 to $139.99", catalog });
      expect(status).toBe(400);
    }
    const { json } = await call<PlanJson>(orchestrate, "/api/orchestrator", {
      message: "change price of STR-001 to $139.99",
      catalog: [{ sku: "STR-001", Name: "Injected", price: 120, promoPrice: null, promoActive: false, inventory: "1" }],
    });
    expect(json.changeSet?.operations[0].target).toBe("STR-001 Classic Runner");
    expect(json.changeSet?.operations[0].diff[0]).toMatchObject({ before: 120, after: 139.99 });
  });

  it("never passes a client catalog to the signed-in agents", async () => {
    mode.demo = false;
    mode.session = { user: { sub: "auth0|owner" }, tokenSet: { refreshToken: "rt" } };
    const catalog = [{ sku: "STR-001", price: 1, promoPrice: null, promoActive: false, inventory: "1" }];

    vi.mocked(runOrchestratorAgent).mockResolvedValueOnce({
      changeSet: { operations: [] },
      reasoning: "ok",
    } as unknown as Awaited<ReturnType<typeof runOrchestratorAgent>>);
    await call(orchestrate, "/api/orchestrator", { message: "change price of STR-001 to $139.99", catalog });
    expect(runOrchestratorAgent).toHaveBeenCalledWith("change price of STR-001 to $139.99", "rt", "auth0|owner");

    vi.mocked(runReaderAgent).mockResolvedValueOnce({ text: "live" } as Awaited<ReturnType<typeof runReaderAgent>>);
    const live = await call<{ text: string }>(read, "/api/reader", { message: "products", catalog });
    expect(runReaderAgent).toHaveBeenCalledWith("products", "rt");
    expect(live.json.text).toBe("live");
  });
});

// ── Reader and client parsing ───────────────────────────────────────

describe("demo reader and product parsing", () => {
  it("returns structured rows so promo state survives parsing", async () => {
    const seed = await loadSeed();
    expect(seed).toHaveLength(MOCK_PRODUCTS.length);
    expect(seed.find((p) => p.sku === "STR-001")).toMatchObject({ price: 129.99, promoPrice: 109.99, promoStatus: "active" });
    expect(seed.find((p) => p.sku === "STR-002")).toMatchObject({ promoPrice: null, promoStatus: "inactive" });
    // The markdown fallback reads "TRUE" as active as well.
    const fromMarkdown = parseProductsFromMarkdown(buildMockReaderText());
    expect(fromMarkdown.find((p) => p.sku === "STR-001")?.promoStatus).toBe("active");
    expect(fromMarkdown.find((p) => p.sku === "STR-002")?.promoStatus).toBe("inactive");
  });

  it("answers voice reader queries from the session catalog", async () => {
    const { json } = await call<ReaderJson>(read, "/api/reader", {
      message: "price of STR-001",
      catalog: [{ sku: "STR-001", price: 139.99, promoPrice: 111.99, promoActive: true, inventory: "450" }],
    });
    expect(json.text).toContain("| STR-001 | Classic Runner | Running | $139.99 | $111.99 |");
  });

  it("clears a promo price when a diff sets it blank", () => {
    const [p] = applyDiffsToProducts(
      [{ id: "STR-002", sku: "STR-002", name: "Trail Blazer", price: 149.99, promoPrice: 127.49, inventory: "in_stock", promoStatus: "active", category: "running" }],
      [{ ...DEMO_SCENARIOS[0].changeSet.operations[1], target: "STR-002 Trail Blazer", diff: [{ field: "Promo Price", before: 127.49, after: "" }] }],
    );
    expect(p.promoPrice).toBeNull();
    expect(p.price).toBe(149.99);
  });
});

// ── Reload and reset ────────────────────────────────────────────────

describe("demo reload and reset", () => {
  function stubBrowserStorage() {
    const store = new Map<string, string>();
    vi.stubGlobal("window", { addEventListener: () => {} });
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    return store;
  }

  it("rebuilds the same catalog from the persisted timeline after a reload", async () => {
    const seed = await loadSeed();
    stubBrowserStorage();
    const before = new DemoBrowser(seed, createTimelineStore("demo-reload"));
    const edit = await before.execute(await before.draft("change price of STR-001 to $139.99"));
    await before.execute(await before.draft("Apply 20% discount to Classic Runner"));
    const promo = before.entries[1].changeset;
    await before.rollBack(promo);

    // A new page load: fresh store instance, same storage, seed from the reader.
    const after = new DemoBrowser(seed, createTimelineStore("demo-reload"));
    expect(after.entries.map((e) => e.changeset.status)).toEqual(["completed", "rolled_back", "completed"]);
    expect(after.products).toEqual(before.products);
    expect(after.product("STR-001")).toMatchObject({ price: 139.99, promoPrice: 109.99 });
    expect(latestRollbackTarget(after.entries)?.id).toBe(edit.id);
  });

  it("status bar counts the whole demo timeline after a reload, and nothing after reset", async () => {
    const seed = await loadSeed();
    stubBrowserStorage();
    const before = new DemoBrowser(seed, createTimelineStore("demo-stats"));
    await before.execute(await before.draft("change price of STR-001 to $139.99"));
    await before.execute(await before.draft("Apply 20% discount to Classic Runner"));
    const ops = before.entries.reduce((n, e) => n + e.changeset.operations.length, 0);
    expect(sessionStats(before.entries, null)).toEqual({ changesets: 2, operations: ops, failures: 0 });

    // Reload: the page mounts after both entries completed. The demo counts
    // every entry; the signed-in rule (count from mount) would show zero.
    const mountedAt = new Date(Date.now() + 1000).toISOString();
    const after = new DemoBrowser(seed, createTimelineStore("demo-stats"));
    expect(sessionStats(after.entries, null)).toEqual({ changesets: 2, operations: ops, failures: 0 });
    expect(sessionStats(after.entries, mountedAt)).toEqual({ changesets: 0, operations: 0, failures: 0 });

    after.store.clear();
    expect(sessionStats(after.entries, null)).toEqual({ changesets: 0, operations: 0, failures: 0 });
  });

  it("reset restores the seed and deletes only demo chats", async () => {
    const seed = await loadSeed();
    const storage = stubBrowserStorage();
    const browser = new DemoBrowser(seed, createTimelineStore("demo-reset"));
    await browser.execute(await browser.draft("change price of STR-001 to $139.99"));

    saveChatSession(buildChatSession("live-chat", [{ role: "user", content: "live" }]));
    saveChatSession(buildChatSession("demo-chat", [{ role: "user", content: "demo" }], undefined, undefined, undefined, true));

    browser.store.clear();
    expect(deleteDemoSessions()).toBe(true);
    expect(browser.products).toEqual(seed);
    expect(storage.has("demo-reset")).toBe(false);
    expect(loadAllSessions().map((s) => s.id)).toEqual(["live-chat"]);
  });
});
