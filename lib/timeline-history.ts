/**
 * Timeline history persistence via localStorage.
 *
 * Exposes a useSyncExternalStore-compatible API so consumers avoid
 * hydration mismatches (server snapshot returns [], client lazily loads).
 *
 * The signed-in dashboard and the public demo keep separate timelines, so
 * resetting the demo never touches live history and demo entries never
 * appear on the live dashboard. The demo timeline is also the source of
 * truth for the demo catalog: products are the seed with every entry's
 * writes replayed in order (see replayTimeline in workspace-provider).
 */

import { z } from "zod/v4";
import type { ChangeSet } from "@/lib/changeset/types";

// ── Types ────────────────────────────────────────────────────────────

export interface TimelineEntry {
  changeset: ChangeSet;
  completedAt: string;
}

export interface TimelineStore {
  subscribe: (callback: () => void) => () => void;
  getSnapshot: () => TimelineEntry[];
  getServerSnapshot: () => TimelineEntry[];
  append: (entry: TimelineEntry) => void;
  /** Replace the changeset of every entry with this id. */
  update: (id: string, fn: (cs: ChangeSet) => ChangeSet) => void;
  clear: () => void;
}

// ── Constants ────────────────────────────────────────────────────────

const LIVE_STORAGE_KEY = "commerce-changeset-timeline";
const DEMO_STORAGE_KEY = "commerce-changeset-demo-timeline";
const MAX_ENTRIES = 100;
const EMPTY: TimelineEntry[] = [];

// ── Validation ───────────────────────────────────────────────────────

const TimelineEntrySchema = z.object({
  changeset: z.object({
    id: z.string(),
    originalPrompt: z.string(),
    status: z.string(),
    operations: z.array(z.record(z.string(), z.unknown())),
  }).passthrough(),
  completedAt: z.string(),
});

// ── Internal helpers ─────────────────────────────────────────────────

export function cappedAppend(prev: TimelineEntry[], entry: TimelineEntry): TimelineEntry[] {
  const next = [...prev, entry];
  return next.length > MAX_ENTRIES ? next.slice(-MAX_ENTRIES) : next;
}

function loadFromStorage(key: string): TimelineEntry[] {
  if (typeof window === "undefined") return EMPTY;
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(raw)) return EMPTY;
    return raw.filter(
      (entry: unknown) => TimelineEntrySchema.safeParse(entry).success,
    ) as TimelineEntry[];
  } catch {
    return EMPTY;
  }
}

function persistToStorage(key: string, entries: TimelineEntry[]): void {
  if (typeof window === "undefined") return;
  try {
    if (entries.length === 0) {
      localStorage.removeItem(key);
      return;
    }
    localStorage.setItem(key, JSON.stringify(entries.slice(-MAX_ENTRIES)));
  } catch (err) {
    console.error("[timeline-history] persist failed:", err);
  }
}

// ── Store (useSyncExternalStore-compatible) ──────────────────────────

export function createTimelineStore(key: string): TimelineStore {
  let cache: TimelineEntry[] | null = null;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const cb of listeners) cb();
  };
  const getSnapshot = () => {
    if (cache === null) cache = loadFromStorage(key);
    return cache;
  };
  const commit = (next: TimelineEntry[]) => {
    cache = next;
    persistToStorage(key, next);
    notify();
  };

  // Cross-tab sync
  if (typeof window !== "undefined") {
    window.addEventListener("storage", (e: StorageEvent) => {
      if (e.key !== key && e.key !== null) return;
      cache = e.newValue === null && e.key === key ? EMPTY : loadFromStorage(key);
      notify();
    });
  }

  return {
    subscribe(callback) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    getSnapshot,
    getServerSnapshot: () => EMPTY,
    append: (entry) => commit(cappedAppend(getSnapshot(), entry)),
    update(id, fn) {
      const prev = getSnapshot();
      if (!prev.some((e) => e.changeset.id === id)) return;
      commit(prev.map((e) => (e.changeset.id === id ? { ...e, changeset: fn(e.changeset) } : e)));
    },
    clear: () => commit(EMPTY),
  };
}

export const liveTimeline = createTimelineStore(LIVE_STORAGE_KEY);
export const demoTimeline = createTimelineStore(DEMO_STORAGE_KEY);

