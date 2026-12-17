import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Changelog | Commerce Changeset",
  description:
    "Development timeline for Commerce Changeset — built in 8 days for the Auth0 Authorized to Act hackathon.",
};

interface ChangelogEntry {
  date: string;
  title: string;
  items: string[];
}

const entries: ChangelogEntry[] = [
  {
    date: "Dec 16",
    title: "December Upgrade",
    items: [
      "Reader and Orchestrator agents moved to Claude Sonnet 5.5; demo classifier moved to Claude Haiku 5.5",
      "Security patches: Next.js 16.4.5 for the November advisories, then 16.5.2; patched zod for Auth0 AI; npm audit now clean",
      "Dependency upgrades: React 19.3, Google GenAI SDK 3, Lucide 1, Vitest 5, TypeScript 6",
      "Fixed a $NaN price on the Classic Runner tile after submitting a discount",
      "Evaluated Gemini Live 1 for voice; staying on Gemini 3.1 Flash Live until it can be verified in a live session",
    ],
  },
  {
    date: "Aug 3",
    title: "Model Refresh & Release Hygiene",
    items: [
      "Reader and Orchestrator agents moved to Claude Sonnet 5; model IDs centralized and env-overridable in lib/agents/models.ts",
      "Turn Review gated behind demo mode — it renders a fixed synthetic scenario and was previously visible to every user",
      "Voice token endpoint no longer mints a sidecar credential while the sidecar session is disabled",
      "Version-floor CVE check moved into the verify gate so it runs in CI, not just pre-commit",
      "Dependency bumps: Next.js 16.2.12, React 19.2.8; Dependabot split so major upgrades land as separate PRs",
    ],
  },
  {
    date: "Jun 10",
    title: "Demo Safety Boundaries",
    items: [
      "CIBA gating and audit-trail claims scoped to this implementation rather than stated absolutely",
      "Voice stress/fatigue signals relabeled as synthetic demo values",
      "Explicit statement that the demo does not infer medical, biometric, or psychological state",
      "Synthetic Turn Review board for comparing operator move choices",
    ],
  },
  {
    date: "Apr 6",
    title: "Release 0.2.1",
    items: [
      "Production Google account connection endpoint at /api/auth/connect-google",
      "Voice 1007 disconnect fixed by using sendRealtimeInput for the greeting",
      "Input bar and chat button height/padding fixes across desktop and mobile",
    ],
  },
  {
    date: "Apr 5",
    title: "Polish & Documentation",
    items: [
      "Fix taskbar padding and pipeline line alignment",
      "Production Portability section added to README",
      "Sync mock data with Google Sheet (STR-013 image, L005–L008 launches)",
      "Hackathon reference corrections across site",
      "README What's Next and screenshot placeholder updates",
    ],
  },
  {
    date: "Apr 4",
    title: "Testing & Error Handling",
    items: [
      "Policy engine unit tests with vitest (boundary thresholds for bulk-write and price-change)",
      "Shared apiError() helper standardizing API error responses",
      "Distinct CIBA denial handling across executor, UI, and demo",
      "Password-gated judges login with HMAC-signed tokens",
      "Enriched demo data exercising all agent tools and proactive checks",
      '"What Is Real vs. Simulated" README documentation',
    ],
  },
  {
    date: "Apr 3",
    title: "Submission Hardening",
    items: [
      "Reader Agent OAuth scope narrowed to spreadsheets.readonly (per-agent isolation)",
      "README restructured for Devpost submission format",
      "About page: OAuth scope badges per agent (Reader read-only, Writer read-write, Notifier send-only)",
      "Blog post updated: per-agent scope isolation moved from future work to accomplishment",
      "Inventory display fix and demo step delays for sequential execution feel",
    ],
  },
  {
    date: "Apr 1–2",
    title: "Demo Mode & Homepage Redesign",
    items: [
      "Demo mode with mock Auth0 login and 4 complete scenarios (discount, bulk, read-only, rollback)",
      "Homepage redesign: demo-focused dark landing with animated pipeline",
      "Mobile dashboard CTAs with long-press product actions and FAB for bulk actions",
      "Product image support via Vercel Blob URLs in Google Sheet",
      "Persistent voice agent across view navigation with prismatic mic glow",
      "Token Vault visibility with demo phase annotations",
      "Architecture diagram (static SVG + React component)",
    ],
  },
  {
    date: "Mar 29",
    title: "Content & Polish",
    items: [
      "Quick Actions card overflow and scrolling fixes",
      "Accessibility refinements (aria-hidden, stable keys, filter input)",
      "Create product action with execution-level guardrails and formula injection sanitization",
      "Content pages: blog, about, changelog, privacy, terms",
      "Site-wide footer component",
    ],
  },
  {
    date: "Mar 28",
    title: "Desktop UI Elevation",
    items: [
      "Content containment and premium surface treatments",
      "Adaptive spacing and shadow token refinements",
      "Card CVA variant fixes and px-safe conflict resolution",
    ],
  },
  {
    date: "Mar 27",
    title: "Mobile & Session Management",
    items: [
      "iOS Safari and Liquid Glass optimization",
      "Compact pipeline UI for mobile viewports",
      "Chat history with session persistence and auto-save",
      "Draft rehydration and loading guards",
      "Reduced-motion support and zoom accessibility",
    ],
  },
  {
    date: "Mar 26",
    title: "Voice Integration & Dashboard Modernization",
    items: [
      "Gemini Live dual-model voice integration (conversational + affective sidecar)",
      "AudioWorklet for real-time audio processing",
      "Pattern detection and Google Sheets voice session persistence",
      "Three-panel dashboard layout with dark mode and toasts",
      "Workflow pipeline stepper and CIBA approval gate UI",
      "Agent theater, intent cards, and delegation graph visualization",
      "Quick Actions sidebar with 2027-style agent workflow panel",
    ],
  },
  {
    date: "Mar 24–25",
    title: "Rollback & Read-Only Queries",
    items: [
      "Rollback changeset builder — invert diffs, recompute risk, reverse operations",
      "Rollback execution button with phase guards and stable IDs",
      "Read-only query support with formatted markdown results",
      "Autonomy badges, tool call chips, and context boundary indicators",
      "Orchestrator decomposition prompt improvements",
    ],
  },
  {
    date: "Mar 23",
    title: "Core Agent Pipeline",
    items: [
      "Token Vault spike — Google Sheets integration via OBO delegation",
      "Connected Accounts flow for Google OAuth linking",
      "CIBA + Guardian spike — push notification approval flow",
      "Reader Agent with 4 read-only Google Sheets tools",
      "Policy engine with json-rules-engine (7 risk evaluation rules)",
      "Orchestrator Agent — gather, analyze, build changeset pipeline",
      "Writer Agent — deterministic execution against Google Sheets",
      "CIBA approval flow with dynamic binding messages and sanitization",
      "Notifier Agent — Gmail execution summaries and audit receipts via Token Vault",
      "Dashboard page with chat interface",
      "Changeset display components (operation cards, risk badges, diff views)",
    ],
  },
  {
    date: "Mar 22",
    title: "Project Foundation",
    items: [
      "Next.js 16 App Router with React 19 and TypeScript strict mode",
      "Auth0 v4 integration with middleware-based proxy pattern",
      "Tailwind CSS v4 with oklch color system and glass morphism effects",
      "shadcn/ui + Base UI component scaffolding",
      "CI workflow, pre-commit hooks, and quality gates (lint + typecheck + build)",
      "Version floor checks and security scanning",
    ],
  },
];

export default function ChangelogPage() {
  return (
    <div className="mx-auto max-w-3xl px-6 py-12 sm:py-16">
      <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">
        Changelog
      </h1>
      <p className="mt-2 text-lg text-muted-foreground">
        Built in 8 days for the{" "}
        <a href="https://authorizedtoact.devpost.com/" target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-foreground">Authorized to Act: Auth0 for AI Agents</a>{" "}
        hackathon.
      </p>

      <div className="mt-12 space-y-10">
        {entries.map((entry) => (
          <div key={`${entry.date}-${entry.title}`} className="flex gap-6">
            <div className="w-20 shrink-0 pt-1 text-sm font-medium text-muted-foreground">
              {entry.date}
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold">{entry.title}</h2>
              <ul className="mt-2 space-y-1.5 text-sm leading-relaxed text-muted-foreground">
                {entry.items.map((item) => (
                  <li key={item} className="flex gap-2">
                    <span
                      aria-hidden="true"
                      className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground/40"
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
