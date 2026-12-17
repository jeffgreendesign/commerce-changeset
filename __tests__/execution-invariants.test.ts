import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/orchestrator/execute/route";
import { runWriterAgent } from "@/lib/agents/writer";
import { requestApproval } from "@/lib/changeset/approval";
import { executeChangeSet } from "@/lib/changeset/executor";
import { DEMO_SCENARIOS } from "@/lib/demo/scenarios";
import { RiskTier } from "@/lib/policy/types";

const { bindings, session, header, cookie, judge } = vi.hoisted(() => ({
  bindings: vi.fn(),
  session: vi.fn(),
  header: vi.fn(),
  cookie: vi.fn(),
  judge: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => ({ get: header }),
  cookies: async () => ({ has: cookie }),
}));
vi.mock("@/lib/judges/config.server", () => ({ isJudgeSession: judge }));
vi.mock("@/lib/auth0", () => ({ auth0: { getSession: session } }));
vi.mock("@/lib/agents/writer", () => ({ runWriterAgent: vi.fn() }));
vi.mock("@/lib/agents/reader", () => ({
  runReaderAgent: async () => ({ toolResults: [] }),
}));
vi.mock("@/lib/agents/notifier", () => ({
  runNotifierAgent: vi.fn(),
  sendExecutionReceipt: vi.fn(),
}));
vi.mock("@auth0/ai-vercel", () => ({
  setAIContext: vi.fn(),
  Auth0AI: class {
    withAsyncAuthorization(options: {
      userID: () => Promise<string>;
      bindingMessage: () => Promise<string>;
    }) {
      return () => ({
        // Resolve both callbacks after concurrent approvals have started.
        async execute() {
          await Promise.resolve();
          return bindings(await options.userID(), await options.bindingMessage());
        },
      });
    }
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

const draft = DEMO_SCENARIOS[0].changeSet;
function post(changeSet: unknown) {
  return POST(new Request("http://localhost:3204/api/orchestrator/execute", {
    method: "POST",
    body: JSON.stringify({ changeSet }),
  }));
}

describe("approval and execution", () => {
  it("keeps concurrent users bound to their own products", async () => {
    bindings.mockReturnValue({ approved: true });
    const other = DEMO_SCENARIOS.find((s) => s.id === "scenario-5")!.changeSet;
    await Promise.all([requestApproval(draft, "first"), requestApproval(other, "second")]);
    expect(bindings).toHaveBeenCalledWith("first", expect.stringContaining("STR-001"));
    expect(bindings).toHaveBeenCalledWith("second", expect.stringContaining("STR-002"));
  });

  it("requires fresh approval even if the summary says otherwise", async () => {
    bindings.mockReturnValue({ approved: false });
    const cs = { ...draft, riskSummary: { ...draft.riskSummary, requiresCIBA: false } };
    const result = await executeChangeSet(cs, "", "user");
    expect(bindings).toHaveBeenCalledOnce();
    expect(result.error?.code).toBe("no_credentials");
    expect(result.changeSet.execution).toBeUndefined();
    expect(runWriterAgent).not.toHaveBeenCalled();
  });

  it.each([["access_denied", "denied"], ["expired", "expired"]])(
    "stops on %s without writing",
    async (code, status) => {
      bindings.mockReturnValue({ name: "AUTH0_AI_INTERRUPT", code });
      const result = await executeChangeSet(draft, "", "user");
      expect(result.changeSet.status).toBe(status);
      expect(result.changeSet.execution).toBeUndefined();
      expect(runWriterAgent).not.toHaveBeenCalled();
    },
  );

  it("executes approved writers once and records mixed results as partial failure", async () => {
    bindings.mockReturnValue({ approved: true });
    const results = draft.operations.map((op, i) => ({
      operationId: op.id, duration: 1, status: i ? "failure" as const : "success" as const,
    }));
    vi.mocked(runWriterAgent).mockResolvedValue({ results, totalDuration: 2 });
    const { changeSet } = await executeChangeSet(draft, "", "user");
    expect(bindings).toHaveBeenCalledBefore(vi.mocked(runWriterAgent));
    expect(runWriterAgent).toHaveBeenCalledExactlyOnceWith(draft.operations, "");
    expect(changeSet.status).toBe("partial_failure");
    expect(changeSet.approval?.approvedBy).toBe("user");
    expect(changeSet.execution?.results).toEqual(results);
    expect(draft.status).toBe("draft");
  });

  it("never dispatches read-only operations to the writer", async () => {
    const read = DEMO_SCENARIOS.find((s) => s.id === "scenario-3")!.changeSet;
    await executeChangeSet(read, "", "user");
    expect(bindings).not.toHaveBeenCalled();
    expect(runWriterAgent).not.toHaveBeenCalled();
  });
});

describe("execute request boundary", () => {
  it("accepts sparse live counts and checks for a refresh token", async () => {
    session.mockResolvedValue({ tokenSet: {} });
    const riskSummary = { ...draft.riskSummary, operationsByTier: { [RiskTier.WRITE]: 2 } };
    expect((await post({ ...draft, riskSummary })).status).toBe(403);
    expect(bindings).not.toHaveBeenCalled();
  });

  it("returns a bad request for malformed JSON", async () => {
    session.mockResolvedValue({ tokenSet: {} });
    const request = new Request("http://localhost:3204", { method: "POST", body: "{" });
    expect((await POST(request)).status).toBe(400);
  });

  it.each([
    [undefined, true, true],
    ["0", true, false],
    ["1", false, false],
  ])("requires a live session with header %s, demo cookie %s, judge %s", async (h, c, j) => {
    header.mockReturnValue(h);
    cookie.mockReturnValue(c);
    judge.mockResolvedValue(j);
    expect((await post(draft)).status).toBe(401);
    expect(session).toHaveBeenCalledOnce();
  });

  it.each(DEMO_SCENARIOS)("keeps $id on the simulated path", async (scenario) => {
    vi.useFakeTimers();
    header.mockReturnValue("1");
    cookie.mockReturnValue(true);
    const pending = post(scenario.changeSet);
    await vi.runAllTimersAsync();
    const response = await pending;
    expect(response.status).toBe(200);
    const { changeSet } = await response.json();
    expect(changeSet.status).toBe(scenario.demoOutcome ?? "completed");
    expect(session).not.toHaveBeenCalled();
    expect(bindings).not.toHaveBeenCalled();
    expect(runWriterAgent).not.toHaveBeenCalled();
  });

  it("uses the judge's draft IDs when matching a scenario from another instance", async () => {
    vi.useFakeTimers();
    header.mockReturnValue("1");
    cookie.mockReturnValue(false);
    judge.mockResolvedValue(true);
    const operations = draft.operations.map((op) => ({ ...op, id: crypto.randomUUID() }));
    const pending = post({ ...draft, id: "another-instance", operations });
    await vi.runAllTimersAsync();
    const response = await pending;
    expect(response.status).toBe(200);
    const { changeSet: { execution } } = await response.json();
    expect(execution.receipt.changeSetId).toBe("another-instance");
    const ids = operations.map(({ id }) => ({ operationId: id }));
    expect(execution.results).toMatchObject(ids);
    expect(execution.receipt.verification.results).toMatchObject(ids);
    expect(DEMO_SCENARIOS[0].executionResult?.receipt.changeSetId).toBe(draft.id);
    expect(session).not.toHaveBeenCalled();
    expect(runWriterAgent).not.toHaveBeenCalled();
  });

  const [first, second] = draft.operations;
  it.each([
    ["unknown action", { action: "other" }],
    ["truncated SKU", { target: "STR-0010" }],
    ["wrong column", { diff: first.diff }],
    ["extra field", { diff: [...second.diff, ...first.diff] }],
    ["mismatched new SKU", {
      action: "create_product", diff: [{ field: "SKU", before: "", after: "STR-002" }],
    }],
  ])("rejects a live write with %s", async (_, patch) => {
    session.mockResolvedValue({ tokenSet: {} });
    const operations = [first, { ...second, ...patch }];
    expect((await post({ ...draft, operations })).status).toBe(400);
  });

  it("checks every bulk SKU before requesting approval", async () => {
    session.mockResolvedValue({ tokenSet: { refreshToken: "mock" }, user: { sub: "user" } });
    bindings.mockReturnValue({ name: "AUTH0_AI_INTERRUPT", code: "access_denied" });
    const bulk = structuredClone(DEMO_SCENARIOS[1].changeSet);
    const op = bulk.operations.find((op) => op.action === "bulk_price_change")!;
    for (const diff of op.diff) diff.field = `Promo Price (${diff.field.split(" ")[0]})`;
    const response = await post(bulk);
    expect(response.status).toBe(200);
    expect((await response.json()).changeSet.status).toBe("denied");
    op.diff[1].field = op.diff[0].field;
    expect((await post(bulk)).status).toBe(400);
    expect(bindings).toHaveBeenCalledOnce();
    expect(runWriterAgent).not.toHaveBeenCalled();
  });

  it.each([
    ["replayed execution", { execution: {} }],
    ["preapproval", { approval: {} }],
    ["non-draft status", { status: "completed" }],
    ["no operations", { operations: [] }],
    ["duplicate IDs", { operations: [first, { ...second, id: first.id }] }],
    ["missing tier", { operations: [first, { ...second, tier: undefined }] }],
    ["inconsistent tier", { operations: [first, { ...second, tier: RiskTier.BULK }] }],
    ["incorrect count", { riskSummary: { ...draft.riskSummary, approvalRequiredOps: 1 } }],
    ["incorrect CIBA flag", { riskSummary: { ...draft.riskSummary, requiresCIBA: false } }],
  ])("rejects %s before approval", async (_, patch) => {
    session.mockResolvedValue({ tokenSet: {} });
    expect((await post({ ...draft, ...patch })).status).toBe(400);
    expect(bindings).not.toHaveBeenCalled();
    expect(runWriterAgent).not.toHaveBeenCalled();
  });
});
