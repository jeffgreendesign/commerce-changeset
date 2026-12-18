"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { BookOpenIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Workspace } from "./workspace";
import { LayoutShell, useLayout, isWorkspaceView } from "@/components/dashboard/layout-shell";
import { WorkspaceProvider } from "@/components/workspace/workspace-provider";
import { StatusBarProvider, StatusBarContent } from "@/components/dashboard/status-bar";
import { ThemeToggle } from "@/components/dashboard/theme-toggle";
import { ChatHistoryPanel } from "@/components/dashboard/chat-history-panel";
import { QuickActionsPanel } from "@/components/dashboard/quick-actions-panel";
import { DemoAnnotationProvider } from "@/components/demo/demo-annotation-provider";
import { DemoAnnotationToggle } from "@/components/demo/demo-annotation-toggle";
import { DemoResetButton } from "@/components/demo/demo-reset-button";
import { VoiceProvider } from "@/components/dashboard/voice-provider";
import { VoiceIndicator } from "@/components/dashboard/voice-indicator";
import { DEMO_TURN_REVIEW } from "@/lib/turn-review/demo-turn";
import { TurnReviewBoard } from "@/components/turn-review/turn-review-board";
import type { ActiveView } from "@/lib/navigation-types";

// Keep chat's Markdown renderer and command palette off the workspace path.
const Chat = dynamic(() => import("./chat").then((mod) => mod.Chat), {
  loading: () => (
    <p role="status" className="p-4 text-sm text-muted-foreground">
      Loading chat…
    </p>
  ),
});

// ── Inner content that has access to layout context ──────────────────

function DashboardContent({ userName }: { userName: string }) {
  const { activeChatId, startNewChat, loadChat, activeView } = useLayout();

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      {/* Global header — elevated glass with integrated status bar */}
      <header className="glass-elevated sticky top-0 z-30 flex flex-col border-b pt-safe">
        {/* Row 1: Nav */}
        <div className="flex items-center justify-between py-2.5 pl-4 pr-2 sm:pr-4 md:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-1 sm:gap-2">
            {/* Spacer on mobile for hamburger offset */}
            <div className="w-12 md:hidden" />
            <h1 className="min-w-0 truncate text-xs font-semibold tracking-tighter whitespace-nowrap sm:text-lg sm:tracking-tight">
              <Link href="/" className="hover:text-foreground">
                Commerce Changeset
              </Link>
            </h1>
          </div>
          <div className="flex shrink-0 items-center text-sm sm:gap-2">
            <VoiceIndicator />
            {/* New Chat button — mobile accessible */}
            <Button
              variant="ghost"
              size="icon"
              className="min-h-[44px] min-w-[44px] md:hidden"
              onClick={startNewChat}
              aria-label="New chat"
            >
              <PlusIcon className="size-5" />
            </Button>
            <Link
              href="/blog"
              className="hidden items-center gap-1 text-muted-foreground underline-offset-4 hover:underline sm:inline-flex"
            >
              <BookOpenIcon className="size-3.5" />
              <span className="text-sm">Blog</span>
            </Link>
            <span className="hidden text-muted-foreground sm:inline">
              {userName}
            </span>
            <ThemeToggle />
            <DemoAnnotationToggle className="hidden sm:inline-flex" />
            <DemoResetButton />
            <a
              href="/auth/logout"
              className="inline-flex min-h-[44px] items-center px-1.5 text-xs whitespace-nowrap text-muted-foreground underline-offset-4 hover:underline sm:px-2 sm:text-sm"
            >
              Log out
            </a>
          </div>
        </div>
        {/* Row 2: Status bar (integrated) */}
        <div className="flex items-center gap-2 border-t border-foreground/5 pl-[max(1rem,env(safe-area-inset-left,1rem))] pr-[max(1rem,env(safe-area-inset-right,1rem))] py-1.5 text-[11px] text-muted-foreground md:pl-6 md:pr-6 lg:pl-8 lg:pr-8">
          <StatusBarContent />
        </div>
      </header>

      {/* Content area — switches between workspace, chat, actions, and history */}
      {isWorkspaceView(activeView) ? (
        <Workspace />
      ) : activeView === "turn-review" ? (
        <TurnReviewBoard scenario={DEMO_TURN_REVIEW} embedded />
      ) : activeView === "chat" ? (
        <Chat key={activeChatId} chatId={activeChatId} />
      ) : activeView === "actions" ? (
        <QuickActionsPanel />
      ) : (
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="border-b px-4 py-3 sm:px-6">
            <h2 className="text-sm font-semibold">Chat History</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Return to any previous conversation
            </p>
          </div>
          <ChatHistoryPanel
            activeChatId={activeChatId}
            onSelectChat={loadChat}
            onNewChat={startNewChat}
          />
        </div>
      )}
    </div>
  );
}

// ── Main export ──────────────────────────────────────────────────────

export function DashboardClient({
  userName,
  isDemo = false,
  initialView,
}: {
  userName: string;
  isDemo?: boolean;
  initialView?: ActiveView;
}) {
  const content = (
    <WorkspaceProvider>
      <VoiceProvider>
        <DashboardContent userName={userName} />
      </VoiceProvider>
    </WorkspaceProvider>
  );

  const shell = (
    <StatusBarProvider>
      <LayoutShell userName={userName} isDemo={isDemo} initialView={initialView}>
        {content}
      </LayoutShell>
    </StatusBarProvider>
  );

  return isDemo ? (
    <DemoAnnotationProvider>{shell}</DemoAnnotationProvider>
  ) : (
    shell
  );
}
