/**
 * The assistant's place in the app shell: a right-side panel that mirrors the
 * left sidebar. A panel toggle opens and closes it (top right while closed,
 * the header's inner edge while open) and ⌘E / Ctrl+E does the same. Wherever
 * the page keeps a usable column beside it (the launcher's `reservedWidth` and
 * `dockMediaQuery` say what the host's chrome takes), the panel docks beside
 * the page: it is non-modal, resizable, and the launcher's `inset` tells the
 * shell how far to pad its page column so the panel never covers page content.
 * Where it would not fit, it opens as a modal sheet, full screen on phones.
 * Width and open state persist per user.
 *
 * The dock owns the chat state (via useAssistantChat) so the conversation
 * survives the panel closing. The panel's own code is loaded when somebody
 * points at the toggle or opens the assistant; `OpeningPanel` stands in for it
 * until then. Host-shell concerns (the user, navigation,
 * balance, money formatting, renderers, the page context, and the
 * workflow-mutation signal) are injected.
 *
 * Mount inside an <AssistantClientProvider> (transport) and an
 * <AssistantLauncherProvider> (panel state).
 */

import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ToolDetailRenderers } from "../web-react";
import { lazyRoute } from "../web-react/lazy-load-boundary";
import { ResizeHandle } from "../web-react/resize-handle";
import type { AssistantPanelProps } from "./AssistantPanel";
import { useAssistantLauncher } from "./launcher";
import { type Caret, OpeningPanel } from "./opening-panel";
import { ASSISTANT_PANEL_ID, AssistantPanelToggle } from "./panel-toggle";
import { presentBalance } from "./presentation";
import type {
  AssistantPageContext,
  ConfirmedResult,
  ConnectionRequirement,
  ConnectRequirementResult,
} from "./types";
import { type AssistantChat, useAssistantChat } from "./useAssistantChat";
import { MIN_PANEL_WIDTH, useMediaQuery } from "./usePanelPrefs";

let panelLoaded = false;
const AssistantPanel = lazyRoute(async () => {
  const { AssistantPanel } = await import("./AssistantPanel");
  panelLoaded = true;
  return AssistantPanel;
});

export interface AssistantDockProps {
  /** The signed-in user this conversation belongs to (null when signed out). */
  userId: string | null;
  /** The page the user has open. Shown in the panel header and sent with
   *  every turn. */
  context?: AssistantPageContext | null;
  /** Render the panel toggle at the viewport's top right while the panel is
   *  closed. Pass false when the host places `AssistantPanelToggle` in its own
   *  header. Hosts can tune the floating position with the
   *  `--assistant-toggle-top` and `--assistant-toggle-right` CSS variables,
   *  and lift it above a fixed top bar with `--assistant-toggle-z`. */
  floatingToggle?: boolean;
  /** Words on the floating toggle — see {@link AssistantPanelToggleProps.label}.
   *  The host leaves room for them beside its page. */
  toggleLabel?: string;
  /** What an empty conversation says and offers on this page — forwarded to
   *  {@link AssistantPanelProps.intro}. */
  intro?: AssistantPanelProps["intro"];
  /** Host navigation for error CTAs and connect targets. */
  navigate?: (path: string) => void;
  balanceUsd?: number | null;
  /** Forwarded to {@link AssistantPanelProps.showBalance}. */
  showBalance?: boolean;
  /** Read the balance again and resolve to it, or reject when it cannot be
   *  read. Called when the person comes back to this tab while the assistant is
   *  asking for credit, so paying in another tab ends the notice. */
  refreshBalance?: () => Promise<number | null>;
  formatMoney?: (usd: number | null) => string;
  /** Render workflow YAML as a node graph in a proposal card. */
  renderGraph?: (yaml: string) => ReactNode;
  /** Render the brand icon for a proposal requirement's integration provider.
   *  When absent, the card falls back to its built-in provider mark. */
  renderProviderIcon?: (provider: string) => ReactNode;
  /** Called after a workflow-mutating tool is confirmed (host re-fetches its list). */
  onWorkflowMutation?: () => void;
  /** Called when an approved action has finished, with its tool's name — see
   *  {@link UseAssistantChatOptions.onActionSettled}. */
  onActionSettled?: (toolName: string) => void;
  /** In-place connect handler for a proposal's integration requirements. The
   *  host runs its own connect flow and resolves whether the requirement is now
   *  satisfied. When omitted, the card navigates to the requirement's connect
   *  target via `navigate`. */
  onConnectRequirement?: (
    requirement: ConnectionRequirement,
  ) => Promise<ConnectRequirementResult>;
  /** Per-tool detail renderers for expanded tool rows. */
  toolRenderers?: ToolDetailRenderers;
  /** Render a prominent card for a CONFIRMED tool's result (e.g. a one-time
   *  API-key reveal for `create_api_key`). The result's `output` may carry a
   *  one-time secret — see {@link ConfirmedResult}. */
  renderConfirmedResult?: (result: ConfirmedResult) => ReactNode;
  /** Opt-in attachment surface for the composer — forwarded to
   *  {@link AssistantPanelProps.composerAttachments}. */
  composerAttachments?: AssistantPanelProps["composerAttachments"];
  /** Forwarded to {@link AssistantPanelProps.onComposerSend}. */
  onComposerSend?: AssistantPanelProps["onComposerSend"];
}

