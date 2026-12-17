import { describe, expect, it } from "vitest";
import * as fc from "fast-check";

import {
  ALLOWED_PRODUCT_FIELDS,
  escapeSheetValue,
  validateImageUrl,
  validateInventoryFlag,
  validatePrice,
  validatePromoStatus,
  validateSkuFormat,
} from "@/lib/agents/writer";
import {
  buildNotificationEmail,
  buildReceiptEmail,
  escapeHtml,
  sanitizeHeader,
} from "@/lib/agents/notifier";
import { RiskTier } from "@/lib/policy/types";
import type { ChangeSet, ExecutionReceipt } from "@/lib/changeset/types";

describe("Writer validation & Sheets formula-injection properties (7d3b8a3, 533b196)", () => {
  it("escapeSheetValue never starts with formula triggers (=, +, -, @, tab, CR, LF) and preserves safe strings verbatim", async () => {
    const formulaTrigger = /^[=+\-@\t\r\n]/;

    await fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 80 }), (raw) => {
        const escaped = escapeSheetValue(raw);
        expect(formulaTrigger.test(escaped)).toBe(false);
        if (formulaTrigger.test(raw)) {
          expect(escaped).toBe(`'${raw}`);
        } else {
          expect(escaped).toBe(raw);
        }
      }),
      { numRuns: 300 },
    );

    // Explicitly exercise every dangerous prefix with arbitrary payloads
    await fc.assert(
      fc.property(
        fc.constantFrom("=", "+", "-", "@", "\t", "\r", "\n"),
        fc.string({ minLength: 0, maxLength: 40 }),
        (prefix, payload) => {
          const escaped = escapeSheetValue(`${prefix}${payload}`);
          expect(escaped.startsWith("'")).toBe(true);
          expect(escaped.slice(1)).toBe(`${prefix}${payload}`);
        },
      ),
      { numRuns: 150 },
    );
  });

  it("validatePrice rejects booleans, trailing garbage (e.g. '12.99abc'), negatives, NaN, and Infinity", async () => {
    // Booleans always rejected (even though Number(true) === 1)
    expect(() => validatePrice(true, "Base Price")).toThrow();
    expect(() => validatePrice(false, "Base Price")).toThrow();

    // Trailing garbage rejected (parseFloat would have accepted "12.99abc")
    await fc.assert(
      fc.property(
        fc.double({ min: 0, max: 10_000, noNaN: true, noDefaultInfinity: true }),
        fc.stringMatching(/^[a-df-zA-DF-Z$!@#%_]{1,8}$/),
        (num, suffix) => {
          expect(() => validatePrice(`${num}${suffix}`, "Base Price")).toThrow();
        },
      ),
      { numRuns: 150 },
    );

    // Negative numbers rejected
    await fc.assert(
      fc.property(
        fc.double({ min: -100_000, max: -0.001, noNaN: true, noDefaultInfinity: true }),
        (neg) => {
          expect(() => validatePrice(neg, "Promo Price")).toThrow();
          expect(() => validatePrice(String(neg), "Promo Price")).toThrow();
        },
      ),
      { numRuns: 100 },
    );

    // Non-finite numbers rejected
    expect(() => validatePrice(Number.NaN, "Price")).toThrow();
    expect(() => validatePrice(Number.POSITIVE_INFINITY, "Price")).toThrow();
    expect(() => validatePrice(Number.NEGATIVE_INFINITY, "Price")).toThrow();

    // Finite non-negative numbers and clean numeric strings accepted
    await fc.assert(
      fc.property(
        fc.double({ min: 0, max: 100_000, noNaN: true, noDefaultInfinity: true }),
        (val) => {
          expect(() => validatePrice(val, "Promo Price")).not.toThrow();
          expect(() => validatePrice(` ${val.toFixed(2)} `, "Promo Price")).not.toThrow();
        },
      ),
      { numRuns: 150 },
    );
  });

  it("validateSkuFormat, validatePromoStatus, validateInventoryFlag, validateImageUrl enforce allowlists", async () => {
    await fc.assert(
      fc.property(fc.stringMatching(/^STR-\d{3}$/), (sku) => {
        expect(() => validateSkuFormat(sku)).not.toThrow();
      }),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 20 }).filter((s) => !/^STR-\d{3}$/.test(s)),
        (badSku) => {
          expect(() => validateSkuFormat(badSku)).toThrow();
        },
      ),
      { numRuns: 100 },
    );

    for (const valid of ["TRUE", "FALSE", "true", "false", "True"]) {
      expect(() => validatePromoStatus(valid)).not.toThrow();
    }
    await fc.assert(
      fc.property(
        fc.string().filter((s) => s.toUpperCase() !== "TRUE" && s.toUpperCase() !== "FALSE"),
        (bad) => {
          expect(() => validatePromoStatus(bad)).toThrow();
        },
      ),
      { numRuns: 80 },
    );

    const validFlags = ["in_stock", "low_stock", "out_of_stock", "discontinued", "pre_order"];
    for (const f of validFlags) {
      expect(() => validateInventoryFlag(f)).not.toThrow();
      expect(() => validateInventoryFlag(f.toUpperCase())).not.toThrow();
    }
    await fc.assert(
      fc.property(
        fc.string().filter((s) => !validFlags.includes(s.toLowerCase())),
        (badFlag) => {
          expect(() => validateInventoryFlag(badFlag)).toThrow();
        },
      ),
      { numRuns: 80 },
    );

    // Image URL: empty or valid URL accepted; invalid non-empty rejected (533b196)
    expect(() => validateImageUrl("")).not.toThrow();
    await fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z0-9-]{1,12}$/),
        (slug) => {
          expect(() => validateImageUrl(`https://cdn.example.com/${slug}.jpg`)).not.toThrow();
          expect(() => validateImageUrl(`not-a-url-${slug}`)).toThrow();
        },
      ),
      { numRuns: 80 },
    );

    expect(ALLOWED_PRODUCT_FIELDS.has("Image URL")).toBe(true);
    expect(ALLOWED_PRODUCT_FIELDS.has("SKU")).toBe(true);
  });
});

