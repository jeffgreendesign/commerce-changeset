# Changelog

All notable changes to this project will be documented in this file.

**Categories:** Features, Fixes, Content, Refactoring, Style, Chores, Docs, Security

## [Unreleased]

### Features

- Add synthetic Turn Review demo for comparing operator move choices inside the demo dashboard (PR `#72`)
- Demo rollback and chained edits. Executed changesets in the demo Timeline get a visible Roll back button that builds the reversal from the changeset's own operations, executes it, restores the prior catalog state, marks the original "Rolled back" and adds the reversal to the timeline. Changes roll back newest first: older ones show a disabled button with "Roll back newer changes first", and reversals or rolled-back changes cannot be rolled back. The chat's Roll back button is no longer hidden inside the collapsed instructions, and typing "Roll back the last changeset" rolls back the latest applied change (or says there is nothing to roll back) instead of returning an unrelated canned reversal.
- Demo planning uses the visitor's current in-session catalog. Demo clients send the mutable fields of their products (validated with zod, overlaid on the seed, demo routes only), so a second edit diffs from the first one's result. Canned scenarios are planned against that catalog with fresh IDs (e.g. "Apply 20% discount to Classic Runner" after a $139.99 base price sets the promo to $111.99). The demo catalog is derived from the seed plus the persisted demo timeline, so it stays consistent across reloads, and the demo keeps its own timeline and chat history separate from the signed-in dashboard.
- Add a "Reset demo" control to the demo header that restores the starting catalog and clears the demo timeline, drafts and chats. The demo status bar counts the whole demo timeline, so its changeset count survives a reload, and the mobile header keeps "Log out" on one line at 375 to 390px.

### Fixes

