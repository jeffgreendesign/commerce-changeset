"use client";

import {
  useState,
  useCallback,
  useEffect,
  useRef,
  createContext,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import { Rail } from "./rail";
import { QuickActionConfirmDialog } from "./quick-action-confirm-dialog";
import { generateChatId } from "@/lib/chat-history";
import { useNavigationHistory } from "@/lib/hooks/use-navigation-history";
import { type ActiveView } from "@/lib/navigation-types";
import type { ActionDefinition } from "@/lib/actions";

// ── Context ──────────────────────────────────────────────────────────

const WORKSPACE_VIEWS: ReadonlySet<ActiveView> = new Set(["workspace", "drafts", "timeline", "activity"]);

export function isWorkspaceView(view: ActiveView): boolean {
  return WORKSPACE_VIEWS.has(view);
}

interface LayoutContextValue {
  /** Currently active chat session ID. */
  activeChatId: string;
  /** Start a new chat session. */
  startNewChat: () => void;
  /** Replace the active chat with a fresh, empty one without changing view. */
  resetChat: () => void;
  /** Load and switch to an existing chat session. */
  loadChat: (id: string) => void;
  /** Which view is currently active. */
  activeView: ActiveView;
  /** Switch the active view. */
  setActiveView: (view: ActiveView) => void;
  /** Set a pending prompt and switch to chat view. */
  setPendingPrompt: (prompt: string) => void;
  /** Consume (read + clear) the pending prompt. Returns prompt or null. */
  consumePendingPrompt: () => string | null;
  /** Show the confirmation dialog for an action. */
  setPendingAction: (action: ActionDefinition) => void;
  /** Whether the current session is a demo (mock data, no real Auth0). */
  isDemo: boolean;
}

const LayoutContext = createContext<LayoutContextValue | null>(null);

export function useLayout() {
  const ctx = useContext(LayoutContext);
  if (!ctx) throw new Error("useLayout must be used inside <LayoutShell>");
  return ctx;
}

// ── Component ────────────────────────────────────────────────────────

interface LayoutShellProps {
  children: ReactNode;
  userName: string;
  isDemo?: boolean;
  initialView?: ActiveView;
}

/**
 * Views that are only meaningful in demo mode, mapped to their fallback.
 *
 * Turn Review renders a fixed synthetic scenario (`lib/turn-review/demo-turn.ts`)
 * with no live capture behind it. Normalizing here rather than at the render
 * site keeps `activeView` itself truthful — the Rail highlights from it and
 * `Workspace` branches on it, so a stale "turn-review" would leave both in an
 * inconsistent state.
 */
const DEMO_ONLY_VIEW_FALLBACK: Partial<Record<ActiveView, ActiveView>> = {
  "turn-review": "workspace",
};

function normalizeView(view: ActiveView, isDemo: boolean): ActiveView {
  if (isDemo) return view;
  return DEMO_ONLY_VIEW_FALLBACK[view] ?? view;
}

export function LayoutShell({ children, userName, isDemo = false, initialView = "workspace" }: LayoutShellProps) {
  const [railExpanded, setRailExpanded] = useState(false);
  const [activeChatId, setActiveChatId] = useState(() => generateChatId());
  const [activeView, setActiveViewState] = useState<ActiveView>(() =>
    normalizeView(initialView, isDemo),
  );

  // Read isDemo through a ref so setActiveView keeps a stable identity. It is
  // a dependency of several downstream callbacks, and making it change with
  // isDemo would break their memoization for a prop that never changes for a
  // mounted shell.
  const isDemoRef = useRef(isDemo);
  useEffect(() => {
    isDemoRef.current = isDemo;
  }, [isDemo]);

  // Every write to activeView goes through here, including browser back/forward
  // restores, so a demo-only view can never enter state outside demo mode.
  const setActiveView = useCallback(
    (view: ActiveView) => setActiveViewState(normalizeView(view, isDemoRef.current)),
    [],
  );
  const pendingPromptRef = useRef<string | null>(null);
  const [pendingAction, setPendingActionState] = useState<ActionDefinition | null>(null);

  // Browser history integration for back/forward navigation.
  const { pushView } = useNavigationHistory({
    activeView,
    activeChatId,
    setActiveView,
    setActiveChatId,
  });

  const toggleRail = useCallback(() => {
    setRailExpanded((prev) => !prev);
  }, []);

  const startNewChat = useCallback(() => {
    const id = generateChatId();
    setActiveChatId(id);
    setActiveView("chat");
    pushView("chat", id);
  }, [pushView, setActiveView]);

  const resetChat = useCallback(() => {
    setActiveChatId(generateChatId());
  }, []);

  const loadChat = useCallback((id: string) => {
    setActiveChatId(id);
    setActiveView("chat");
    pushView("chat", id);
  }, [pushView, setActiveView]);

  const setPendingPrompt = useCallback((prompt: string) => {
    pendingPromptRef.current = prompt;
    setActiveView("chat");
    pushView("chat");
  }, [pushView, setActiveView]);

  const consumePendingPrompt = useCallback(() => {
    const p = pendingPromptRef.current;
    if (p) {
      pendingPromptRef.current = null;
    }
    return p;
  }, []);

  const setPendingAction = useCallback((action: ActionDefinition) => {
    setPendingActionState(action);
  }, []);

  const clearPendingAction = useCallback(() => {
    setPendingActionState(null);
  }, []);

  const confirmPendingAction = useCallback((action: ActionDefinition) => {
    setPendingActionState(null);
    setPendingPrompt(action.prompt);
  }, [setPendingPrompt]);

  // Wrap setActiveView so external consumers (Rail, etc.) push history.
  // Normalize before pushing, not just before setting state — otherwise a
  // demo-only view can land in window.history.state even though setActiveView
  // never lets it into React state, and the next popstate restores it.
  const navigateToView = useCallback((view: ActiveView) => {
    const normalized = normalizeView(view, isDemoRef.current);
    setActiveView(normalized);
    pushView(normalized);
  }, [pushView, setActiveView]);

  const ctx = useMemo<LayoutContextValue>(
    () => ({
      activeChatId,
      startNewChat,
      resetChat,
      loadChat,
      activeView,
      setActiveView: navigateToView,
      setPendingPrompt,
      consumePendingPrompt,
      setPendingAction,
      isDemo,
    }),
    [activeChatId, startNewChat, resetChat, loadChat, activeView, navigateToView, setPendingPrompt, consumePendingPrompt, setPendingAction, isDemo],
  );

  return (
    <LayoutContext.Provider value={ctx}>
      <div className="flex h-full min-h-0 flex-1">
        {/* Left rail */}
        <Rail
          expanded={railExpanded}
          onToggle={toggleRail}
          userName={userName}
        />

        {/* Center stage */}
        <main className="flex min-w-0 flex-1 flex-col @container/main">{children}</main>
      </div>

      {/* Quick Action confirmation dialog */}
      <QuickActionConfirmDialog
        action={pendingAction}
        onConfirm={confirmPendingAction}
        onCancel={clearPendingAction}
      />
    </LayoutContext.Provider>
  );
}
