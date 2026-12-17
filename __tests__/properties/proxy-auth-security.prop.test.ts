import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as fc from "fast-check";

// Mock next/headers so server-only cookie/header helpers run in pure Vitest
const hoisted = vi.hoisted(() => ({
  headersMap: new Map<string, string>(),
  cookiesMap: new Map<string, string>(),
  auth0Middleware: vi.fn(async () => new Response("auth0-mw", { status: 200 })),
}));

vi.mock("next/headers", () => ({
  headers: async () => ({
    get: (name: string) => hoisted.headersMap.get(name.toLowerCase()) ?? null,
  }),
  cookies: async () => ({
    has: (name: string) => hoisted.cookiesMap.has(name),
    get: (name: string) => {
      const value = hoisted.cookiesMap.get(name);
      return value !== undefined ? { name, value } : undefined;
    },
  }),
}));

vi.mock("@/lib/auth0", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth0")>();
  return {
    ...actual,
    auth0: {
      ...actual.auth0,
      middleware: hoisted.auth0Middleware,
    },
  };
});

import { resolveAppBaseUrl } from "@/lib/auth0";
import {
  apiError,
  BAD_REQUEST,
  CIBA_DENIED,
  CIBA_EXPIRED,
  EXECUTION_FAILED,
  GOOGLE_CONNECTION_REQUIRED,
  INTERNAL_ERROR,
  MISSING_REFRESH_TOKEN,
  POLICY_DENIED,
  TOKEN_EXPIRED,
  UNAUTHORIZED,
  type ApiErrorCode,
} from "@/lib/api-error";
import { DEMO_COOKIE_NAME, DEMO_HEADER_NAME } from "@/lib/demo/config";
import { isDemoSession } from "@/lib/demo/config.server";
import { JUDGE_COOKIE_NAME } from "@/lib/judges/config";
import { isJudgeSession } from "@/lib/judges/config.server";
import { POST as verifyJudgePost } from "@/app/api/judges/verify/route";

const savedEnv = { ...process.env };

afterEach(() => {
  process.env = { ...savedEnv };
  hoisted.headersMap = new Map();
  hoisted.cookiesMap = new Map();
  hoisted.auth0Middleware.mockClear();
  vi.resetModules();
});

