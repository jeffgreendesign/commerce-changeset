/**
 * Reader Agent API route — authenticated natural-language product queries.
 *
 * POST /api/reader
 * Body: { message: string }
 * Returns: { text: string, toolCalls: [...] }
 */

import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { auth0 } from "@/lib/auth0";
import { apiError, BAD_REQUEST, googleConnectionRequiredError, missingRefreshTokenError, POLICY_DENIED, UNAUTHORIZED } from "@/lib/api-error";
import { setAIContext } from "@auth0/ai-vercel";
import { TokenVaultInterrupt } from "@auth0/ai/interrupts";
import { runReaderAgent } from "@/lib/agents/reader";
import { evaluatePolicy } from "@/lib/policy/engine";
import { RiskTier } from "@/lib/policy/types";
import { isDemoSession } from "@/lib/demo/config.server";
import { buildMockReaderText, mockProductRecords } from "@/lib/demo/mock-data";
import { DemoCatalogSchema, resolveDemoCatalog } from "@/lib/demo/catalog";

const RequestBody = z.object({
  message: z.string().min(1).max(2000),
});

// Demo callers may send their in-session catalog (see lib/demo/catalog).
const DemoRequestBody = z.object({ catalog: DemoCatalogSchema.optional() });

export async function POST(request: Request) {
  // ── Demo mode: return mock product data ───────────────────────────
  if (await isDemoSession()) {
    const parsed = DemoRequestBody.safeParse((await request.json().catch(() => null)) ?? {});
    if (!parsed.success) {
      return apiError(BAD_REQUEST, "Invalid request", 400);
    }
    const catalog = resolveDemoCatalog(parsed.data.catalog);
    return NextResponse.json({
      text: buildMockReaderText(catalog),
      toolCalls: [{ toolName: "get_products", args: {} }],
      toolResults: [{ toolName: "get_products", result: { products: mockProductRecords(catalog) } }],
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

  // Policy gate — reader operations are always Tier 0 auto-approve.
  const decision = await evaluatePolicy({ operationType: "read" });
  if (decision.tier > RiskTier.READ) {
    return apiError(POLICY_DENIED, "Policy denied this operation", 403);
  }

  const refreshToken = session.tokenSet.refreshToken;
  if (!refreshToken) {
    return missingRefreshTokenError();
  }

  setAIContext({ threadID: `reader-${crypto.randomUUID()}` });

  try {
    const result = await runReaderAgent(parsed.data.message, refreshToken);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof TokenVaultInterrupt) {
      return googleConnectionRequiredError("reader");
    }
    console.error("[reader] Unhandled error:", err);
    throw err;
  }
}