/** Subscribe to live timeline changes. Returns an unsubscribe function. */
export const subscribeTimeline = liveTimeline.subscribe;
/** Client snapshot of the live timeline, lazily loaded from localStorage. */
export const getTimelineSnapshot = liveTimeline.getSnapshot;
/** Server snapshot — always returns empty (avoids hydration mismatch). */
export const getTimelineServerSnapshot = liveTimeline.getServerSnapshot;
/** Append an entry to the live timeline. */
export const appendTimelineEntry = liveTimeline.append;

/**
 * Record an executed changeset. A fully applied reversal also marks its
 * original as rolled back, so it cannot be rolled back again.
 */
export function recordExecution(store: TimelineStore, cs: ChangeSet, completedAt = new Date().toISOString()): void {
  store.append({ changeset: cs, completedAt });
  if (cs.rollbackOf && cs.status === "completed") {
    store.update(cs.rollbackOf, (original) => ({ ...original, status: "rolled_back" }));
  }
}

// ── Session stats ───────────────────────────────────────────────────

export interface SessionStats {
  changesets: number;
  operations: number;
  failures: number;
}

/**
 * Status bar counts. `since` limits them to entries completed at or after
 * that ISO time (the signed-in dashboard counts from page mount). Pass
 * `null` to count every entry: the demo timeline is itself the session,
 * survives reloads and is cleared by Reset demo.
 */
export function sessionStats(entries: readonly TimelineEntry[], since: string | null): SessionStats {
  let changesets = 0;
  let operations = 0;
  let failures = 0;
  for (const entry of entries) {
    if (since !== null && entry.completedAt < since) continue;
    changesets += 1;
    operations += entry.changeset.operations.length;
    if (entry.changeset.status === "partial_failure") failures += 1;
  }
  return { changesets, operations, failures };
}

// ── Rollback rules ──────────────────────────────────────────────────

/** True when at least one writer operation is reported as successful. */
export function hasAppliedWrites(cs: ChangeSet): boolean {
  const results = Array.isArray(cs.execution?.results) ? cs.execution.results : [];
  const succeeded = new Set(results.filter((r) => r.status === "success").map((r) => r.operationId));
  return cs.operations.some((op) => op.agent === "writer" && succeeded.has(op.id));
}

function isAppliedOriginal(cs: ChangeSet): boolean {
  return !cs.rollbackOf &&
    (cs.status === "completed" || cs.status === "partial_failure") &&
    hasAppliedWrites(cs);
}

/**
 * The only changeset that may be rolled back: the most recent one whose
 * writes are still applied. Rolling back newest first means each reversal
 * restores exactly the values its original replaced. Reversals and
 * rolled-back changesets cancel out and are skipped; reads have no writes.
 */
export function latestRollbackTarget(entries: readonly TimelineEntry[]): ChangeSet | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const cs = entries[i].changeset;
    if (isAppliedOriginal(cs)) return cs;
  }
  return null;
}

export type RollbackBlock =
  | "not_found"
  | "is_rollback"
  | "already_rolled_back"
  | "no_writes"
  | "newer_changes";

export type RollbackEligibility = { ok: true } | { ok: false; reason: RollbackBlock };

export function rollbackEligibility(
  entries: readonly TimelineEntry[],
  id: string,
): RollbackEligibility {
  const entry = entries.find((e) => e.changeset.id === id);
  if (!entry) return { ok: false, reason: "not_found" };
  const cs = entry.changeset;
  if (cs.rollbackOf) return { ok: false, reason: "is_rollback" };
  if (cs.status === "rolled_back") return { ok: false, reason: "already_rolled_back" };
  if (!isAppliedOriginal(cs)) return { ok: false, reason: "no_writes" };
  if (latestRollbackTarget(entries)?.id !== id) return { ok: false, reason: "newer_changes" };
  return { ok: true };
}

/** Short user-facing explanation for a disabled rollback. */
export const ROLLBACK_BLOCK_HINT: Record<RollbackBlock, string> = {
  not_found: "Not part of this demo session",
  is_rollback: "Rollbacks cannot be rolled back",
  already_rolled_back: "Already rolled back",
  no_writes: "No applied writes to roll back",
  newer_changes: "Roll back newer changes first",
};
