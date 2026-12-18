"use client";

import { RotateCcwIcon } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import type { Operation, ChangeSetStatus } from "@/lib/changeset/types";

interface RollbackSectionProps {
  operations: Operation[];
  changeSetStatus?: ChangeSetStatus;
  isRollback?: boolean;
  onRollback?: () => void;
  /** True only on the card actively being rolled back — controls spinner. */
  isRollingBack?: boolean;
  /** True during any busy phase — disables button on all cards. */
  disabled?: boolean;
  /** When set, the rollback button is disabled and this hint explains why. */
  blockedReason?: string;
}

export function RollbackSection({
  operations,
  changeSetStatus,
  isRollback,
  onRollback,
  isRollingBack,
  disabled,
  blockedReason,
}: RollbackSectionProps) {
  const writerOps = operations.filter((op) => op.agent === "writer");
  if (writerOps.length === 0) return null;

  const canRollback =
    onRollback &&
    !isRollback &&
    (changeSetStatus === "completed" || changeSetStatus === "partial_failure");

  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Rollback</CardTitle>
          {canRollback && (
            <Button
              variant="destructive"
              size="sm"
              onClick={onRollback}
              disabled={isRollingBack || disabled || !!blockedReason}
            >
              {isRollingBack ? (
                <>
                  <span className="mr-2 inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
                  Rolling back&hellip;
                </>
              ) : (
                <>
                  <RotateCcwIcon className="mr-1.5 size-3.5" />
                  Roll back
                </>
              )}
            </Button>
          )}
          {changeSetStatus === "rolled_back" && (
            <span className="text-xs text-muted-foreground">This change was rolled back.</span>
          )}
        </div>
        {canRollback && blockedReason && !isRollingBack && (
          <p className="text-xs text-muted-foreground">{blockedReason}</p>
        )}
      </CardHeader>
      <Collapsible>
        <CardContent className="space-y-2">
          <CollapsibleTrigger className="text-xs text-muted-foreground underline-offset-4 hover:underline">
            Show rollback instructions
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-2">
            {writerOps.map((op) => (
              <div
                key={op.id}
                className="break-all rounded-md bg-muted/50 p-2 text-xs font-mono"
              >
                <span className="font-medium">{op.rollback.action}</span>
                <span className="text-muted-foreground">
                  ({JSON.stringify(op.rollback.params)})
                </span>
              </div>
            ))}
          </CollapsibleContent>
        </CardContent>
      </Collapsible>
    </Card>
  );
}
