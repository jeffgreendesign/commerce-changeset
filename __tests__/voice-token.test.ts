import type { GoogleGenAI } from "@google/genai";
import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/voice/token/route";
import {
  buildPrimarySDKConfig,
  buildSidecarSDKConfig,
  PRIMARY_MODEL,
  SIDECAR_MODEL,
} from "@/lib/voice/gemini-live";

const createToken = vi.hoisted(() =>
  vi.fn<GoogleGenAI["authTokens"]["create"]>()
);

vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    authTokens = { create: createToken };
  },
}));
vi.mock("@/lib/auth0", () => ({ auth0: { getSession: vi.fn() } }));
vi.mock("@/lib/demo/config.server", () => ({ isDemoSession: async () => true }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("binds the voice token to the primary model without locking client modalities", async () => {
  vi.stubEnv("GEMINI_API_KEY", "mock-only");
  createToken.mockResolvedValue({ name: "mock-token" });

  const response = await POST();

  expect(response.status).toBe(200);
  expect(createToken).toHaveBeenCalledTimes(1);
  const { config } = createToken.mock.calls[0][0];
  expect(config?.liveConnectConstraints).toStrictEqual({ model: PRIMARY_MODEL });
  expect(config?.lockAdditionalFields).toStrictEqual([]);
});

it("locks only the sidecar model when the sidecar is enabled", async () => {
  vi.stubEnv("GEMINI_API_KEY", "mock-only");
  createToken.mockResolvedValue({ name: "mock-token" });
  vi.resetModules();
  vi.doMock("@/lib/voice/gemini-live", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/voice/gemini-live")>()),
    SIDECAR_ENABLED: true,
  }));
  try {
    const { POST: postWithSidecar } = await import("@/app/api/voice/token/route");
    const response = await postWithSidecar();

    expect(response.status).toBe(200);
    expect(createToken).toHaveBeenCalledTimes(2);
    const { config } = createToken.mock.calls[1][0];
    expect(config?.liveConnectConstraints).toStrictEqual({ model: SIDECAR_MODEL });
    expect(config?.lockAdditionalFields).toStrictEqual([]);
  } finally {
    vi.doUnmock("@/lib/voice/gemini-live");
    vi.resetModules();
  }
});

it.each([
  ["primary", buildPrimarySDKConfig],
  ["sidecar", buildSidecarSDKConfig],
] as const)(
  "requests audio with output transcription for the %s session",
  (_, buildConfig) => {
    const config = buildConfig();
    expect(config.responseModalities).toStrictEqual(["AUDIO"]);
    expect(config.outputAudioTranscription).toStrictEqual({});
  }
);
