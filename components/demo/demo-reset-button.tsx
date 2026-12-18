"use client";

import { RotateCcwIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useLayout } from "@/components/dashboard/layout-shell";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import { cn } from "@/lib/utils";

/**
 * Demo only: restores the starting catalog and clears the demo timeline,
 * drafts and chats, so a visitor can start the walkthrough over.
 */
export function DemoResetButton({ className }: { className?: string }) {
  const { isDemo, resetChat } = useLayout();
  const { resetDemoSession, phase, rollingBackId, chatActivityPhase } = useWorkspace();
  if (!isDemo) return null;

  const busy =
    phase === "executing" ||
    rollingBackId !== null ||
    chatActivityPhase === "loading" ||
    chatActivityPhase === "executing" ||
    chatActivityPhase === "rolling_back";

  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn("min-h-[44px] gap-1.5 px-2 text-muted-foreground", className)}
      disabled={busy}
      title="Restore the starting catalog and clear this demo session"
      aria-label="Reset demo"
      onClick={() => {
        resetDemoSession();
        resetChat();
        toast.success("Demo reset. The catalog is back to its starting prices.");
      }}
    >
      <RotateCcwIcon className="size-4" />
      <span className="hidden text-sm lg:inline">Reset demo</span>
    </Button>
  );
}
