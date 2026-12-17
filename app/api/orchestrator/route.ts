/**
 * Orchestrator Agent API route — natural-language change set assembly.
 *
 * POST /api/orchestrator
 * Body: { message: string }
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

const RequestBody = z.object({
  message: z.string().min(1).max(2000),
});

export async function POST(request: Request) {
  // ── Demo mode: price parser, then classifier → pre-built changeset ─
  if (await isDemoSession()) {
    const body: unknown = await request.json();
    const parsed = RequestBody.safeParse(body);
    if (!parsed.success) {
      return apiError(BAD_REQUEST, "Invalid request", 400);
    }

    // The workspace appends "Selected products: ..." to the message. Match
    // only what the user typed, or a selected product's name would pick the
    // canned scenario that mentions it.
    const { userText } = splitDemoMessage(parsed.data.message);
    const delay = new Promise<void>((resolve) => setTimeout(resolve, 1500));

    // Explicit "set the price to $X" requests get a real changeset instead
    // of the closest canned scenario (a 20% promo discount).
    const priceChange = await buildDemoPriceChange(parsed.data.message);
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

    // Keep the demo analysis step visible without adding its duration to a slow match.
    const [scenario] = await Promise.all([matchScenario(userText), delay]);
    if (!scenario) {
      return NextResponse.json({
        changeSet: null,
        reasoning: "I didn't recognize that request. Try one of these:",
        suggestions: DEMO_SUGGESTIONS,
      });
    }

    return NextResponse.json({
      changeSet: scenario.changeSet,
      reasoning: scenario.reasoning,
      readerText: scenario.readerText || buildMockReaderText(),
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