/** Visible, focusable descendants of a container, in tab order. Visibility is
 *  checked via getClientRects rather than offsetParent, which is null for
 *  position:fixed elements and would wrongly exclude them. */
function focusableWithin(container: HTMLElement): HTMLElement[] {
  const selector =
    'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.getClientRects().length > 0,
  );
}

/** Where typing belongs to the field, not to the app's shortcuts. */
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

/** The composer if present, otherwise the panel's first focusable control. */
function initialFocus(panel: HTMLElement): HTMLElement {
  return (
    panel.querySelector<HTMLElement>("textarea:not([disabled])") ??
    focusableWithin(panel)[0] ??
    panel
  );
}

/** The panel's code, asked for once somebody wants it. `ready` waits for a
 *  conversation that is being restored, whose composer takes no typing yet. */
function usePanelCode(wanted: boolean, restoring: boolean) {
  const [code, setCode] = useState<"unasked" | "here" | "failed">("unasked");
  const [ready, setReady] = useState(() => panelLoaded);
  const load = useCallback(() => {
    AssistantPanel.preload().then(
      () => setCode("here"),
      () => setCode("failed"),
    );
  }, []);
  useEffect(() => {
    if (wanted) load();
  }, [wanted, load]);
  useEffect(() => {
    if (code === "here" && !restoring) setReady(true);
  }, [code, restoring]);
  return { load, ready, failed: code === "failed" };
}

/** Gives the panel's composer the focus and caret the opening box had. Rendered
 *  after the panel, so its composer is in place. */
function TakeOver({
  caretRef,
  panelRef,
}: {
  caretRef: RefObject<Caret | null>;
  panelRef: RefObject<HTMLElement | null>;
}) {
  useLayoutEffect(() => {
    const caret = caretRef.current;
    caretRef.current = null;
    if (!caret || !panelRef.current) return;
    const box = initialFocus(panelRef.current);
    box.focus();
    if (box instanceof HTMLTextAreaElement)
      box.setSelectionRange(caret.start, caret.end);
  }, [caretRef, panelRef]);
  return null;
}

/** Keep the credit notice true as money arrives: every new reading of the
 *  balance counts, and coming back to the tab while it shows takes one. Lives
 *  with the dock, so it also works while the panel is closed. */