- Demo fixes found while adding rollback: the demo reader now returns structured product rows, so active promotions show as active (the markdown fallback read every "TRUE" as inactive; it now accepts "TRUE" too). Rolling back a first-time promo clears the promo price instead of leaving the old value. The "Lower all Summer Collection prices by 40%" suggestion now reaches the CIBA denial scenario instead of launch scheduling (keyword matching prefers the most specific keyword). The demo execute route no longer rejects session-planned drafts as "Operations differ from the demo scenario": canned fixtures are used only when they describe the submitted draft exactly, and other drafts get a simulated execution derived from the draft.
- Route explicit price changes to the Base Price instead of a canned demo discount. In demo mode, "Change price to $139.99" with Classic Runner selected produced the "Apply 20% discount" scenario (Promo Active → TRUE, Promo Price → $103.99), because the classifier matched the product name in the appended "Selected products" context. Demo requests that name a target amount are now parsed into a real changeset (`Base Price 129.99 → 139.99`) before keyword matching, scenario keywords no longer include product names or SKUs, and demo execution and rollback handle these drafts. A new `update_base_price` writer action writes column D in signed-in mode, with live validation, policy, rollback, verification and orchestrator prompt support. Discounts and promo prices still use `set_promo_status` + `update_price`.
- Update the disabled Gemini Live emotion sidecar to request audio with transcription and analyze each completed transcript without playing the audio.
- Fix Gemini Live voice connections closing with code 1007 by binding each ephemeral token only to its model, so the client's audio and transcription settings take effect.
- Keep demo results and verification checks tied to the reviewed draft when planning and execution load different fixture IDs.
- Apply workspace product updates only for confirmed successful writes. Denied, expired or incomplete execution responses no longer apply the proposed changes.
- Validate live writer actions against their SKU and field before approval. Reject duplicate bulk targets and mismatched product creation SKUs.
- Match rollback results to unique writer operations and the original receipt, undo successful writes in reverse order, and require manual review for unsupported inverses. Preserve fractional changes at the policy threshold.
- Validate execute requests as drafts with unique operation IDs, consistent agent tiers, policy decisions and risk totals. Reject malformed JSON and prior approvals or execution data before dispatch.
- Derive policy inputs from the agent and number of bulk price diffs, and use the absolute price change for escalation.
- Require fresh approval for every live changeset with writer operations, regardless of the submitted risk summary. Skip the writer for read-only changesets.
- Bind each CIBA approval to its own user and message so overlapping requests cannot overwrite them.
- Skip `auth0.middleware()` in `proxy.ts` when `AUTH0_DOMAIN` is unset. Since `@auth0/nextjs-auth0` 4.35, a client with no domain runs in "resolver mode" and the middleware throws `DomainResolutionError` on every request. Through 4.16 it passed non-auth requests through. Without the guard, a deployment with no Auth0 env (local setup from `.env.example`, which has no Auth0 variables) returned 500 for every proxied route, including the demo's `/api/reader` call ("Failed to load products (500)"). Configured deployments are unaffected. Pages and routes that call `auth0.getSession()` still return 500 when Auth0 is unconfigured, where 4.16 returned the page, redirected, or 401'd. That needs a follow-up across 12 call sites.
- Fix the `$NaN` old price on the Classic Runner (STR-001) product tile after submitting a discount. The tile is keyed by SKU, and the last operation for STR-001 is the `Promo Price` update with `before: ""` (no promo price yet; blank Sheets cells arrive the same way in live data). The tile parsed that with a bare `parseFloat`, and `NaN.toFixed(2)` rendered as `$NaN` in the struck-through price and the tile's `aria-label`. Only the "after" side was guarded. Prices now go through a new `lib/price.ts` (`parsePrice` returns `null` for blank or non-numeric values; `resolvePriceChange` falls back to the base price on a blank side). STR-001 now shows `$129.99 → $103.99 ↓20%`. Regression tests in `__tests__/price.test.ts` cover the demo scenario's diffs.
- Guard string parsing in `lib/price.ts` `parsePrice()` with `Number.isFinite()` so oversized numeric strings (e.g. 310+ digits) return `null` instead of `Infinity` (uncovered by property tests)
- Guard `maxPriceChangePercent()` in `lib/changeset/rollback-builder.ts` with `Number.isFinite(from) && Number.isFinite(to)` so non-numeric or infinite diff sides (e.g. `"$99.99"`) no longer poison the maximum with `NaN` and suppress Tier 3 escalation on bulk rollbacks (uncovered by property tests)
- Guard `BULK_EQUIVALENTS` lookup in `lib/voice/repetition-detector.ts` with `Object.hasOwn()` so prototype property names (e.g. `"constructor"`, `"toString"`) cannot return a function as `suggestedBulkAction` (uncovered by property tests)
- Guard `inventoryLabel()` in `components/workspace/workspace-provider.tsx` with `Object.hasOwn()` and `Number.isFinite()` so prototype keys (e.g. `"valueOf"`) don't return a function and `"Infinity"` doesn't render as `"∞ units"` (uncovered by property tests)
- Keep lint passing on `eslint-plugin-react-hooks` 7.1, which `eslint-config-next` 16.4.5 requires. `isBusy` is declared before `handleRollback` closes over it, the submit-message ref is updated in an effect, and the Gemini Live connect call no longer casts its config with `typeof` on the local client. That cast made the new React compiler rule drop the `connect` memoization. (PR `#92`)
- Gate Turn Review behind demo mode. The rail entry shipped `enabled: true` for every user and the dashboard rendered the hardcoded `DEMO_TURN_REVIEW` scenario unconditionally, presenting synthetic data to real users with no label. Non-demo sessions now fall back to the workspace even when the view is requested by direct link or restored history.
- Stop minting a Gemini sidecar ephemeral token while the sidecar session is disabled. `use-gemini-live.ts` has had the sidecar connection commented out since the 1007-disconnect investigation, but `/api/voice/token` still issued a second token and advertised `sidecarModel` to the browser. A new `SIDECAR_ENABLED` flag in `lib/voice/gemini-live.ts` is now the single source of truth, and the response omits the sidecar fields while it is false.

### Refactoring

- Match demo prompts during the simulated analysis step so slower matches no longer wait an extra 1.5 seconds.
- Load the chat view and its Markdown renderer when Chat opens, keeping them out of the initial workspace download.
- Load the Gemini SDK when voice connects so text-only dashboard sessions skip the download.
- Extract shared `PromptInputBar` (deduplicating the voice dock + prompt form across Chat and Workspace `IntentBar` and removing 12-prop voice drilling through `Workspace`) and `BlogPostLayout` (shared header/shell across blog posts)
- Consolidate duplicated Google Sheets REST helpers into `lib/sheets.ts`, unify `PipelinePhase` type across dashboard/workspace components, reuse `lib/price.ts` in product views, and deduplicate Token Vault / refresh-token API error responses in `lib/api-error.ts`
- Prune unused shadcn UI component (`components/ui/textarea.tsx`), unused shadcn sub-exports across `components/ui/*`, and unused CSS rules/tokens in `app/globals.css`
- Retain the disabled Gemini voice sidecar and remove unused voice/demo/skeleton helpers (`aggregateMetrics`, `parseAffectiveEvent`, `classifyPace`, `ReadResultSkeleton`, `MOCK_SESSION`, `MOCK_LAUNCHES`, dead `demoAffect` state in `VoiceProvider`), and internal-only exports
- Remove unreachable dashboard `Inspector` drawer (`components/dashboard/inspector.tsx`) and dead inspector/context plumbing from `LayoutShell`, unused demo components (`mock-ciba-approval.tsx`, `demo-suggestion-chips.tsx`), and deprecated spike route `/api/spike/connect-google` (replaced by `/api/auth/connect-google`)

