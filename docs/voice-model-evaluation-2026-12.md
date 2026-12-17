# Voice model evaluation: Gemini Live 1 / Live Duplex 1 (December 2026)

**Decision: keep `PRIMARY_MODEL = "gemini-3.1-flash-live-preview"`. Do not switch yet.**

Google announced Gemini Live 1 (`gemini-live-1`) and Gemini Live Duplex 1
(`gemini-live-duplex-1`) on 2026-12-16. This note records whether either is a
drop-in replacement for the voice stack in `lib/voice/gemini-live.ts`,
`lib/hooks/use-gemini-live.ts`, and `app/api/voice/token/route.ts`, which use
`@google/genai` `client.live.connect()` (the `BidiGenerateContent` WebSocket),
ephemeral tokens from `client.authTokens.create()` bound with
`liveConnectConstraints`, `apiVersion: "v1alpha"`, 16 kHz PCM in, 24 kHz PCM
out, and synchronous function calling.

## Findings

### `gemini-live-duplex-1`: not compatible

Available only through the new Live Interactions API
(`/v1beta/interactions/{id}:webrtc` and
`wss://generativelanguage.googleapis.com/v1beta/interactions/live`). It does not
run on `BidiGenerateContent`, so it cannot be reached through `live.connect()`.

### `gemini-live-1`: documented as a drop-in, but not verifiable here

- The model page lists two transports: the Live Interactions API and the Live
  API (`BidiGenerateContent` WebSocket). Its migration notes say: on
  `BidiGenerateContent`, "replace the model string with `gemini-live-1`" and
  existing WebSocket code "should keep working".
- The ephemeral-token docs list `gemini-live-1` as supported on
  `BidiGenerateContent` and use it in their `liveConnectConstraints` examples.
  **But those docs say tokens work "only with the `v1beta` version of the
  API"**, while `@google/genai` 3.11.1 (published 2026-12-16) still warns at
  connect time that "ephemeral token support is in v1alpha only", and this app
  mints and connects on `v1alpha`. The two sources contradict each other, and
  only a live session can show which one the server actually enforces.
- The model page does not say whether the features this app depends on carry
  over: the `Kore` prebuilt voice, `inputAudioTranscription` /
  `outputAudioTranscription`, synchronous vs. asynchronous function calling,
  and the 16 kHz in / 24 kHz out PCM formats. It does introduce a thinking
  level (omit or `minimal` for fast voice turns), which the current config
  never sets.
- SDK 3.11.1 does not list `gemini-live-1` in any model enum. Model parameters
  are open strings, so this neither confirms nor rules out support.

Verifying any of these needs a real voice session against the Gemini API, with
a microphone, an API key, and billed usage. That was out of scope for this
upgrade, and the task rule is to switch only on a verified drop-in.

### Also noted

The `gemini-3.1-flash-live-preview` model page now labels it a "legacy preview"
and recommends `gemini-3.8-live` / `gemini-3.8-live-extended-thinking` for new
work. No shutdown date is given. The page that announces `gemini-live-1`
compares it with `gemini-4-live` and `gemini-3.8-live`. Choosing among those is
the same verification exercise as below.

## What a migration would involve

### Path A: `gemini-live-1` on the existing `BidiGenerateContent` path (smaller)

1. Change `PRIMARY_MODEL` to `gemini-live-1`. The token route binds tokens with
   `liveConnectConstraints: { model: PRIMARY_MODEL }`, so the token and session
   follow one constant.
2. Test token minting and `live.connect()` on `v1alpha`, as today. If the
   server rejects it, move both `GoogleGenAI` clients (token route and hook) to
   `apiVersion: "v1beta"` together, and confirm the SDK's v1alpha-only warning
   is harmless.
3. Choose a thinking level (`minimal` or unset for conversational turns) before
   moving real traffic.
4. In a live session, confirm: greeting via `sendRealtimeInput({ text })`,
   barge-in, the `Kore` voice, input/output transcription events,
   `navigate_to_view` / `select_product` / `submit_commerce_change` tool calls
   and `sendToolResponse`, audio playback at 24 kHz, and that the 1007
   disconnect does not reappear.
5. Keep the sidecar disabled. `gemini-live-1` does not mention affective dialog
   or proactive audio either.

### Path B: Live Interactions API (needed for `gemini-live-duplex-1`; larger)

1. Server: replace `authTokens.create()` with `interactions.create({ model,
   store: false, system_instruction, tools, generation_config })` plus
   `interactions.authTokens.create(interaction.id)`. Tokens become
   interaction-scoped (default TTL 30 min, max 20 h, reusable for reconnects to
   the same interaction). The `liveConnectConstraints` binding has no
   equivalent; scoping comes from the interaction itself.
2. Client: replace `live.connect()` with `interactions.connect(id, { transport:
   "websocket" })` (or WebRTC with Opus tracks), and rewrite the message
   handler for the new event model: `input.audio.append` /
   `output.audio.append`, `function_call` → `function_result` with `call_id`,
   `interaction.requires_reconnection`, and `interaction.completed`.
3. Rework reconnection: no `sessionResumption` handle; the client reconnects by
   `interaction.id`. Connections are drained periodically, and the 15-minute
   audio cap no longer applies.
4. Duplex 1 has no mid-session discrete text turns, so the text "greeting
   nudge" needs a different approach, and it is optimized mainly for English.
   It is also billed on session time plus thinking tokens.
5. The `@google/genai` Live Interactions surface is marked experimental.

## Sources (fetched 2026-12-16)

- Live Interactions API: https://aistudio.google.com/docs/live-api/live-interactions
- Gemini Live 1 model page: https://aistudio.google.com/docs/models/gemini-live-1
- Gemini Live Duplex 1 model page: https://aistudio.google.com/docs/models/gemini-live-duplex-1
- Ephemeral tokens: https://aistudio.google.com/docs/live-api/ephemeral-tokens
- Gemini 3.1 Flash Live Preview: https://aistudio.google.com/docs/models/gemini-3.1-flash-live-preview
- Installed SDK: `node_modules/@google/genai` 3.11.1. The `Interactions` /
  `GeminiNextGenInteractions` classes are marked `@experimental`, and the
  v1alpha warning is in the `Live.connect` implementation.