describe("Notifier HTML escaping, MIME header sanitization & 0/0 check properties (4e64e02, a980f1f, bafc369)", () => {
  it("escapeHtml eliminates all raw HTML metacharacters (<, >, \", ') and escapes &", async () => {
    await fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 150 }), (raw) => {
        const escaped = escapeHtml(raw);
        expect(escaped).not.toMatch(/[<>"']/);
        // Every remaining & must start a valid entity produced by escapeHtml
        expect(escaped.replace(/&(amp|lt|gt|quot|#39);/g, "")).not.toContain("&");
      }),
      { numRuns: 300 },
    );
  });

  it("sanitizeHeader strips all CR, LF, and NUL bytes to prevent MIME header injection", async () => {
    await fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 60 }),
        fc.constantFrom("\r", "\n", "\r\n", "\0"),
        fc.string({ minLength: 0, maxLength: 60 }),
        (a, sep, b) => {
          const sanitized = sanitizeHeader(`${a}${sep}Bcc: evil@attacker.test${sep}${b}`);
          expect(sanitized).not.toMatch(/[\r\n\0]/);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("buildNotificationEmail and buildReceiptEmail never render green (#16a34a) for 0/0 checks and escape XSS payloads in every field", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 20 }),
        fc.constantFrom(
          `<script>alert('xss')</script>`,
          `" onclick="evil()"`,
          `' onmouseover='x'`,
          `<img src=x onerror=alert(1)>`,
        ),
        (checksRun, rawPassed, payload) => {
          const checksPassed = Math.min(rawPassed, checksRun);
          const receipt: ExecutionReceipt = {
            changeSetId: `cs-${payload}`,
            executedBy: `user-${payload}`,
            executedAt: "2026-04-05T00:00:00Z",
            oboChain: {
              user: `u-${payload}`,
              delegatedTo: [`writer-${payload}`],
            },
            agentDelegations: [
              {
                agent: "writer",
                actingOnBehalfOf: `obo-${payload}`,
                toolsGranted: [`tool-${payload}`],
                contextReceived: `ctx-${payload}`,
                tokenExchangeId: `tx-${payload}`,
                operationsPerformed: [`op-${payload}`],
                duration: 42,
              },
            ],
            verification: {
              checksRun,
              checksPassed,
              results:
                checksRun > 0
                  ? [
                      {
                        operationId: "op-1",
                        field: `field-${payload}`,
                        expected: `exp-${payload}`,
                        actual: `act-${payload}`,
                        status: checksPassed > 0 ? "pass" : "fail",
                      },
                    ]
                  : [],
            },
            rollbackInstructions: `rb-${payload}`,
            auditHash: `sha256:${payload}`,
          };

          const cs: ChangeSet = {
            id: `cs-${payload}`,
            requestedBy: `req-${payload}`,
            originalPrompt: `prompt-${payload}`,
            createdAt: "2026-04-05T00:00:00Z",
            status: "completed",
            operations: [
              {
                id: "op-1",
                agent: "writer",
                action: `act-${payload}`,
                target: `tgt-${payload}`,
                tier: RiskTier.WRITE,
                policyExplanation: {
                  tier: RiskTier.WRITE,
                  decision: "ciba-required",
                  reason: "r",
                  ruleName: "write-single-record",
                  scopeRequested: "write",
                },
                diff: [
                  {
                    field: `f-${payload}`,
                    before: `b-${payload}`,
                    after: `a-${payload}`,
                  },
                ],
                rollback: { action: "update_price", params: {} },
              },
            ],
            riskSummary: {
              maxTier: RiskTier.WRITE,
              operationsByTier: { 2: 1 },
              requiresCIBA: true,
              autonomousOps: 0,
              approvalRequiredOps: 1,
            },
            execution: {
              executedAt: "2026-04-05T00:00:00Z",
              results: [{ operationId: "op-1", status: "success", duration: 10 }],
              receipt,
            },
          };

          const notif = buildNotificationEmail(cs, receipt, "to@test.com");
          const rec = buildReceiptEmail(receipt, "to@test.com");

          const expectedColor =
            checksRun > 0 && checksPassed === checksRun ? "#16a34a" : "#dc2626";

          for (const email of [notif, rec]) {
            // Raw XSS payload must never appear unescaped in HTML
            expect(email.htmlBody).not.toContain(payload);
            // Verification badge color invariant (0/0 MUST be red #dc2626)
            expect(email.htmlBody).toContain(
              `color:${expectedColor};font-weight:600">${checksPassed}/${checksRun} checks passed`,
            );
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