### Chores

- Run the pre-commit and CI security scan once per rule per file, preserving warning order and line numbers.
- Cover signed judge session routing and receipt IDs across separate demo instances without mutating shared scenarios.
- Test live SKU parsing, single-column writes, product creation identity and duplicate bulk targets before approval.
- Cover policy facts, no-op filtering, risk labels, rollback ordering, result matching and the fractional escalation threshold.
- Test concurrent CIBA bindings, writer dispatch, draft validation and demo isolation with mocked services.
- Update agent model to Claude Sonnet 5 (Reader and Orchestrator); demo classifier moves to the `claude-haiku-4-5` alias
- Centralize runtime model IDs in `lib/agents/models.ts`, overridable via `READER_MODEL` / `ORCHESTRATOR_MODEL` / `CLASSIFIER_MODEL` and validated at module load so an empty override fails at boot rather than at the first agent call. The user-facing model label stays a fixed constant — it is imported by client components, where a non-`NEXT_PUBLIC_` env read is inlined as `undefined`.
- Set an explicit `maxOutputTokens` on the orchestrator decomposition step; Sonnet 5 runs adaptive thinking by default and the output cap covers thinking plus response together
- Bump `next` 16.2.1 → 16.2.12, `react`/`react-dom` 19.2.4 → 19.2.8, `@auth0/ai-vercel` 5.1.0 → 5.1.1
- Add Dependabot config (PR `unavailable`)
- Split the Dependabot npm group so patch/minor batch into one PR and majors each get their own — the previous `"*"` group would have bundled the pending `ai` v7, `@ai-sdk/anthropic` v4, `@google/genai` v2, and `lucide-react` v1 majors into a single un-bisectable PR
- Add five screenshots to `public/screenshots/` for the Devpost submission (PR `unavailable`)
- December 2026 dependency upgrade. `next`/`eslint-config-next` 16.4.5 → 16.5.2, `react`/`react-dom` 19.2.8 → 19.3.1, `@google/genai` 1.46 → 3.11 (two majors; the Live API path is unaffected because both clients pin `apiVersion: "v1alpha"`, and 3.0's new `v1` default would otherwise have disabled the Live API), `lucide-react` 0.577 → 1.93 (no brand icons in use; icons are now `aria-hidden` by default), `vitest` 4.1 → 5.1, `lint-staged` 16 → 17, `typescript` 5.9 → 6.0, `@types/node` 20 → 22 (matches the Node 22 floor), plus minor bumps to `ai`, `@ai-sdk/anthropic`, `@auth0/nextjs-auth0`, `@base-ui/react`, `zod`, `tailwindcss`, `shadcn`, `sonner`, `tailwind-merge`, and `tw-animate-css`. Majors held back for peer compatibility: `ai` stays on 6 and `@ai-sdk/anthropic` on 3 (`@auth0/ai-vercel` 5.1.1, the latest, peers `ai ^5 || ^6`); `typescript` stays below 6.1 and `eslint` on 9 (`eslint-config-next`/typescript-eslint peer `typescript <6.1.0`; `eslint-plugin-react`/`import`/`jsx-a11y` peer `eslint ≤9`). Transitive lockfile entries refreshed with `npm update`.
- Move Reader and Orchestrator to Claude Sonnet 5.5 (`claude-sonnet-5-5`) and the demo classifier to Claude Haiku 5.5 (`claude-haiku-5-5`). Both IDs are in the installed `@ai-sdk/anthropic` 3.0.148 capability table and Anthropic's current model list. The call sites set no sampling parameters, no forced tool choice, and no disabled or budget thinking, all of which Sonnet 5.5 rejects. The classifier pins `effort: "low"` because Haiku 5.5 thinks by default at medium effort, and this is a one-field intent match on the request path. `ORCHESTRATOR_MODEL_LABEL`, README, and `llms.txt` updated to match; env overrides unchanged.
- Move the Vitest config to `vitest.config.mts` and resolve the `@` alias from `import.meta.url`. Vite 8 warned that the `.ts` config used ESM syntax in a file loaded as CommonJS.
- Add `fast-check` devDependency for property-based regression tests under `__tests__/properties/`
- Add property-based regression tests for `lib/price.ts` (`b24a8f4`) and `components/changeset/diff-view.tsx` (`06b09cd`, `6e0d87c`)
- Add property-based regression tests for `proxy.ts`, judges HMAC auth, demo session isolation, `resolveAppBaseUrl`, and `apiError` (`2f062bf`, `206dc38`, `5c266c3`, `a791a0b`, `914a823`, `d0c959e`, `c98744b`, `59000d5`, `c29ec09`, `be2c8cf`, `6d42e57`)
- Add property-based regression tests for policy engine, changeset builder, CIBA binding message, rollback builder, and executor verification (`117761c`, `56d0e22`, `5ae7038`, `1e5fe4e`, `e350a54`, `e5aa279`, `6cb11e8`)
- Add property-based regression tests for writer validation/formula-injection escaping and notifier HTML/MIME sanitization (`7d3b8a3`, `533b196`, `4e64e02`, `a980f1f`, `bafc369`)
- Add property-based regression tests for proactive insights and repetition detector (`e350a54`, `ed90940`, `2e66968`, `9050c8c`, `0f4e709`, `b84c30c`)
- Add property-based regression tests for workspace parsers/diff application, chat/timeline persistence, delegation status, and demo classifier (`18ad315`, `533b196`, `16a0057`, `49f5582`, `d97a6c6`, `a74df16`, `85dbd3e`, `581470b`, `09fddd1`, `28f4e4d`, `c917392`, `88b9a79`, `1a5f4b7`, `5f75031`, `25ef6cb`, `6cb11e8`, `2d81735`, `566f40b`)

### Content

- Add a Dec 16 entry to the public changelog page covering the model move, security patches, dependency upgrades, the `$NaN` fix, and the Gemini Live 1 evaluation

### Docs

- Clarify demo safety boundaries in README and the design spec: scope CIBA gating and audit-trail claims to this implementation, relabel voice stress/fatigue signals as synthetic demo values, add an explicit no-medical/biometric/psychological-inference statement, and scrub a sample email from the archived design spec (PR `#71`)
- Add Turn Review to the README "What Is Real vs. Simulated" table as simulated
- Add intro video link to README (PR `unavailable`)
- Record the December 2026 evaluation of Gemini Live 1 / Live Duplex 1 in `docs/voice-model-evaluation-2026-12.md`. The voice model stays on `gemini-3.1-flash-live-preview`. `gemini-live-duplex-1` runs only on the new Live Interactions API. `gemini-live-1` is documented on `BidiGenerateContent`, but its ephemeral-token docs say v1beta only while the SDK and this app use v1alpha, and the switch could not be verified without a live voice session. The note lists what each migration path would involve.
- Document the actual model IDs and their env overrides in `llms.txt`, which previously named no model and omitted Gemini entirely

### Security

- Patch `next` and `eslint-config-next` 16.2.12 → 16.4.5 for GHSA-673q-mjm6-r5xr (unauthenticated RCE), GHSA-2464-fhr4-w9xw (SVG image-optimization RCE), and GHSA-p3m5-59mp-jv5r (Server Actions DoS), fixed in 16.4.1, and the cache-component advisories GHSA-mfr8-8qww-v76h, GHSA-vc7v-qv4w-wrv8, GHSA-rhh4-g77r-r9qj, GHSA-vvgp-ww4w-46vf, GHSA-pc58-hwjq-p385, GHSA-7qx7-33qx-rqx2, and GHSA-f3mh-rxg3-f5g2, fixed in 16.4.5. The Next.js optional dependency range pulls `sharp` 0.34.5 → 0.35.5. Override the transitive `@modelcontextprotocol/sdk` 1.27.1 → 1.32.2 for GHSA-f897-62hf-6gxq, GHSA-46jr-4wx8-v453, and GHSA-22jm-h49p-29qw. Raise the 16.4 version floor to 16.4.5. (PR `#92`)
- Override the nested `zod` under `@auth0/ai` to the root `zod` (4.6.7) for GHSA-mrhx-c7xc-m3w5 (memory exhaustion validating oversized constrained collections, fixed in 4.6.6). `@auth0/ai` pins `zod ^3.25.76`, which has no fixed 3.x release, but it only imports `zod/v3`, which zod 4 ships as a compatibility subpath. `npm audit` now reports 0 vulnerabilities (17 before this upgrade, including 1 critical).
- Add a 16.5 `next` version floor (16.5.0). Without it the floor check matched no entry for the installed 16.5 line and passed it unchecked.
- `shadcn` 4.24 no longer depends on `@modelcontextprotocol/sdk`, so it is no longer installed. The PR `#92` override stays as a guard in case a future dependency brings it back.
- Run the version-floor CVE check in `npm run gates`, so it executes in CI. It previously ran only from the pre-commit hook, leaving a `--no-verify` push unchecked.
- Add an advisory `security-scan` CI job that scans the pull-request diff via a new `--since` mode on `scripts/security-check.sh`. A full-tree scan takes ~5 minutes and reports pre-existing pattern matches, so it reports without blocking the merge.
- Bind Gemini ephemeral tokens to their intended model via `liveConnectConstraints`. An unconstrained token places no restriction on the session, so the client's setup frame chose the model — a leaked token could be redeemed against any Live API model on our quota. The rest of the session config is still unconstrained; locking it requires mirroring the client config server-side and needs a live voice session to validate.
- Validate the `/api/voice/token` response with zod in the client hook, requiring the sidecar token and model to be present together so the two sides cannot drift apart silently.
- Do not persist the checkout credential in the `security-scan` CI job, which executes a script from the pull-request revision.
- Include renamed files (`--diff-filter=ACMR`) in the pull-request security scan; a file renamed and modified in one PR previously skipped it.
- Remove three unenforceable `react-server-dom-*` entries from `config/version-floors.json`. The floor check only inspects direct dependencies, and none of those packages are one — the RSC runtime ships inside `next`, so CVE-2025-55182 is now documented against the `next` floor that actually fires.

## [0.2.1] — 2026-04-06

### Features

- Add production Google account connection endpoint at `/api/auth/connect-google` (PR `#64`)
- Add demo mode with 4 complete scenarios, mock Auth0 login, Claude Sonnet 4.6 (PR `#30`)
- Add homepage redesign: demo-focused dark landing with animated pipeline (PR `#31`)
- Add mobile dashboard CTAs: long-press product actions + FAB for bulk actions (PR `#32`)
- Add persistent voice agent across view navigation (PR `#43`)
- Add password-gated judges login for competition access (PR `#44`)
- Add enriched demo data to exercise all agent tools and proactive checks (PR `#45`)
- Add Token Vault visibility in demo mode with phase annotations (PR `#39`)
- Add Agent Activity panel wired to chat interaction traces (PR `#41`)
- Add timeline panel with persistent history, session-scoped stats, schema validation (PR `#36`)
- Add CTA button animations: iridescent glow, FAB pulse, risk dot animation (PR `#35`)
- Add chat-style bottom action bar replacing workspace IntentBar (PR `#42`)
- Add product image support via Vercel Blob URLs in Google Sheet (PR `#29`)
- Add architecture diagram (static SVG + React component) (PR `#38`)
- Add demo step delays for sequential execution feel (PR `#34`)
- Add Image URL to writer/orchestrator schema (PR `#33`)

### Fixes

- Fix input bar bottom padding lost on desktop due to Tailwind v4 `padding-block` cascade overriding `pb-safe`; align chat Send button height with workspace
- Fix voice session immediately disconnecting with WebSocket 1007 by replacing `sendClientContent` with `sendRealtimeInput` to avoid mixing input modes
- Fix workspace intent bar erroring on simple questions / read-only queries instead of showing response text
- Fix bottom bar button/input height mismatch on desktop (Send and Mic buttons now match input height at sm+ breakpoint)
- Fix missing voice and visual feedback after changeset execution via voice approval (PR `#29`)
- Add error handling and logging to Gemini Live tool response pipeline to prevent silent failures (PR `#29`)
- Add toast notifications and haptic feedback to voice-triggered execution paths (PR `#29`)
- Fix aria-hidden focus conflict when inspector sheet opens on mobile (PR `#29`)
- Fix price update sync: target matching and cross-view state propagation (PR `#27`)
- Fix taskbar bottom padding on desktop and mobile (PR `#55`)
- Fix pipeline line width to span exactly between first and last dots (PR `#54`)
- Fix workspace-provider error parsing for nested apiError shape (PR `#50`)
- Add distinct CIBA denial handling across executor, UI, and demo (PR `#51`)
- Fix voice panel UI polish — 5 issues from live mobile testing (PR `#43`)
- Fix mobile dock overflow, demo effect, voice glow cutoff (PR `#42`)
- Fix voice UI: prismatic mic glow, centered dock, demo effect (PR `#40`)
- Fix demo annotation phase lag, suppress mutation-only UI on read-only paths (PR `#39`)
- Fix stepper alignment, Zod validation, browser back-button navigation (PR `#37`)
- Fix timeline hydration mismatch via useSyncExternalStore (PR `#36`)
- Fix inventory displaying "0 units" instead of status labels (PR `#33`)
- Fix iOS Safari long-press callout on product tiles (PR `#32`)
- Fix homepage scroll with h-dvh container (PR `#31`)
- Fix blank /demo page proxy bypass (PR `#30`)
- Fix hackathon references to correct name and Devpost link (PR `#57`)

### Content

- Add OAuth scope badges to About page (Reader read-only, Writer read-write, Notifier send-only) (PR `unavailable`)
- Update blog post: move per-agent scope isolation from future work to accomplishment (PR `unavailable`)
- Add blog post: "How We Use Auth0 for AI Agents" (PR `#39`)

### Refactoring

- Add shared `apiError()` helper and standardize API error responses (PR `#50`)
- Extract `filterSuccessfulOps` helper and fix bulk op diff matching (PR `#27`)
- Extract `showExecutionFeedback` helper to deduplicate toast/haptic logic (PR `#29`)
- Code-split demo components and render loading-phase annotations (PR `#39`)
- Unify sidebar: always-visible Rail across all views (PR `#29`)

### Chores

- Sync demo scenario receipts with production executor: add `create_product` to writer toolsGranted, `send_execution_receipt` to notifier toolsGranted
- Restore production-matching mixed numeric/flag inventory values in mock data
- Update AGENTS.md file structure to reflect all current app routes, components, and lib modules
- Update AGENTS.md and llms.txt agent descriptions: add `create_product` (writer) and `send_execution_receipt` (notifier)
- Document Google Sheets data contract and inventory dual-format model in AGENTS.md
- Add policy engine unit tests with vitest (PR `#47`)
- Add boundary threshold tests for bulk-write and price-change rules (PR `#49`)
- Add lint-staged; scope security check to staged files only (PR `unavailable`)
- Sync mock product catalog and data with live Google Sheet (PRs `#33`, `#53`)

### Docs

- Restructure README for Devpost submission format (problem statement, architecture, Auth0 integration narrative) (PR `unavailable`)
- Add "What Is Real vs. Simulated" section to README (PR `#48`)
- Add screenshot placeholders to README for Devpost submission (PR `#46`)
- Add Production Portability section to README (PR `#53`)
- Update README What's Next with conversation persistence and durable execution (PR `#52`)

### Security

- Narrow Reader Agent OAuth scope from `spreadsheets` to `spreadsheets.readonly` (per-agent scope isolation) (PR `unavailable`)
- Harden judges login with zod validation, timing-safe compare, HttpOnly cookie (PR `#44`)
- Replace static judge cookie with HMAC-signed token (PR `#44`)
- Require non-empty changesetId via zod before execute/approve (PR `#43`)

## [0.2.0] — 2026-03-31

### Features

#### Dashboard Modernization (PR `#6`)

- Add three-panel layout with workflow pipeline stepper and skeleton loading (PR `#6`)
- Add dark mode support with system preference detection (PR `#6`)
- Add toast notifications via Sonner and persistent status bar (PR `#6`)
- Add CIBA approval gate in workflow pipeline (PR `#6`)
- Add agent theater view with intent cards and delegation graph (PR `#6`)

#### Gemini Real-time Voice (PRs `#7`–`#8`)

- Add Gemini Live API integration for voice input (PR `#7`)
- Add contextual intelligence with proactive insight generation (PR `#7`)
- Add dual-model voice types with `@google/genai` SDK and audio worklet (PR `#8`)
- Add `useGeminiLive` React hook for voice session management (PR `#8`)
- Add Sheets-backed voice session persistence (PR `#8`)
- Optimize iOS Safari and Liquid Glass UI (PR `#8`)

#### Quick Actions (PRs `#11`, `#15`)

- Add Quick Actions sidebar with agent workflow panel (PR `#11`)
- Add filterable action cards with risk-tier indicators (PR `#11`)
- Add confirmation dialog before Quick Action execution (PR `#15`)

#### Product Creation (PR `#12`)

- Add `create_product` Writer Agent action with execution-level guardrails (PR `#12`)

#### Living Workspace — Phase 1: Living Surface Foundation (PR `#21`)

- Add Living Surface with product tile grid and selection model (PR `#21`)
- Add product tiles with ambient status indicators (PR `#21`)
- Add intent bar: voice-first command surface with text fallback (PR `#21`)
- Add Context Spine icon navigation rail (PR `#21`)
- Add `WorkspaceProvider` React context for workspace state (PR `#21`)
- Add Vercel preview deployment configuration (PR `#21`)

#### Living Workspace — Phase 2: Changeset Materialization (PR `#22`)

- Add in-place diff overlays on product tiles (PR `#22`)
- Add changeset summary floating panel with operation count and risk assessment (PR `#22`)
- Add drafts view accessible from Context Spine (PR `#22`)
- Add contextual chips that prefill intent bar (PR `#22`)
- Add field-level diffs in changeset summary (PR `#22`)

#### Living Workspace — Phase 3: Inspector & Timeline (PR `#23`)

- Add inspector panel with inline field editing (PR `#23`)
- Add timeline view showing chronological activity history (PR `#23`)
- Add activity view with agent trace cards (PR `#23`)

### Fixes

- Fix product data views, chat history, and compact pipeline on mobile (PR `#9`)
- Fix card overflow and Quick Actions scrolling (PR `#13`)
- Fix mobile navigation: show full title and link to homepage (PR `#16`)
- Fix iOS zoom: enforce 16px minimum font-size on mobile inputs (PR `#17`)
- Fix inventory display, operation card overflow, voice delay and volume (PR `#18`)
- Fix Quick Actions "Run Action" not submitting prompt on mobile (PR `#19`)

### Content

- Add About page, Terms of Service, and Privacy Policy (PR `#14`)
- Add blog post: "Building Trust Surfaces for AI Agents" (PR `#14`)
- Add site-wide footer component (PR `#14`)

### Refactoring

- Migrate dashboard from single chat panel to three-panel layout (PR `#6`)
- Extract `RISK_META` to shared module `lib/risk-tier-config.ts` (PR `#15`)
- Add shared `TIER_CONFIG` module, draft cleanup logic, execution metadata enrichment (PR `#23`)

### Style

- Add content containment, premium surfaces, and adaptive spacing for desktop (PR `#10`)

### Docs

- Add Living Workspace design spec for post-chat UI paradigm (PR `#20`)

### Security

- Add execution-level guardrails on all Writer Agent write operations (PR `#12`)
- Add formula injection sanitization for Google Sheets cell values (PR `#12`)

## [0.1.0] — 2026-03-24

### Features

- Add Next.js 16 App Router project with TypeScript strict mode (initial)
- Add Auth0 v4 authentication: client singleton, proxy middleware, route handler (initial)
- Add Vercel AI SDK (`ai`, `@auth0/ai-vercel`) integration (initial)
- Add json-rules-engine for business rule evaluation (initial)
- Add Zod for runtime schema validation (initial)
- Add home page with login/logout UI (initial)
- Add shadcn/ui Button component (Base UI + CVA) (initial)
- Add Tailwind CSS v4 with CSS-based theme config (oklch colors, dark mode) (initial)
- Add Auth0 Token Vault → Google Sheets spike route (`/api/spike/token-vault`) (initial)
- Add Google Connected Accounts spike route (`/api/spike/connect-google`) for Token Vault account linking (initial)
- Add CIBA + Guardian spike route (`/api/spike/ciba`) for push notification approval flow (initial)
- Add policy engine (`lib/policy/`) with json-rules-engine: risk tier evaluation (Tier 0–3), 5 rules, typed `evaluatePolicy()` function (initial)
- Add Reader Agent (`lib/agents/reader.ts`) with Token Vault OBO delegation: `get_products`, `get_pricing`, `get_launch_schedule`, `get_launch_windows` tools (initial)
- Add `/api/reader` POST route: authenticated natural-language product queries via Reader Agent + Vercel AI SDK (initial)
- Add Change Set data model (`lib/changeset/types.ts`): ChangeSet, Operation, RiskSummary, ExecutionReceipt types (initial)
- Add Change Set builder (`lib/changeset/builder.ts`): per-operation policy evaluation, diff computation, rollback generation (initial)
- Add Orchestrator Agent (`lib/agents/orchestrator.ts`): 3-tool workflow (gather → analyze → build) for natural-language change set assembly (initial)
- Add `POST /api/orchestrator` route: authenticated change set assembly from natural-language prompts (initial)
- Add Writer Agent (`lib/agents/writer.ts`) with Token Vault OBO delegation: `update_price`, `set_promo_status` tools for Google Sheets writes (initial)
- Add CIBA approval module (`lib/changeset/approval.ts`): reusable CIBA + Guardian approval flow with dynamic binding messages from change sets (initial)
- Add Change Set executor (`lib/changeset/executor.ts`): full execution pipeline with CIBA approval, writer execution, verification read-back, and receipt generation (initial)
- Add `POST /api/orchestrator/execute` route: authenticated change set execution with CIBA approval and execution receipts (initial)
- Add Notifier Agent (`lib/agents/notifier.ts`) with Token Vault OBO delegation: `send_launch_notification` tool for Gmail API sends (initial)
- Add Notifier integration in executor pipeline: non-blocking email notification after verification, with delegation recorded in execution receipt (initial)
- Add Dashboard page (`/dashboard`) with auth gate and chat interface for interacting with agents (initial)
- Add chat client component with state machine: idle → loading → draft → executing → complete (initial)
- Add Change Set diff view components (`components/changeset/`): operation cards, risk badges, diff tables, risk summary, execution receipt display, collapsible rollback instructions (initial)
- Add shadcn/ui components: Card, Badge, Collapsible, Separator, Input (initial)
- Add Writer Agent tools: `update_inventory_flag` (inventory management) and `bulk_price_change` (batch price updates) (PR `#4`)
- Add rollback execution: `POST /api/orchestrator/rollback` route + `lib/changeset/rollback-builder.ts` for building reversal changesets (PR `#5`)
- Add rollback UI: execute button in receipt, `rolling_back` chat phase, spinner/disabled state separation (PR `#5`)
- Add read-only query support: Reader Agent responses rendered as formatted Markdown with GFM tables (initial)
- Add shadcn Table component (`components/ui/table.tsx`) for Markdown table rendering in chat (initial)
- Add agent badge component (`components/changeset/agent-badge.tsx`): color-coded by agent type (PR `#2`)
- Add autonomy badges, tool call chips, and context boundary indicators in delegation tree (PRs `#2`, `#3`)
- Add clickable risk badges expanding to full policy explanation (PR `#2`)
- Add `react-markdown` and `remark-gfm` dependencies for Markdown rendering (initial)

### Fixes

- Fix `@auth0/ai-vercel` dependency version and peer property (initial)
- Fix Button hover variant styling (initial)
- Fix `.gitignore` to exclude `.env*.local` files (initial)
- Fix "No AI context found" error by adding `setAIContext()` call in token-vault route (initial)
- Fix Connected Accounts flow: login with `/me/` audience to get JWT with `create:me:connected_accounts` scope (initial)
- Harden rollback flow: JSON parse guard, phase guard, stable IDs, initiator propagation (PR `#5`)
- Separate rollback spinner from disabled state across operation cards (PR `#5`)

### Refactoring

- Migrate `middleware.ts` to `proxy.ts` for Auth0 middleware pattern (initial)
- Move `shadcn` to devDependencies (initial)
- Defer Auth0AI initialization to request time (fixes Vercel build) (initial)
- Expand Auth0Client to request `offline_access` scope and enable Connected Accounts endpoint (initial)
- Expand Orchestrator action enum: add `update_inventory_flag`, `bulk_price_change` (PR `#4`)
- Add `rolling_back` phase to chat state machine (PR `#5`)
- Add `readResult` and `rollbackDraftId` fields to Chat Message type (PR `#5`)

### Chores

- Add quality gates: `npm run gates` runs lint + typecheck + build (initial)
- Add CI workflow with GitHub Actions (initial)
- Add changelog enforcement CI check (initial)
- Add pre-commit hooks via Husky (security scanning, lint) (initial)
- Add version floor enforcement for CVE protection (`config/version-floors.json`) (initial)
- Add security scanning script (`scripts/security-check.sh`) (initial)
- Add `.env.example` with placeholder credentials (initial)
- Add `llms.txt` for LLM-friendly project summary (PR `#3`)

### Docs

- Add project docs: CLAUDE.md, AGENTS.md, CONTRIBUTING.md (initial)

### Security

- Harden token-vault route: scope validation, error codes, environment gate (initial)
- Require own credentials for Google OAuth connection (not Auth0 dev keys) for Token Vault (initial)