describe("Proxy routing & Auth0 unconfigured fallback properties (206dc38, 5c266c3, 2f062bf)", () => {
  it("never bypasses Auth0 for sibling prefixes like /demographics or /judgeship when AUTH0_DOMAIN is set", async () => {
    process.env.AUTH0_DOMAIN = "example.us.auth0.com";
    const { proxy } = await import("@/proxy");

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("/demo", "/judges"),
        fc.stringMatching(/^[a-z0-9_-]{1,16}$/),
        async (prefix, suffix) => {
          hoisted.auth0Middleware.mockClear();
          const pathname = `${prefix}${suffix}`;
          const res = await proxy(new Request(`https://app.test${pathname}`));
          expect(hoisted.auth0Middleware).toHaveBeenCalledTimes(1);
          expect(await res.text()).toBe("auth0-mw");
        },
      ),
      { numRuns: 100 },
    );
  });

  it("returns NextResponse.next() (x-middleware-next: 1, not blank 200) for /demo, /demo/*, /judges, /judges/*, /api/judges/*", async () => {
    process.env.AUTH0_DOMAIN = "example.us.auth0.com";
    const { proxy } = await import("@/proxy");

    const bypassPaths = fc.oneof(
      fc.constant("/demo"),
      fc.constant("/judges"),
      fc
        .tuple(
          fc.constantFrom("/demo/", "/judges/", "/api/judges/"),
          fc.stringMatching(/^[a-z0-9/_-]{1,24}$/),
        )
        .map(([base, rest]) => `${base}${rest}`),
    );

    await fc.assert(
      fc.asyncProperty(bypassPaths, async (pathname) => {
        hoisted.auth0Middleware.mockClear();
        const res = await proxy(new Request(`https://app.test${pathname}`));
        expect(hoisted.auth0Middleware).not.toHaveBeenCalled();
        expect(res.headers.get("x-middleware-next")).toBe("1");
      }),
      { numRuns: 100 },
    );
  });

  it("passes through with NextResponse.next() for any route when AUTH0_DOMAIN is unset (2f062bf)", async () => {
    delete process.env.AUTH0_DOMAIN;
    const { proxy } = await import("@/proxy");

    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^\/[a-z0-9/_-]{0,30}$/),
        async (pathname) => {
          hoisted.auth0Middleware.mockClear();
          const res = await proxy(new Request(`https://app.test${pathname}`));
          expect(hoisted.auth0Middleware).not.toHaveBeenCalled();
          expect(res.headers.get("x-middleware-next")).toBe("1");
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("Judges HMAC verification & session cookie properties (a791a0b, 914a823, d0c959e)", () => {
  it("POST /api/judges/verify returns 400 (never 500) on arbitrary malformed JSON", async () => {
    process.env.JUDGE_ACCESS_CODE = "secret-code-123";

    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 60 }).filter((s) => {
          try {
            JSON.parse(s);
            return false;
          } catch {
            return true;
          }
        }),
        async (malformed) => {
          const req = new Request("https://app.test/api/judges/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: malformed,
          });
          const res = await verifyJudgePost(req);
          expect(res.status).toBe(400);
        },
      ),
      { numRuns: 80 },
    );
  });

  it("POST /api/judges/verify returns 400 when code is non-string and 401 when code !== expected", async () => {
    process.env.JUDGE_ACCESS_CODE = "secret-code-123";
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.integer(), fc.boolean(), fc.array(fc.string()), fc.dictionary(fc.string(), fc.string())),
        async (badCode) => {
          const req = new Request("https://app.test/api/judges/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: badCode }),
          });
          const res = await verifyJudgePost(req);
          expect(res.status).toBe(400);
        },
      ),
      { numRuns: 40 },
    );

    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 4, maxLength: 40 }),
        fc.string({ minLength: 0, maxLength: 40 }),
        async (secret, attempt) => {
          fc.pre(secret !== attempt);
          process.env.JUDGE_ACCESS_CODE = secret;

          const req = new Request("https://app.test/api/judges/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: attempt }),
          });
          const res = await verifyJudgePost(req);
          expect(res.status).toBe(401);
          expect(res.headers.get("set-cookie")).toBeNull();
        },
      ),
      { numRuns: 100 },
    );
  });

  it("POST /api/judges/verify issues HttpOnly Secure HMAC cookie accepted by isJudgeSession, and rejects tampering/expiry/static 'true'", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 4, maxLength: 40 }),
        async (secret) => {
          process.env.JUDGE_ACCESS_CODE = secret;

          const req = new Request("https://app.test/api/judges/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: secret }),
          });
          const res = await verifyJudgePost(req);
          expect(res.status).toBe(200);

          const setCookie = res.headers.get("set-cookie") ?? "";
          expect(setCookie.toLowerCase()).toContain("httponly");
          expect(setCookie.toLowerCase()).toContain("secure");

          const match = setCookie.match(
            new RegExp(`${JUDGE_COOKIE_NAME}=([^;]+)`),
          );
          expect(match).not.toBeNull();
          const token = match![1];
          expect(token).not.toBe("true");
          expect(token).toContain(".");

          // Valid token accepted
          hoisted.cookiesMap = new Map([[JUDGE_COOKIE_NAME, token]]);
          expect(await isJudgeSession()).toBe(true);

          // Static "true" rejected (d0c959e)
          hoisted.cookiesMap = new Map([[JUDGE_COOKIE_NAME, "true"]]);
          expect(await isJudgeSession()).toBe(false);

          // Tampered signature rejected
          const [expiry, sig] = token.split(".");
          const flipped = (sig[0] === "a" ? "b" : "a") + sig.slice(1);
          hoisted.cookiesMap = new Map([[JUDGE_COOKIE_NAME, `${expiry}.${flipped}`]]);
          expect(await isJudgeSession()).toBe(false);

          // Expired validly-signed token rejected
          const pastExpiry = String(Math.floor(Date.now() / 1000) - 60);
          const pastSig = crypto
            .createHmac("sha256", secret)
            .update(pastExpiry)
            .digest("hex");
          hoisted.cookiesMap = new Map([
            [JUDGE_COOKIE_NAME, `${pastExpiry}.${pastSig}`],
          ]);
          expect(await isJudgeSession()).toBe(false);
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("Demo session dual-signal isolation properties (c98744b)", () => {
  it("isDemoSession is true iff x-demo-session='1' header AND (demo cookie OR valid judge cookie)", async () => {
    process.env.JUDGE_ACCESS_CODE = "judge-secret";
    const futureExpiry = String(Math.floor(Date.now() / 1000) + 3600);
    const validJudgeToken = `${futureExpiry}.${crypto
      .createHmac("sha256", "judge-secret")
      .update(futureExpiry)
      .digest("hex")}`;

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(undefined, "", "0", "1", "true"),
        fc.boolean(),
        fc.constantFrom(undefined, "true", "invalid.sig", validJudgeToken),
        async (headerVal, hasDemoCookie, judgeCookieVal) => {
          hoisted.headersMap = new Map();
          if (headerVal !== undefined) {
            hoisted.headersMap.set(DEMO_HEADER_NAME, headerVal);
          }
          hoisted.cookiesMap = new Map();
          if (hasDemoCookie) hoisted.cookiesMap.set(DEMO_COOKIE_NAME, "1");
          if (judgeCookieVal !== undefined) {
            hoisted.cookiesMap.set(JUDGE_COOKIE_NAME, judgeCookieVal);
          }

          const result = await isDemoSession();
          const expected =
            headerVal === "1" &&
            (hasDemoCookie || judgeCookieVal === validJudgeToken);
          expect(result).toBe(expected);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("Auth0 resolveAppBaseUrl & apiError properties (59000d5, c29ec09, be2c8cf, 6d42e57)", () => {
  it("resolveAppBaseUrl prioritizes APP_BASE_URL, then https://VERCEL_URL, else undefined", async () => {
    const hostArb = fc.stringMatching(/^[a-z0-9-]{1,20}\.vercel\.app$/);
    const urlArb = hostArb.map((h) => `https://${h}`);

    await fc.assert(
      fc.property(
        fc.option(urlArb, { nil: undefined }),
        fc.option(hostArb, { nil: undefined }),
        (appBaseUrl, vercelUrl) => {
          if (appBaseUrl !== undefined) process.env.APP_BASE_URL = appBaseUrl;
          else delete process.env.APP_BASE_URL;

          if (vercelUrl !== undefined) process.env.VERCEL_URL = vercelUrl;
          else delete process.env.VERCEL_URL;

          const resolved = resolveAppBaseUrl();
          if (appBaseUrl) {
            expect(resolved).toBe(appBaseUrl);
          } else if (vercelUrl) {
            expect(resolved).toBe(`https://${vercelUrl}`);
          } else {
            expect(resolved).toBeUndefined();
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("apiError always produces { error: { code, message } } with matching HTTP status", async () => {
    const codes: ApiErrorCode[] = [
      UNAUTHORIZED,
      BAD_REQUEST,
      INTERNAL_ERROR,
      TOKEN_EXPIRED,
      CIBA_DENIED,
      CIBA_EXPIRED,
      EXECUTION_FAILED,
      MISSING_REFRESH_TOKEN,
      GOOGLE_CONNECTION_REQUIRED,
      POLICY_DENIED,
    ];

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...codes),
        fc.string({ minLength: 1, maxLength: 120 }),
        fc.constantFrom(400, 401, 403, 404, 422, 500, 503),
        async (code, message, status) => {
          const res = apiError(code, message, status);
          expect(res.status).toBe(status);
          const body = (await res.json()) as {
            error: { code: string; message: string };
          };
          expect(body).toEqual({ error: { code, message } });
        },
      ),
      { numRuns: 80 },
    );
  });
});
