"use client";

import { useState, useMemo } from "react";
import {
  ClockIcon,
  CheckCircleIcon,
  XCircleIcon,
  CircleDotIcon,
  ChevronRightIcon,
  RotateCcwIcon,
  TagIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useLayout } from "@/components/dashboard/layout-shell";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { RiskTier } from "@/lib/policy/types";
import { TIER_CONFIG } from "@/lib/risk-tier-config";
import type { ChangeSet, ChangeSetStatus, OperationDiff } from "@/lib/changeset/types";
import {
  rollbackEligibility,
  ROLLBACK_BLOCK_HINT,
  type RollbackEligibility,
} from "@/lib/timeline-history";
import { useWorkspace, type TimelineEntry } from "./workspace-provider";

// ── Rollback control ───────────────────────────────────────────────

interface RollbackControl {
  /** Whether this entry offers rollback at all (an applied write changeset). */
  shown: boolean;
  eligibility: RollbackEligibility;
  busy: boolean;
  rollingBack: boolean;
  onRollback: () => void;
}

function useTimelineRollback(entries: TimelineEntry[]) {
  const { isDemo } = useLayout();
  const { rollbackChangeset, rollingBackId, changesetHistory, phase } = useWorkspace();

  const run = async (cs: ChangeSet) => {
    try {
      const outcome = await rollbackChangeset(cs);
      if (outcome.status === "denied") {
        toast.warning("Rollback approval was denied. No changes were made.");
      } else if (outcome.status === "completed") {
        toast.success(`Rolled back "${cs.originalPrompt}"`);
      } else {
        toast.warning(`Rollback finished with status: ${outcome.status}`);
      }
    } catch (err) {
      toast.error(`Rollback failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (cs: ChangeSet): RollbackControl => {
    const eligibility = rollbackEligibility(changesetHistory, cs.id);
    const offered =
      eligibility.ok ||
      eligibility.reason === "newer_changes" ||
      eligibility.reason === "already_rolled_back";
    return {
      // Rollback from the timeline is a demo feature; entries still in the
      // draft list (not yet in history) never offer it.
      shown: isDemo && offered && entries.some((e) => e.changeset.id === cs.id && e.completedAt),
      eligibility,
      busy: rollingBackId !== null || phase === "executing" || phase === "preview",
      rollingBack: rollingBackId === cs.id,
      onRollback: () => void run(cs),
    };
  };
}

function statusLabel(cs: ChangeSet): string {
  if (cs.status === "rolled_back") return "Rolled back";
  return cs.status.replace(/_/g, " ");
}

function RollbackButton({ control, compact }: { control: RollbackControl; compact?: boolean }) {
  const { eligibility, busy, rollingBack, onRollback } = control;
  if (!eligibility.ok && eligibility.reason === "already_rolled_back") return null;
  return (
    <Button
      variant={eligibility.ok ? "destructive" : "outline"}
      size="sm"
      className={cn("shrink-0", compact ? "h-8" : "min-h-[36px]")}
      disabled={!eligibility.ok || busy}
      onClick={onRollback}
      aria-label={compact ? "Roll back this change" : undefined}
    >
      {rollingBack ? (
        <>
          <span className="mr-1.5 inline-block size-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
          Rolling back&hellip;
        </>
      ) : (
        <>
          <RotateCcwIcon className="mr-1 size-3.5" />
          Roll back
        </>
      )}
    </Button>
  );
}

// ── Component ──────────────────────────────────────────────────────

export function TimelineView() {
  const { draftChangeset, phase, changesetHistory } = useWorkspace();
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);

  // Build the full list: provider history + current draft (if any)
  const entries = useMemo(() => {
    const all: TimelineEntry[] = [...changesetHistory];
    if (draftChangeset && phase !== "idle" && phase !== "complete") {
      // Derive changeset status from workspace phase so UI indicators update
      const derivedStatus: ChangeSetStatus =
        phase === "executing"
          ? "executing"
          : phase === "error"
            ? "partial_failure"
            : draftChangeset.status;
      all.push({
        changeset: { ...draftChangeset, status: derivedStatus },
        completedAt: "",
      });
    }
    return all;
  }, [changesetHistory, draftChangeset, phase]);

  // Derive the selected entry from the current entries list (always fresh)
  const selectedEntry = useMemo(
    () => entries.find((e) => e.changeset.id === selectedEntryId) ?? null,
    [entries, selectedEntryId],
  );
  const rollbackFor = useTimelineRollback(entries);
  const { isDemo } = useLayout();

  const isEmpty = entries.length === 0;

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      {/* Header */}
      <div className="border-b px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2">
          <ClockIcon className="size-4 text-muted-foreground" />
          <h2 className="text-sm font-semibold">Timeline</h2>
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Changeset history for this session
          {isDemo && ". Changes roll back newest first."}
        </p>
      </div>

      {isEmpty ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <ClockIcon className="size-10 text-muted-foreground/30" />
          <div>
            <p className="text-sm font-medium text-muted-foreground">
              No changeset history yet
            </p>
            <p className="mt-1 max-w-xs text-xs text-muted-foreground/70">
              Executed changesets will appear here as a timeline. Use the
              workspace to create and execute changes.
            </p>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Timeline list */}
          <ScrollArea className="border-b md:w-80 md:border-b-0 md:border-r">
            <div className="p-3 space-y-1">
              {entries.map((entry, i) => {
                const cs = entry.changeset;
                const isCompleted = cs.status === "completed";
                const isError = cs.status === "partial_failure";
                const isRolledBack = cs.status === "rolled_back";
                const rollback = rollbackFor(cs);
                const showRowRollback = rollback.shown && rollback.eligibility.ok;
                const isDraft =
                  cs.status === "draft" ||
                  cs.status === "pending_approval" ||
                  cs.status === "executing";
                const isSelected = selectedEntryId === cs.id;

                const tierConfig = TIER_CONFIG[
                  cs.riskSummary?.maxTier ?? RiskTier.READ
                ] ?? {
                  label: "Unknown",
                  className: "bg-muted text-muted-foreground",
                };

                return (
                  <div
                    key={`${cs.id}-${i}`}
                    className={cn(
                      "flex items-start gap-1 rounded-lg transition-colors",
                      isSelected ? "bg-accent" : "hover:bg-muted/50",
                    )}
                  >
                  <button
                    type="button"
                    onClick={() => setSelectedEntryId(cs.id)}
                    className="flex min-h-[44px] min-w-0 flex-1 items-start gap-3 rounded-lg px-3 py-2.5 text-left"
                  >
                    {/* Status icon */}
                    <div className="mt-0.5 shrink-0">
                      {isRolledBack ? (
                        <RotateCcwIcon className="size-4 text-muted-foreground" />
                      ) : isCompleted ? (
                        <CheckCircleIcon className="size-4 text-emerald-500" />
                      ) : isError ? (
                        <XCircleIcon className="size-4 text-red-500" />
                      ) : (
                        <CircleDotIcon className="size-4 text-amber-500 animate-pulse" />
                      )}
                    </div>

                    {/* Content */}
                    <div className="min-w-0 flex-1">
                      <p
                        className={cn(
                          "text-xs font-medium leading-tight line-clamp-2 break-words",
                          isRolledBack && "text-muted-foreground line-through",
                        )}
                      >
                        &ldquo;{cs.originalPrompt}&rdquo;
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                        <span>
                          {cs.operations.length} op
                          {cs.operations.length !== 1 ? "s" : ""}
                        </span>
                        <span>&middot;</span>
                        <span
                          className={cn(
                            "inline-flex items-center rounded-full px-1.5 py-0 font-medium",
                            tierConfig.className,
                          )}
                        >
                          {tierConfig.label}
                        </span>
                        {entry.completedAt && (
                          <>
                            <span>&middot;</span>
                            <span>
                              {new Date(entry.completedAt).toLocaleTimeString(
                                [],
                                { hour: "2-digit", minute: "2-digit" },
                              )}
                            </span>
                          </>
                        )}
                        {isDraft && (
                          <Badge
                            variant="secondary"
                            className="ml-auto text-[9px] px-1 py-0"
                          >
                            {cs.status === "executing"
                              ? "Executing"
                              : "Draft"}
                          </Badge>
                        )}
                        {isRolledBack && (
                          <Badge variant="outline" className="text-[9px] px-1 py-0">
                            Rolled back
                          </Badge>
                        )}
                        {cs.rollbackOf && (
                          <Badge variant="secondary" className="text-[9px] px-1 py-0">
                            Rollback
                          </Badge>
                        )}
                      </div>
                    </div>

                    {!showRowRollback && (
                      <ChevronRightIcon className="mt-1 size-3.5 shrink-0 text-muted-foreground/50" />
                    )}
                  </button>
                  {showRowRollback && (
                    <div className="py-2 pr-2">
                      <RollbackButton control={rollback} compact />
                    </div>
                  )}
                  </div>
                );
              })}
            </div>
          </ScrollArea>

          {/* Detail panel */}
          <div className="flex-1 overflow-auto">
            {selectedEntry ? (
              <TimelineDetail entry={selectedEntry} rollback={rollbackFor(selectedEntry.changeset)} />
            ) : (
              <div className="flex h-full items-center justify-center p-8 text-center">
                <p className="text-xs text-muted-foreground">
                  Select an entry to view details
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Detail view ────────────────────────────────────────────────────

function TimelineDetail({ entry, rollback }: { entry: TimelineEntry; rollback: RollbackControl }) {
  const cs = entry.changeset;
  const hint = !rollback.eligibility.ok && rollback.eligibility.reason === "newer_changes"
    ? ROLLBACK_BLOCK_HINT.newer_changes
    : null;

  return (
    <ScrollArea className="h-full">
      <div className="space-y-4 p-4 sm:p-6">
        {/* Header */}
        <div>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="min-w-0 break-all text-xs text-muted-foreground font-mono">
              {cs.id}
            </p>
            {rollback.shown && <RollbackButton control={rollback} />}
          </div>
          {hint && (
            <p className="mt-1 text-right text-xs text-muted-foreground">{hint}</p>
          )}
          <p className="mt-1 text-sm font-medium break-words">
            &ldquo;{cs.originalPrompt}&rdquo;
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Badge variant="secondary" className="text-[10px] capitalize">
              {statusLabel(cs)}
            </Badge>
            {cs.rollbackOf && (
              <span>
                Reverses <code className="font-mono">{cs.rollbackOf.slice(0, 8)}</code>
              </span>
            )}
            {entry.completedAt && (
              <span>
                {new Date(entry.completedAt).toLocaleString()}
              </span>
            )}
            <span>
              {cs.operations.length} operation
              {cs.operations.length !== 1 ? "s" : ""}
            </span>
          </div>
        </div>

        <Separator />

        {/* Operations */}
        <div>
          <p className="mb-2 text-xs font-medium text-muted-foreground">
            Operations
          </p>
          <div className="space-y-2">
            {cs.operations.map((op) => {
              const tierCfg = TIER_CONFIG[op.tier] ?? {
                label: `Tier ${op.tier}`,
                className: "bg-muted text-muted-foreground",
              };
              return (
                <div
                  key={op.id}
                  className="rounded-lg border p-3 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-xs font-semibold">
                        {op.action}
                      </span>
                      <span className="min-w-0 break-words text-xs text-muted-foreground font-mono">
                        {op.target}
                      </span>
                    </div>
                    <span
                      className={cn(
                        "inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                        tierCfg.className,
                      )}
                    >
                      {tierCfg.label}
                    </span>
                  </div>

                  {/* Diffs */}
                  {Array.isArray(op.diff) && op.diff.length > 0 && (
                    <div className="space-y-1">
                      {op.diff.map((d: OperationDiff, i: number) => (
                        <div
                          key={i}
                          className="flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="font-medium text-muted-foreground">
                            {d.field}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <span className="text-red-600 line-through dark:text-red-400">
                              {displayValue(d.before)}
                            </span>
                            <TagIcon className="size-3 text-muted-foreground" />
                            <span className="text-emerald-600 dark:text-emerald-400">
                              {displayValue(d.after)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Execution receipt */}
        {cs.execution?.receipt && (
          <>
            <Separator />
            <div>
              <p className="mb-2 text-xs font-medium text-muted-foreground">
                Execution Receipt
              </p>
              <div className="rounded-md bg-muted/50 p-3 text-[11px] space-y-1">
                <p>
                  <span className="font-medium">Executed by:</span>{" "}
                  {cs.execution.receipt.executedBy}
                </p>
                <p>
                  <span className="font-medium">At:</span>{" "}
                  {new Date(cs.execution.receipt.executedAt).toLocaleString()}
                </p>
                {cs.execution.receipt.verification && (
                  <p>
                    <span className="font-medium">Checks:</span>{" "}
                    {cs.execution.receipt.verification.checksPassed}/
                    {cs.execution.receipt.verification.checksRun} passed
                  </p>
                )}
                <p className="break-all">
                  <span className="font-medium">Audit hash:</span>{" "}
                  <code className="font-mono text-[10px]">
                    {cs.execution.receipt.auditHash}
                  </code>
                </p>
              </div>
            </div>
          </>
        )}
      </div>
    </ScrollArea>
  );
}

/** Diff cell for display: a blank value (e.g. no promo price) reads as "none". */
function displayValue(value: OperationDiff["before"]): string {
  const text = String(value);
  return text.trim() === "" ? "none" : text;
}
