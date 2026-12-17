/**
 * Execute API route — runs a draft change set through CIBA approval
 * and Writer Agent execution.
 *
 * POST /api/orchestrator/execute
 * Body: { changeSet: ChangeSet }
 * Returns: { changeSet: ChangeSet } (with execution field populated)
 *
 * Note: CIBA block mode can wait up to 120s for Guardian approval.
 * This may exceed serverless function timeouts on Vercel (10s hobby,
 * 60s pro). Acceptable for hackathon / local development.
 */

import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { auth0 } from "@/lib/auth0";
import { apiError, BAD_REQUEST, GOOGLE_CONNECTION_REQUIRED, MISSING_REFRESH_TOKEN, UNAUTHORIZED } from "@/lib/api-error";
import { setAIContext } from "@auth0/ai-vercel";
import { TokenVaultInterrupt } from "@auth0/ai/interrupts";
import { executeChangeSet } from "@/lib/changeset/executor";
import { computeRiskSummary } from "@/lib/changeset/builder";
import { RiskTier, type PolicyDecision } from "@/lib/policy/types";
import { isDemoSession } from "@/lib/demo/config.server";
import { DEMO_SCENARIOS } from "@/lib/demo/scenarios";

const nonBlank = z.string().regex(/\S/);
const cell = z.union([z.string(), z.number(), z.boolean()]);
const tier = z.enum(RiskTier);
const decisionByTier = {
  [RiskTier.READ]: "auto-approve",
  [RiskTier.NOTIFY]: "auto-approve",
  [RiskTier.WRITE]: "ciba-required",
  [RiskTier.BULK]: "ciba-escalated",
} satisfies Record<RiskTier, PolicyDecision["decision"]>;

const OperationSchema = z.object({
  id: nonBlank,
  agent: z.enum(["reader", "writer", "notifier"]),
  action: nonBlank,
  target: nonBlank,
  tier,
  policyExplanation: z.object({
    tier,
    decision: z.enum(["auto-approve", "ciba-required", "ciba-escalated"]),
    reason: z.string(),
    ruleName: nonBlank,
    scopeRequested: nonBlank,
  }),
  diff: z.array(z.object({ field: nonBlank, before: cell, after: cell })),
  rollback: z.object({ action: nonBlank, params: z.record(z.string(), z.unknown()) }),
}).refine((op) => {
  if (op.policyExplanation.tier !== op.tier ||
      op.policyExplanation.decision !== decisionByTier[op.tier]) return false;
  if (op.agent === "reader") return op.tier === RiskTier.READ;
  if (op.agent === "notifier") return op.tier === RiskTier.NOTIFY;
  return op.tier >= RiskTier.WRITE && op.diff.length > 0;
});

// Preserve optional voice and insight metadata on the round trip. A draft
// may never bring its own approval or execution back from the client.
const DraftSchema = z.looseObject({
  id: nonBlank,
  requestedBy: nonBlank,
  originalPrompt: z.string(),
  createdAt: nonBlank,
  status: z.literal("draft"),
  approval: z.never().optional(),
  execution: z.never().optional(),
  rollbackOf: nonBlank.optional(),
  operations: z.array(OperationSchema).min(1),
  riskSummary: z.object({
    maxTier: tier,
    operationsByTier: z.record(z.string(), z.int().nonnegative()),
    requiresCIBA: z.boolean(),
    autonomousOps: z.int().nonnegative(),
    approvalRequiredOps: z.int().nonnegative(),
  }),
}).refine(({ operations, riskSummary }) => {
  if (new Set(operations.map((op) => op.id)).size !== operations.length) return false;
  const summary = computeRiskSummary(operations);
  const counts = riskSummary.operationsByTier;
  // Live drafts omit empty tiers. Demo fixtures include explicit zeroes.
  return summary.maxTier === riskSummary.maxTier &&
    summary.requiresCIBA === riskSummary.requiresCIBA &&
    summary.autonomousOps === riskSummary.autonomousOps &&
    summary.approvalRequiredOps === riskSummary.approvalRequiredOps &&
    Object.keys(counts).every((key) => Object.hasOwn(decisionByTier, key)) &&
    Object.values(RiskTier).every((t) => (counts[t] ?? 0) === (summary.operationsByTier[t] ?? 0));
});