function useCreditNotice(
  chat: AssistantChat,
  userId: string | null,
  balanceUsd: number | null,
  refreshBalance: AssistantDockProps["refreshBalance"],
) {
  const { state, balanceRead } = chat;
  useEffect(() => {
    if (balanceUsd != null) balanceRead(balanceUsd);
  }, [balanceUsd, balanceRead]);

  const refreshRef = useRef(refreshBalance);
  refreshRef.current = refreshBalance;
  const asking =
    state.error?.code === "INSUFFICIENT_BALANCE" ||
    presentBalance(state.balanceUsd ?? balanceUsd) !== null;
  useEffect(() => {
    if (!asking) return;
    let live = true;
    // Coming back fires both events; one reading answers them.
    let reading = false;
    const read = async () => {
      if (reading || document.visibilityState === "hidden") return;
      reading = true;
      try {
        const latest = await refreshRef.current?.();
        if (live && latest != null) balanceRead(latest);
      } catch {
        // Unreadable: the notice stays as it is.
      }
      reading = false;
    };
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      live = false;
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [asking, userId, balanceRead]);
}

export function AssistantDock({
  userId,
  context = null,
  floatingToggle = true,
  toggleLabel,
  intro,
  navigate,
  balanceUsd = null,
  showBalance,
  refreshBalance,
  formatMoney,
  renderGraph,
  renderProviderIcon,
  onWorkflowMutation,
  onActionSettled,
  onConnectRequirement,
  toolRenderers,
  renderConfirmedResult,
  composerAttachments,
  onComposerSend,
}: AssistantDockProps) {
  const {
    open,
    closeAssistant,
    toggleAssistant,
    seed,
    clearSeed,
    layout,
    openedOnLoad,
    panel: { width, maxWidth, setWidth, previewWidth, nudgeWidth },
  } = useAssistantLauncher();
  // Below 40rem the sheet takes the whole screen.
  const wideSheet = useMediaQuery("(min-width: 40rem)", true);
  const chat = useAssistantChat(userId, {
    onWorkflowMutation,
    onActionSettled,
    onConnectRequirement,
    context,
  });
  useCreditNotice(chat, userId, balanceUsd, refreshBalance);

  const code = usePanelCode(open, chat.restoring);
  const caretRef = useRef<Caret | null>(null);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const sheet = layout === "sheet";

  // ⌘E / Ctrl+E toggles the panel, as the shared workspace layout toggles its
  // right pane. Typing in a field is left alone.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== "e" || isEditableTarget(e.target)) return;
      e.preventDefault();
      toggleAssistant();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleAssistant]);

  // Escape closes the sheet from anywhere, and the docked panel only when
  // focus is inside it. An open popover inside the panel (the model picker)
  // owns its own Escape: a `usePopover` trigger carries BOTH aria-haspopup and
  // aria-expanded, unlike the transcript's expandable rows.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const panel = panelRef.current;
      if (
        panel?.querySelector('[aria-haspopup="true"][aria-expanded="true"]')
      ) {
        return;
      }
      if (!sheet && !(e.target instanceof Node && panel?.contains(e.target))) {
        return;
      }
      closeAssistant();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, sheet, closeAssistant]);

  // Move focus into the panel when the user opens it, and back when it closes
  // with focus inside it. A panel restored open on page load leaves focus on
  // the page the user came to.
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      if (openedOnLoad) return;
      returnFocusRef.current = document.activeElement as HTMLElement | null;
      const panel = panelRef.current;
      if (panel) initialFocus(panel).focus();
    } else if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      const back = returnFocusRef.current;
      returnFocusRef.current = null;
      // Closing unmounts the focused control, which drops focus to <body>.
      // Anywhere else, the user already moved on.
      const focusLost =
        document.activeElement === null ||
        document.activeElement === document.body;
      if (!focusLost) return;
      // The opener may have unmounted with the panel (the floating toggle);
      // its replacement is the toggle rendered for the closed state.
      (back?.isConnected ? back : toggleRef.current)?.focus();
    }
  }, [open, openedOnLoad]);

  // The sheet covers the page, so following one of its links closes it. The
  // composer's words stay with the chat for the next open.
  const leaveTo =
    navigate &&
    ((path: string) => {
      if (sheet) closeAssistant();
      navigate(path);
    });

  if (!open) {
    return floatingToggle ? (
      <AssistantPanelToggle
        buttonRef={toggleRef}
        label={toggleLabel}
        onPoint={code.load}
        className="fixed"
        style={{
          top: "var(--assistant-toggle-top, 0.75rem)",
          right: "var(--assistant-toggle-right, 0.75rem)",
          zIndex: "var(--assistant-toggle-z, 30)",
        }}
      />
    ) : null;
  }

  // Keep Tab focus within the sheet while it's open. The docked panel is part
  // of the page, so Tab moves freely between them.
  const trapTab = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!sheet || e.key !== "Tab") return;
    const container = panelRef.current;
    if (!container) return;
    const focusables = focusableWithin(container);
    if (focusables.length === 0) {
      e.preventDefault();
      container.focus();
      return;
    }
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = document.activeElement;
    const inside = active instanceof Node && container.contains(active);
    if (e.shiftKey) {
      if (!inside || active === first || active === container) {
        e.preventDefault();
        last.focus();
      }
    } else if (!inside || active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const panel = code.ready ? (
    <>
      <AssistantPanel
        key={userId ?? "anon"}
        chat={chat}
        userId={userId}
        onClose={closeAssistant}
        layout={layout}
        context={context}
        toggleRef={toggleRef}
        navigate={leaveTo}
        balanceUsd={balanceUsd}
        showBalance={showBalance}
        intro={intro}
        formatMoney={formatMoney}
        renderGraph={renderGraph}
        renderProviderIcon={renderProviderIcon}
        toolRenderers={toolRenderers}
        renderConfirmedResult={renderConfirmedResult}
        composerSeed={seed}
        onComposerSeedApplied={clearSeed}
        composerAttachments={composerAttachments}
        onComposerSend={onComposerSend}
      />
      <TakeOver caretRef={caretRef} panelRef={panelRef} />
    </>
  ) : (
    <OpeningPanel
      key={userId ?? "anon"}
      chat={chat}
      failed={code.failed}
      onRetry={code.load}
      onClose={closeAssistant}
      onSend={(message) => {
        chat.send(message);
        onComposerSend?.(message);
      }}
      caretRef={caretRef}
    />
  );

  if (sheet) {
    return (
      <>
        <div
          aria-hidden="true"
          className="fixed inset-0 z-40 bg-black/50"
          onClick={closeAssistant}
        />
        <div
          ref={panelRef}
          id={ASSISTANT_PANEL_ID}
          role="dialog"
          aria-label="Assistant"
          aria-modal="true"
          tabIndex={-1}
          onKeyDown={trapTab}
          // Full screen on phones; on tablets the user's width, capped by the
          // viewport.
          style={{ width: wideSheet ? `min(${width}px, 100vw)` : "100%" }}
          className={`fixed inset-y-0 right-0 z-50 flex flex-col shadow-[var(--shadow-overlay)] focus:outline-none ${wideSheet ? "border-border border-l" : ""}`}
        >
          {panel}
        </div>
      </>
    );
  }

  return (
    <aside
      ref={panelRef}
      id={ASSISTANT_PANEL_ID}
      aria-label="Assistant"
      tabIndex={-1}
      style={{ width: `${width}px` }}
      className="fixed inset-y-0 right-0 z-30 flex flex-col border-border border-l focus:outline-none"
    >
      {panel}
      <ResizeHandle
        label="Resize assistant panel"
        width={width}
        minWidth={MIN_PANEL_WIDTH}
        maxWidth={maxWidth}
        onPreview={previewWidth}
        onCommit={setWidth}
        onNudge={nudgeWidth}
      />
    </aside>
  );
}
