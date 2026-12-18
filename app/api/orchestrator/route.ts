/**
 * Orchestrator Agent API route — natural-language change set assembly.
 *
 * POST /api/orchestrator
 * Body: { message: string, catalog?: DemoCatalogItem[] (demo only) }
 * Returns: { changeSet: ChangeSet, reasoning: string }
 */

import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { auth0 } from "@/lib/auth0";
import { apiError, BAD_REQUEST, googleConnectionRequiredError, missingRefreshTokenError, UNAUTHORIZED } from "@/lib/api-error";
import { setAIContext } from "@auth0/ai-vercel";
import { TokenVaultInterrupt } from "@auth0/ai/interrupts";
import { runOrchestratorAgent } from "@/lib/agents/orchestrator";
import { isDemoSession } from "@/lib/demo/config.server";
import { matchScenario } from "@/lib/demo/classifier";
import { DEMO_SUGGESTIONS } from "@/lib/demo/scenarios";
import { buildMockReaderText } from "@/lib/demo/mock-data";
import { buildDemoPriceChange, splitDemoMessage } from "@/lib/demo/price-intent";
import { DemoCatalogSchema, resolveDemoCatalog } from "@/lib/demo/catalog";
import { isRollbackRequest, ROLLBACK_GUIDANCE } from "@/lib/demo/rollback-intent";
import { planDemoScenario } from "@/lib/demo/session-scenarios";

const RequestBody = z.object({
  message: z.string().min(1).max(2000),
});

// Demo clients also send their current in-session catalog so drafts diff
// from it. Production parses RequestBody and never reads this field.
const DemoRequestBody = RequestBody.extend({
  catalog: DemoCatalogSchema.optional(),
});

export async function POST(request: Request) {
  // ── Demo mode: price parser, then classifier → pre-built changeset ─
  if (await isDemoSession()) {
    const body: unknown = await request.json().catch(() => null);
    const parsed = DemoRequestBody.safeParse(body);
    if (!parsed.success) {
      return apiError(BAD_REQUEST, "Invalid request", 400);
    }
    const catalog = resolveDemoCatalog(parsed.data.catalog);

    // The workspace appends "Selected products: ..." to the message. Match
    // only what the user typed, or a selected product's name would pick the
    // canned scenario that mentions it.
    const { userText } = splitDemoMessage(parsed.data.message);
    const delay = new Promise<void>((resolve) => setTimeout(resolve, 1500));

    // Explicit "set the price to $X" requests get a real changeset instead
    // of the closest canned scenario (a 20% promo discount).
    const priceChange = await buildDemoPriceChange(parsed.data.message, catalog);
    if (priceChange) {
      await delay;
      if (priceChange.kind === "clarify") {
        return NextResponse.json({ changeSet: null, reasoning: priceChange.reasoning });
      }
      return NextResponse.json({
        changeSet: priceChange.changeSet,
        reasoning: priceChange.reasoning,
        readerText: priceChange.readerText,
      });
    }

    // The client handles "roll back the last change" itself, since only it
    // knows what was applied last. Anything that still gets here is told how.
    if (isRollbackRequest(userText)) {
      await delay;
      return NextResponse.json({ changeSet: null, reasoning: ROLLBACK_GUIDANCE });
    }

    // Keep the demo analysis step visible without adding its duration to a slow match.
    const [scenario] = await Promise.all([matchScenario(userText), delay]);
    if (!scenario) {
      return NextResponse.json({
        changeSet: null,
        reasoning: "I didn't recognize that request. Try one of these:",
        suggestions: DEMO_SUGGESTIONS,
      });
    }

    const plan = await planDemoScenario(scenario, catalog);
    if (plan.kind === "info") {
      return NextResponse.json({ changeSet: null, reasoning: plan.reasoning, readerText: plan.readerText });
    }
    return NextResponse.json({
      changeSet: plan.changeSet,
      reasoning: plan.reasoning,
      readerText: plan.readerText || buildMockReaderText(catalog),
    });
  }

  // ── Production mode ───────────────────────────────────────────────
  const session = await auth0.getSession();
  if (!session) {
    return apiError(UNAUTHORIZED, "Unauthorized", 401);
  }

  const body: unknown = await request.json();
  const parsed = RequestBody.safeParse(body);
  if (!parsed.success) {
    return apiError(BAD_REQUEST, "Invalid request", 400);
  }

  const refreshToken = session.tokenSet.refreshToken;
  if (!refreshToken) {
    return missingRefreshTokenError();
  }

  setAIContext({ threadID: `orchestrator-${crypto.randomUUID()}` });

  const routeStart = performance.now();
  console.log(`[orchestrator] POST /api/orchestrator — user: ${session.user.sub}, message: "${parsed.data.message.slice(0, 80)}${parsed.data.message.length > 80 ? "..." : ""}"`);

  try {
    const result = await runOrchestratorAgent(
      parsed.data.message,
      refreshToken,
      session.user.sub
    );
    console.log(`[orchestrator] Completed in ${Math.round(performance.now() - routeStart)}ms — ${result.changeSet.operations.length} operations`);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof TokenVaultInterrupt) {
      return googleConnectionRequiredError("orchestrator");
    }
    console.error("[orchestrator] Unhandled error:", err);
    throw err;
  }
}