const RequestBody = z.object({ changeSet: DraftSchema });

export async function POST(request: Request) {
  const isDemo = await isDemoSession();
  const session = isDemo ? null : await auth0.getSession();
  if (!isDemo && !session) {
    return apiError(UNAUTHORIZED, "Unauthorized", 401);
  }

  const body: unknown = await request.json().catch(() => null);
  const parsed = RequestBody.safeParse(body);
  if (!parsed.success) {
    return apiError(BAD_REQUEST, "Expected a valid changeset draft", 400);
  }
  const changeSet = parsed.data.changeSet;

  // ── Demo mode ────────────────────────────────────────────────────
  if (!session) {
    const cs = changeSet;

    // Find matching scenario by changeset ID or prompt
    const scenario = DEMO_SCENARIOS.find(
      (s) =>
        s.changeSet.id === cs.id ||
        s.changeSet.originalPrompt === cs.originalPrompt
    );

    // Simulate denial if the scenario is configured for it
    if (scenario?.demoOutcome === "denied") {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return NextResponse.json(
        {
          changeSet: { ...cs, status: "denied" },
          error: {
            code: "access_denied",
            message: "CIBA approval was denied by the user",
          },
        },
        { headers: { "x-demo-session": "1" } },
      );
    }

    // Simulate CIBA approval + execution delay
    await new Promise((resolve) => setTimeout(resolve, 2500));

    const executionResult = scenario?.executionResult ?? {
      executedAt: new Date().toISOString(),
      results: cs.operations.map((op) => ({
        operationId: op.id,
        status: "success" as const,
        duration: 400,
      })),
      receipt: {
        changeSetId: cs.id,
        executedBy: "demo@stride-athletics.com",
        executedAt: new Date().toISOString(),
        oboChain: { user: "auth0|demo-user-001", delegatedTo: ["writer", "reader"] },
        agentDelegations: [],
        verification: { checksRun: 0, checksPassed: 0, results: [] },
        rollbackInstructions: "No rollback data available for this demo execution.",
        auditHash: `sha256:${crypto.randomUUID().replace(/-/g, "")}`,
      },
    };

    return NextResponse.json(
      {
        changeSet: {
          ...cs,
          status: "completed",
          approval: {
            approvedBy: "auth0|demo-user-001",
            approvedAt: new Date().toISOString(),
            cibaTransactionId: `ciba_demo_${crypto.randomUUID().slice(0, 8)}`,
            scopesGranted: ["openid", "commerce:write"],
            authorizationDetails: [],
          },
          execution: executionResult,
        },
      },
      { headers: { "x-demo-session": "1" } },
    );
  }

  // ── Production mode ───────────────────────────────────────────────
  const refreshToken = session.tokenSet.refreshToken;
  if (!refreshToken) {
    return apiError(
      MISSING_REFRESH_TOKEN,
      "Session has no refresh token. Re-login with offline_access scope.",
      403,
    );
  }

  setAIContext({
    threadID: `execute-${changeSet.id}`,
  });

  const routeStart = performance.now();
  console.log(`[execute] POST /api/orchestrator/execute — changeSet: ${changeSet.id.slice(0, 8)}, ${changeSet.operations.length} operations`);

  try {
    const userEmail =
      session.user.email ?? session.user.name ?? session.user.sub;
    const result = await executeChangeSet(
      changeSet,
      refreshToken,
      session.user.sub,
      userEmail
    );
    console.log(`[execute] Completed in ${Math.round(performance.now() - routeStart)}ms — status: ${result.changeSet.status}`);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof TokenVaultInterrupt) {
      console.error("[execute] Token Vault interrupt — Google account not connected");
      return apiError(
        GOOGLE_CONNECTION_REQUIRED,
        "Connect your Google account before using this feature. " +
          "Visit /api/auth/connect-google to link your account.",
        403,
      );
    }
    console.error("[execute] Unhandled error:", err);
    throw err;
  }
}
