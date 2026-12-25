import { frameBuffer } from "../web-react/frame-buffer";
import type { AssistantStreamEvent } from "./types";
/**
 * React binding for the assistant panel: owns the reducer, drives the chat SSE
 * stream and the proposal-confirmation call, and persists the thread across
 * reloads. All rendering decisions live in the pure reducer + presentation
 * helpers; this hook is the glue between them and the network.
 */

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { AssistantClientInputError, type CancelResult } from "./client";
import { useAssistantClient } from "./client-context";
import {
  clearDrafts,
  loadDraft,
  loadThread,
  type RefusedTurn,
  saveDraft,
  saveThread,
} from "./persistence";
import { resolveConfirmation } from "./presentation";
import {
  type AssistantState,
  assistantReducer,
  initialAssistantState,
  selectVisibleState,
  wordsGoBack,
} from "./reducer";
import type {
  AssistantDeliveryMode,
  AssistantPageContext,
  ChatMessage,
  ConfirmedResult,
  ConnectionRequirement,
  ConnectRequirementResult,
  PendingProposal,
} from "./types";

/** Define options for configuring how the assistant sends messages */
export interface AssistantSendOptions {
  deliveryMode?: AssistantDeliveryMode;
}

interface PendingQueuedSend {
  ownerId: string | null;
  text: string;
  model?: string;
}

/** Refusals that would only repeat under the same turn key. */
const TURN_KEY_SPENT = /^(TURN_KEY_|MODEL_NOT_ALLOWED$)/;

/** Host integration callbacks for {@link useAssistantChat}. */
export interface UseAssistantChatOptions {
  /**
   * Called after a workflow-mutating tool (`create_workflow`, `author_workflow`,
   * …) is confirmed successfully — the host re-fetches its workflow list so the
   * result appears without a manual reload. Replaces the in-app cross-module
   * signal the platform used.
   */
  onWorkflowMutation?: () => void;
  /**
   * Called each time the server answers an approval, with the tool's name, so
   * the host can read again whatever the page shows of it. The action may have
   * changed all of what was asked, part of it, or nothing.
   */
  onActionSettled?: (toolName: string) => void;
  /**
   * Called when the user activates a proposal requirement's connect affordance.
   * The host runs whatever connect flow it owns — an OAuth popup, an api-key
   * modal, an app install — and resolves whether the requirement is now
   * satisfied; the card then flips that requirement to connected. Host-agnostic:
   * the assistant never learns how the connection is made, so any host (platform,
   * sandbox, intelligence, …) can supply its own. When omitted, the card falls
   * back to navigating the requirement's connect target (see
   * {@link ProposalCardProps.navigate}).
   */
  onConnectRequirement?: (
    requirement: ConnectionRequirement,
  ) => Promise<ConnectRequirementResult>;
  /**
   * The page the user has open. Read when a turn starts, so the model sees the
   * page the panel header names at the moment of sending.
   */
  context?: AssistantPageContext | null;
}

const EMPTY_IDS: ReadonlySet<string> = new Set();

/** Confirmed tools whose success changes what the Workflows page shows — on
 *  success the page is signaled to refetch so the result appears without a
 *  manual reload. */
const WORKFLOW_MUTATING_TOOLS: ReadonlySet<string> = new Set([
  "create_workflow",
  "author_workflow",
  "update_workflow",
  "set_workflow_enabled",
  "rollback_workflow",
  "run_workflow",
  "cancel_workflow_run",
]);

/** Showing the page again without a load leaves its words where they were. */
function dropReturnedCopy(event: PageTransitionEvent): void {
  if (event.persisted) clearDrafts();
}

/** How long to wait before asking again for a reply still being written. */
const ANSWER_POLL_MS = 2_000;
/** Failed asks in a row before giving up: 30 s, longer than a deploy's gap. */
const ANSWER_POLL_MISSES = 15;

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

function statusMessage(text: string): ChatMessage {
  return { id: `status-${uuid()}`, role: "status", text };
}

function uuid(): string {
  return crypto.randomUUID();
}

/** Define the structure and behavior of an assistant chat session with state, model selection, and message handling */
export interface AssistantChat {
  state: AssistantState;
  /** Proposal ids whose confirmation is currently in flight (for disabling). */
  confirmingIds: ReadonlySet<string>;
  /** The user's selected model slug, or null to use the server default. */
  selectedModel: string | null;
  /** Choose the model for subsequent turns (persisted per user). */
  setModel: (model: string | null) => void;
  send: (message: string, options?: AssistantSendOptions) => void;
  stop: () => void;
  /** What is in the composer. Closing the panel unmounts the composer; the
   *  words wait here for the next open. */
  draftRef: { current: string };
  /** The prepared text a starter or a page last put in the composer. While the
   *  box holds exactly this, nobody has typed there yet. */
  preparedRef: { current: string | null };
  /** The composer has taken back `state.unsentText`. */
  clearUnsentText: () => void;
  /** The person has gone to add credit, which leaves the site, perhaps more than
   *  once. Until a message is answered, leaving the page keeps what is in the
   *  composer in this tab, and loading the page puts it back. */
  startPaying: () => void;
  /** The account's balance was read again, after whatever the last turn said. */
  balanceRead: (balanceUsd: number) => void;
  confirm: (proposal: PendingProposal) => Promise<void>;
  cancel: (proposal: PendingProposal) => void;
  /** True when the host supplied an in-place connect handler
   *  ({@link UseAssistantChatOptions.onConnectRequirement}); the proposal card
   *  uses this to offer in-place connect instead of navigating away. */
  canConnectRequirement: boolean;
  /** Run the host's in-place connect for one of a proposal's requirements and,
   *  on success, flip that requirement to connected on the card. Resolves (a
   *  no-op) when no host handler is set or the connect didn't complete. */
  connectRequirement: (
    proposal: PendingProposal,
    requirement: ConnectionRequirement,
  ) => Promise<void>;
  reset: () => void;
  /** Open an existing thread from history, loading its transcript. */
  switchThread: (threadId: string) => void;
  /** True while a switched-to thread's transcript is loading — the composer is
   *  held closed until it resolves so a turn can't run against hidden context. */
  restoring: boolean;
}

/** Manage assistant chat state and interactions for a given user ID with optional configurations */
export function useAssistantChat(
  userId: string | null,
  options?: UseAssistantChatOptions,
): AssistantChat {
  const [state, dispatch] = useReducer(
    assistantReducer,
    userId,
    (uid): AssistantState => {
      return {
        ...initialAssistantState(),
        ownerId: uid,
        threadId: loadThread(uid).threadId,
      };
    },
  );

  // Set during render, not in an effect: a user's composer reads it on its
  // first render, before any effect runs.
  const draftRef = useRef("");
  const preparedRef = useRef<string | null>(null);
  const refusedRef = useRef<RefusedTurn | null>(null);
  const payingRef = useRef(false);
  const draftOwnerRef = useRef<string | null | undefined>(undefined);
  if (draftOwnerRef.current !== userId) {
    draftOwnerRef.current = userId;
    const kept = loadDraft(userId);
    draftRef.current = kept?.text ?? "";
    refusedRef.current = kept?.refused ?? null;
    payingRef.current = kept !== null;
    preparedRef.current = null;
  }
  // The page holds the words now, so the copy goes at once. It also goes when
  // the user changes or signs out, which hosts do by unmounting the dock.
  // Leaving the site to pay runs no cleanup, so that copy stays. No user yet
  // means the session is still loading, which says nothing about the copy.
  useEffect(() => {
    if (!userId) return;
    clearDrafts();
    const leave = () => {
      if (!payingRef.current) return;
      // A refused send may not have reached the composer yet.
      const text = [stateRef.current.unsentText, draftRef.current]
        .filter(Boolean)
        .join("\n\n");
      saveDraft(userId, { text, refused: refusedRef.current });
    };
    // The browser's back button can show this page again without loading it.
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", dropReturnedCopy);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", dropReturnedCopy);
      clearDrafts();
    };
  }, [userId]);

  const abortRef = useRef<AbortController | null>(null);
  const pendingQueuedSendRef = useRef<PendingQueuedSend | null>(null);
  // Aborts an in-flight thread-history restore when the user changes or the
  // panel unmounts, so a late response can't land in a different conversation.
  const historyAbortRef = useRef<AbortController | null>(null);
  // Records which userId the state has already been hydrated for, so the
  // user-change effect fires exactly once per switch. Persistence does NOT key
  // off this — it keys off `state.ownerId`, which moves atomically with the data.
  const hydratedUserRef = useRef<string | null>(userId);
  // Monotonic token identifying the authoritative stream. Aborting is async, so
  // a superseded stream can still have buffered events in flight; each stream
  // captures its token at start and its callbacks no-op once the token moves on.
  // This is what stops a prior user's late events from landing in a new user's
  // hydrated state (a cross-account leak that abort alone cannot prevent).
  const streamSeqRef = useRef(0);
  // Same idea for the (non-abortable) confirmation request: it captures this
  // token before awaiting and no-ops once the conversation it belonged to has
  // been replaced by a user switch or reset, so a late confirmation response
  // cannot append into a different user's hydrated thread.
  const confirmSeqRef = useRef(0);
  // Latest state + current userId, readable from event-handler closures without
  // re-creating them. Written during render (not a passive effect) so the owner
  // guard in `send`/`confirm` sees the new user on the very commit after an auth
  // change — a passive effect would lag by a frame, leaving a window where a send
  // could still target the prior user's thread.
  //
  // These refs are read only in event handlers, which fire after a commit (by
  // which point React has committed the latest render and updated them), so they
  // reflect committed state at read time. A render thrown away under concurrent
  // mode could momentarily leave a ref pointing at uncommitted state, but the
  // failure degrades safely: the owner guard (`ownerId !== userIdRef.current`)
  // would at worst DROP a send — never leak — and a mismatched thread id is
  // rejected server-side (404) regardless.
  const stateRef = useRef(state);
  const userIdRef = useRef(userId);
  stateRef.current = state;
  userIdRef.current = userId;

  // The transport, held in a ref so the event-handler callbacks (send/confirm/
  // switchThread) keep stable identities while still reaching the current client.
  const client = useAssistantClient();
  const clientRef = useRef(client);
  clientRef.current = client;

  // Host callbacks held in a ref so the event-handler callbacks below keep
  // stable identities while still calling the latest-supplied handler.
  const onWorkflowMutationRef = useRef(options?.onWorkflowMutation);
  onWorkflowMutationRef.current = options?.onWorkflowMutation;
  const onSettledRef = useRef(options?.onActionSettled);
  onSettledRef.current = options?.onActionSettled;
  const onConnectRequirementRef = useRef(options?.onConnectRequirement);
  onConnectRequirementRef.current = options?.onConnectRequirement;
  const contextRef = useRef(options?.context ?? null);
  contextRef.current = options?.context ?? null;

  // Proposal ids whose confirmation request is in flight. The ref is the
  // synchronous guard against a double-click issuing a duplicate execute; the
  // state mirror drives disabling the card's buttons.
  const confirmingRef = useRef<Set<string>>(new Set());
  const [confirmingIds, setConfirmingIds] =
    useState<ReadonlySet<string>>(EMPTY_IDS);

  // Synchronous "a chat request is in flight" guard. Set before the fetch and
  // cleared when it settles/stops/resets, so two submits in the same tick can't
  // both pass the status check and start two billable streams.
  const sendingRef = useRef(false);

  // True while a thread opened from history is loading its transcript. The
  // composer is disabled until it resolves so a send can't run a turn against
  // server-side context the user can't yet see. The ref is the synchronous guard
  // for `send`; the state drives the disabled composer. Only `switchThread` sets
  // it (the mount restore resumes the user's own current thread).
  const restoringRef = useRef(false);
  const [restoring, setRestoring] = useState(false);
  const setRestoringBoth = useCallback((v: boolean) => {
    restoringRef.current = v;
    setRestoring(v);
  }, []);

  // The user's selected model (a per-user preference, persisted alongside the
  // thread id). A ref mirror lets `send` read the current choice without being
  // re-created. null → the server's default model.
  const [selectedModel, setSelectedModel] = useState<string | null>(
    () => loadThread(userId).model,
  );
  const selectedModelRef = useRef(selectedModel);
  selectedModelRef.current = selectedModel;

  const clearPendingQueuedSend = useCallback(() => {
    pendingQueuedSendRef.current = null;
  }, []);

  const abortActiveStream = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const startChatStream = useCallback(
    (text: string, deliveryMode: AssistantDeliveryMode | undefined, model: string | undefined,
      threadId: string | undefined) => {
      // A send overtakes a history that is still loading, which would be ignored.
      historyAbortRef.current?.abort();
      startAssistantChatStream(text, deliveryMode, model, threadId,
        { dispatch, streamSeqRef, abortRef, sendingRef, clientRef, contextRef, refusedRef, payingRef });
    },
    [],
  );

  // When the signed-in user changes under a mounted panel (auth refresh, or a
  // mount before auth resolved), invalidate the in-flight stream, abort it, and
  // reload that user's own thread. Without this, the prior user's transcript
  // would persist under the new user's key — a cross-account leak.
  useEffect(() => hydrateAssistantChatOwner({ hydratedUserRef, userId, streamSeqRef, confirmSeqRef,
    abortActiveStream, clearPendingQueuedSend, historyAbortRef, setRestoringBoth, sendingRef,
    confirmingRef, setConfirmingIds, selectedModelRef, setSelectedModel, dispatch }), [userId,
    abortActiveStream, clearPendingQueuedSend, setRestoringBoth]);

  useEffect(() => {
    const pending = pendingQueuedSendRef.current;
    if (!pending || state.status === "streaming") return;
    pendingQueuedSendRef.current = null;
    if (
      pending.ownerId !== userIdRef.current ||
      state.pendingProposals.length > 0
    ) {
      return;
    }
    startChatStream(
      pending.text,
      "queue",
      pending.model,
      state.threadId ?? undefined,
    );
  }, [state.status, state.pendingProposals.length, startChatStream]);

  // Restore the visible transcript for the persisted thread from the server,
  // keyed by user (runs on mount and whenever the signed-in user changes). The
  // transcript is never cached client-side — it can carry workflow YAML or
  // pasted secrets, and localStorage survives logout — so a reload starts blank
  // and the prior conversation is rehydrated here from the durable thread.
  // The reducer applies it only if the conversation is still idle/empty for this
  // exact owner+thread, so a late response can never clobber a started turn, a
  // new chat, or a switched account.
  useEffect(() => {
    const threadId = loadThread(userId).threadId;
    if (!userId || !threadId) return;
    const ac = new AbortController();
    historyAbortRef.current?.abort();
    historyAbortRef.current = ac;
    void restoreAssistantThreadHistory(clientRef.current, userId, threadId, ac, dispatch);
    return () => ac.abort();
  }, [userId]);

  // Persist the thread id as soon as the server names it, under the owner carried
  // in state. A turn outlives its page, so a reload during the first answer finds
  // the chat again. Because `state.ownerId` and the data it labels move together
  // (set atomically by the reducer), a write can never land under a different
  // user's key.
  useEffect(() => persistAssistantChatSelection({ state, userIdRef, selectedModelRef }), [state.ownerId, state.threadId, state.status]);

  // Abort any in-flight stream on unmount so a closed panel stops billing, and
  // any history load, which can be waiting for an answer.
  useEffect(() => {
    return () => {
      abortActiveStream();
      historyAbortRef.current?.abort();
      clearPendingQueuedSend();
    };
  }, [abortActiveStream, clearPendingQueuedSend]);

  const send = useCallback((message: string,
    options?: AssistantSendOptions) => sendAssistantChatMessage(message, options, { sendingRef,
    pendingQueuedSendRef, stateRef, userIdRef, restoringRef, selectedModelRef, startChatStream }), [startChatStream]);

  const stop = useCallback(() => {
    abortActiveStream();
    // A restored question waits for its answer by asking for the history again.
    historyAbortRef.current?.abort();
    streamSeqRef.current += 1;
    clearPendingQueuedSend();
    sendingRef.current = false;
    dispatch({ type: "stopped" });
  }, [abortActiveStream, clearPendingQueuedSend]);

  const clearUnsentText = useCallback(() => dispatch({ type: "unsent_restored" }), []);

  const startPaying = useCallback(() => {
    payingRef.current = true;
  }, []);

  const balanceRead = useCallback((balanceUsd: number) => dispatch({ type: "balance_read", balanceUsd }), []);

  const confirm = useCallback((proposal: PendingProposal) => confirmAssistantChatProposal(proposal,
    { dispatch, confirmingRef, setConfirmingIds, confirmSeqRef, clientRef, onWorkflowMutationRef, onSettledRef }), []);

  const cancel = useCallback((proposal: PendingProposal) => void cancelAssistantChatProposal(proposal,
    { dispatch, confirmingRef, setConfirmingIds, confirmSeqRef, clientRef }), []);

  const connectRequirement = useCallback(
    (proposal: PendingProposal,
      requirement: ConnectionRequirement) => connectAssistantChatRequirement(proposal, requirement,
      { onConnectRequirementRef, confirmSeqRef, dispatch }),
    [],
  );

  const reset = useCallback(() => resetAssistantChat({ streamSeqRef, confirmSeqRef,
    abortActiveStream, clearPendingQueuedSend, historyAbortRef, setRestoringBoth, sendingRef,
    confirmingRef, setConfirmingIds, dispatch }), [abortActiveStream, clearPendingQueuedSend, setRestoringBoth]);

  // Open a past thread from the history switcher: invalidate any in-flight
  // stream/confirmation (so their late events can't land in the switched-to
  // conversation), pin the chosen thread, persist it, then load its transcript.
  // Guarded by owner so a stale render can't switch under a different account.
  const switchThread = useCallback(
    (threadId: string) => switchAssistantChatThread(threadId, { stateRef, userIdRef, streamSeqRef,
      confirmSeqRef, abortActiveStream, clearPendingQueuedSend, sendingRef, confirmingRef,
      setConfirmingIds, dispatch, setRestoringBoth, selectedModelRef, historyAbortRef, clientRef }),
    [abortActiveStream, clearPendingQueuedSend, setRestoringBoth],
  );

  // Choose the model for subsequent turns. The model preference is per user, not
  // per turn, so persist it immediately (alongside the current thread id) rather
  // than waiting for a turn to settle.
  const setModel = useCallback((model: string | null) => selectAssistantChatModel(model, { selectedModelRef, setSelectedModel, userIdRef, stateRef }), []);

  // Reactive recovery: if a turn is rejected because the selected model is no
  // longer offered (e.g. ASSISTANT_MODELS was changed and a stale slug was still
  // persisted), clear the selection so the NEXT send falls back to the server
  // default instead of failing again. The picker also reconciles proactively
  // once the model list loads; this closes the window where a send races that
  // load. Guarded by owner so a late error from a prior user can't act here.
  useEffect(() => {
    if (
      state.error?.code === "MODEL_NOT_ALLOWED" &&
      state.ownerId === userIdRef.current &&
      selectedModelRef.current !== null
    ) {
      setModel(null);
    }
  }, [state.error, state.ownerId, setModel]);

  // Expose only state that belongs to the current user: between an auth change
  // and the hydrate effect that follows it, the raw state still holds the prior
  // user's conversation, which must never render. Operations (send/confirm) read
  // the raw state via `stateRef`, so they still act on the true thread.
  const visibleState = selectVisibleState(state, userId);
  return {
    state: visibleState,
    confirmingIds,
    selectedModel,
    setModel,
    send,
    stop,
    draftRef,
    preparedRef,
    clearUnsentText,
    startPaying,
    balanceRead,
    confirm,
    cancel,
    canConnectRequirement: Boolean(options?.onConnectRequirement),
    connectRequirement,
    reset,
    switchThread,
    restoring,
  };
}


function startAssistantChatStream(text: string, deliveryMode: AssistantDeliveryMode | undefined,
  model: string | undefined, threadId: string | undefined, { dispatch, streamSeqRef, abortRef,
  sendingRef, clientRef, contextRef, refusedRef,
  payingRef }: { dispatch: (action: Parameters<typeof assistantReducer>[1]) => void;
  streamSeqRef: { current: number }; abortRef: { current: AbortController | null };
  sendingRef: { current: boolean }; clientRef: { current: ReturnType<typeof useAssistantClient> }; contextRef: { current: AssistantPageContext | null };
  refusedRef: { current: RefusedTurn | null }; payingRef: { current: boolean } }) {
      // The server may have stored a turn before refusing it. The same words on
      // the same thread keep its key, so that turn runs instead of a copy.
      const refused = refusedRef.current;
      const turnKey =
        refused?.text === text && refused.threadId === (threadId ?? null)
          ? refused.turnKey
          : uuid();
      dispatch({
        type: "send",
        messageId: turnKey,
        assistantId: uuid(),
        text,
      });

      const seq = ++streamSeqRef.current;
      const ac = new AbortController();
      abortRef.current = ac;
      const buffer = frameBuffer<AssistantStreamEvent>(events => {
        if (streamSeqRef.current === seq) dispatch({ type: "stream_batch", events });
      });
      ac.signal.addEventListener("abort", buffer.flush, { once: true });
      sendingRef.current = true;
      let turnThread = threadId ?? null;
      clientRef.current
        .streamChat(
          {
            message: text,
            deliveryMode,
            // null → omit, so the server applies its default model.
            model,
            threadId,
            turnKey,
            ...(contextRef.current ? { context: contextRef.current } : {}),
          },
          (event) => {
            // Drop events from a stream that has been superseded (new turn,
            // stop, reset, or user switch) so they cannot mutate unrelated state.
            if (streamSeqRef.current !== seq) return;
            if (event.type === "thread") turnThread = event.data.threadId;
            if (event.type === "done") payingRef.current = false;
            refusedRef.current =
              event.type === "error" &&
              wordsGoBack(event.data) &&
              !TURN_KEY_SPENT.test(event.data.code)
                ? { text, threadId: turnThread, turnKey }
                : null;
            buffer.push(event);
          },
          ac.signal,
        )
        .catch((err: unknown) => {
          // A user-initiated abort is reported via the `stopped` action, not as a
          // failure; a superseded stream is ignored entirely. Only surface a
          // genuine network/parse error for the still-current stream.
          buffer.flush();
          if (ac.signal.aborted || streamSeqRef.current !== seq) return;
          dispatch({
            type: "stream_failed",
            error: {
              code:
                err instanceof AssistantClientInputError
                  ? err.code
                  : "NETWORK",
              message:
                err instanceof Error ? err.message : "The connection failed",
            },
          });
        })
        .finally(() => {
          // This stream is over (settled, failed, or aborted) — allow the next
          // send. A superseded stream clearing the flag is harmless: a newer send
          // already set its own.
          buffer.flush();
          ac.signal.removeEventListener("abort", buffer.flush);
          if (streamSeqRef.current === seq) sendingRef.current = false;
          if (abortRef.current === ac) abortRef.current = null;
        });
    }


async function confirmAssistantChatProposal(proposal: PendingProposal, { dispatch, confirmingRef,
  setConfirmingIds, confirmSeqRef, clientRef, onWorkflowMutationRef,
  onSettledRef }: { dispatch: (action: Parameters<typeof assistantReducer>[1]) => void;
  confirmingRef: { current: Set<string> }; setConfirmingIds: (ids: ReadonlySet<string>) => void;
  confirmSeqRef: { current: number };
    clientRef: { current: ReturnType<typeof useAssistantClient> }; onWorkflowMutationRef: { current: UseAssistantChatOptions['onWorkflowMutation'] };
    onSettledRef: { current: UseAssistantChatOptions['onActionSettled'] } }) {
    const pid = proposal.proposalId;
    if (!pid) {
      dispatch({
        type: "proposal_resolved",
        callId: proposal.callId,
        status: null,
        error: {
          code: "TOOL_FAILED",
          message: "This action can no longer be confirmed.",
        },
      });
      return;
    }

    // Guard against a double-click issuing a duplicate execute for the same
    // proposal — the second would otherwise hit PROPOSAL_ALREADY_CONSUMED and
    // overwrite the first's success with an error.
    if (confirmingRef.current.has(pid)) return;
    confirmingRef.current.add(pid);
    setConfirmingIds(new Set(confirmingRef.current));

    // Snapshot the conversation generation; if a user switch or reset replaces
    // the conversation while this request is in flight, the late response must
    // not land in the new conversation.
    const seq = confirmSeqRef.current;
    try {
      const result = await clientRef.current.confirmProposal(pid);
      // Told on a failure too, since one approval can change two things and the
      // first may have happened. Told even when the person has moved on to a new
      // chat: the page beside it still shows what changed.
      onSettledRef.current?.(proposal.name);
      if (confirmSeqRef.current !== seq) return;
      // A RETRYABLE failure (the workflow references an integration that isn't
      // connected): the server re-opened the proposal, so KEEP the card and show
      // the reason on it. The user connects the integration (the card's Connect
      // button) and confirms again — no need to re-ask the assistant.
      if (result.ok && result.retryable) {
        const { error } = resolveConfirmation(proposal.name, result);
        dispatch({
          type: "proposal_retry_failed",
          callId: proposal.callId,
          message:
            error?.message ??
            "Connect the required integration, then confirm again.",
        });
        return;
      }
      const { statusText, error } = resolveConfirmation(
        proposal.name,
        result,
        proposal.display?.done,
      );
      // On a clean success, retain the tool's output on the resolving status
      // message so the transcript can render a host card for it (e.g. a one-time
      // API-key reveal). Only for an ok, non-error confirm — a domain failure
      // (error != null) carries no result to show. The output lives ONLY in the
      // in-memory transcript: it is never persisted (the transcript isn't cached)
      // and never sent back to the model, so a one-time secret is shown once and
      // gone on reload. `describeOutcome` always yields a non-empty statusText on
      // success, so `status` is present to carry the result.
      const status = statusText ? statusMessage(statusText) : null;
      if (status && result.ok && !error) {
        const confirmed: ConfirmedResult = {
          name: proposal.name,
          output: result.output,
          args: proposal.args,
        };
        status.result = confirmed;
      }
      dispatch({
        type: "proposal_resolved",
        callId: proposal.callId,
        status,
        error,
      });
      // A successful workflow mutation won't show on an already-open Workflows
      // page (it fetches on mount and shares no cache) — signal it to refetch.
      // `error === null` is the clean-success signal from resolveConfirmation.
      if (!error && WORKFLOW_MUTATING_TOOLS.has(proposal.name)) {
        onWorkflowMutationRef.current?.();
      }
    } catch (err) {
      if (confirmSeqRef.current !== seq) return;
      // confirmProposal returns a typed outcome rather than throwing, but guard
      // anyway: an unexpected throw must still clear the card and surface an
      // error instead of escaping as an unhandled rejection.
      dispatch({
        type: "proposal_resolved",
        callId: proposal.callId,
        status: null,
        error: {
          code: "TOOL_FAILED",
          message:
            err instanceof Error
              ? err.message
              : "The action could not be completed",
        },
      });
    } finally {
      // Only touch the in-flight set if this confirmation still owns the
      // conversation; a switch/reset already cleared it.
      if (confirmSeqRef.current === seq) {
        confirmingRef.current.delete(pid);
        setConfirmingIds(new Set(confirmingRef.current));
      }
    }
  }


async function connectAssistantChatRequirement(proposal: PendingProposal,
  requirement: ConnectionRequirement, { onConnectRequirementRef, confirmSeqRef,
  dispatch }: { onConnectRequirementRef: { current: UseAssistantChatOptions['onConnectRequirement'] };
  confirmSeqRef: { current: number }; dispatch: (action: Parameters<typeof assistantReducer>[1]) => void }) {
      const handler = onConnectRequirementRef.current;
      if (!handler) return;
      // Guard the flip against a conversation swap: if a user switch, reset, or
      // thread switch replaces the conversation while the host's connect UI is
      // open, the late result must not flip a requirement on a card that no
      // longer belongs to this conversation. `confirmSeqRef` is the shared
      // conversation generation those transitions bump; a send can't race here
      // because sending is blocked while a proposal is pending.
      const seq = confirmSeqRef.current;
      // The handler is a host boundary: a rejection (or a malformed resolution)
      // must not escape as an unhandled rejection through the card's fire-and-
      // forget call. Swallow it and leave the requirement unconnected — the
      // host owns surfacing its own connect errors, and Confirm re-checks
      // server-side regardless.
      let result: ConnectRequirementResult | undefined;
      try {
        result = await handler(requirement);
      } catch {
        return;
      }
      if (confirmSeqRef.current !== seq) return;
      if (result?.connected) {
        dispatch({
          type: "requirement_connected",
          callId: proposal.callId,
          provider: requirement.provider,
          kind: requirement.kind,
        });
      }
    }


function switchAssistantChatThread(threadId: string, { stateRef, userIdRef, streamSeqRef,
  confirmSeqRef, abortActiveStream, clearPendingQueuedSend, sendingRef, confirmingRef,
  setConfirmingIds, dispatch, setRestoringBoth, selectedModelRef, historyAbortRef,
  clientRef }: { stateRef: { current: AssistantState }; userIdRef: { current: string | null };
  streamSeqRef: { current: number }; confirmSeqRef: { current: number };
  abortActiveStream: () => void; clearPendingQueuedSend: () => void;
  sendingRef: { current: boolean }; confirmingRef: { current: Set<string> };
  setConfirmingIds: (ids: ReadonlySet<string>) => void;
  dispatch: (action: Parameters<typeof assistantReducer>[1]) => void;
  setRestoringBoth: (value: boolean) => void; selectedModelRef: { current: string | null };
  historyAbortRef: { current: AbortController | null }; clientRef: { current: ReturnType<typeof useAssistantClient> } }) {
      const current = stateRef.current;
      const uid = userIdRef.current;
      if (current.ownerId !== uid) return;
      if (threadId === current.threadId) return;
      // Refuse while a turn is streaming or a proposal is awaiting confirmation —
      // the same guard `send` uses. Navigating away would abandon the live turn /
      // unresolved proposal; the user finishes it, or "New chat" is the explicit
      // discard. The DISABLED switcher in the UI is the primary guard; this is the
      // backstop, so it silently no-ops by design for a programmatic/keyboard
      // caller that bypasses the disabled state.
      if (
        current.status === "streaming" ||
        current.pendingProposals.length > 0
      ) {
        return;
      }
      streamSeqRef.current += 1;
      confirmSeqRef.current += 1;
      abortActiveStream();
      clearPendingQueuedSend();
      sendingRef.current = false;
      confirmingRef.current.clear();
      setConfirmingIds(EMPTY_IDS);
      dispatch({ type: "switch_thread", threadId });
      // Hold the composer closed until the transcript loads — a send before then
      // would run a turn against context the user can't yet see.
      setRestoringBoth(true);
      // Persist the new active thread now so a reload before the next turn restores
      // it (the settled-save effect also covers it). Keep the current model choice.
      saveThread(uid, { threadId, model: selectedModelRef.current });
      // Load the chosen thread's transcript, superseding any in-flight history
      // fetch. restore_history only applies on a matching idle owner+thread, so a
      // mid-load send or a second switch can't be clobbered by this response.
      const ac = new AbortController();
      historyAbortRef.current?.abort();
      historyAbortRef.current = ac;
      void restoreAssistantThreadHistory(clientRef.current, uid, threadId, ac, dispatch, () => {
            dispatch({ type: "history_failed", ownerId: uid, threadId,
              error: { code: "HISTORY_LOAD_FAILED", message: "Couldn't load that conversation. You're in a new chat — reopen it from history to try again." } });
          }, () => setRestoringBoth(false));
    }


function sendAssistantChatMessage(message: string, options: AssistantSendOptions | undefined,
  { sendingRef, pendingQueuedSendRef, stateRef, userIdRef, restoringRef, selectedModelRef,
  startChatStream }: { sendingRef: { current: boolean };
  pendingQueuedSendRef: { current: PendingQueuedSend | null }; stateRef: { current: AssistantState };
  userIdRef: { current: string | null }; restoringRef: { current: boolean };
  selectedModelRef: { current: string | null }; startChatStream: (text: string,
  deliveryMode: AssistantDeliveryMode | undefined, model: string | undefined, threadId: string | undefined) => void }) {
    const deliveryMode = options?.deliveryMode;
    const shouldQueue = deliveryMode === "queue";
    // Synchronous in-flight guard — closes the window where two submits in the
    // same tick both read a not-yet-committed `idle` status and start two
    // billable streams. Explicit queue is allowed through so the server can
    // append it behind the active response instead of forcing products to guard.
    if (sendingRef.current && !shouldQueue) return;
    if (!shouldQueue && pendingQueuedSendRef.current) return;
    // Single-slot hold: the server owns queue ordering; the hook only stores one
    // follow-up until the active turn settles.
    if (shouldQueue && pendingQueuedSendRef.current) return;
    const text = message.trim();
    const current = stateRef.current;
    // Refuse if the loaded conversation doesn't belong to the current user. This
    // only differs for the brief committed frame between an auth change and the
    // hydrate that follows it, where `current` still holds the prior user's
    // thread — sending then would attach this message to that thread id.
    if (current.ownerId !== userIdRef.current) return;
    // Refuse while a switched-to thread's transcript is still loading — sending
    // now would run a turn against context the user can't see yet.
    if (restoringRef.current) return;
    // Refuse while a turn is streaming unless the caller explicitly queues the
    // text behind it, or while a mutating proposal is awaiting the user's
    // decision — a new turn must not abandon an unresolved proposal.
    if (!text) return;
    if (current.pendingProposals.length > 0) return;
    if (current.status === "streaming") {
      if (!shouldQueue) return;
      pendingQueuedSendRef.current = {
        ownerId: current.ownerId,
        text,
        model: selectedModelRef.current ?? undefined,
      };
      return;
    }

    startChatStream(
      text,
      deliveryMode,
      selectedModelRef.current ?? undefined,
      current.threadId ?? undefined,
    );
  }


/** Shared response handling; mount and explicit-switch callers retain their own failure policy.
 *  While the last question is still being answered, asks again until it is. */
async function restoreAssistantThreadHistory(client: ReturnType<typeof useAssistantClient>,
  ownerId: string | null, threadId: string, ac: AbortController,
  dispatch: (action: Parameters<typeof assistantReducer>[1]) => void, onLoadError?: () => void, onSettled?: () => void): Promise<void> {
  let answering = false;
  let misses = 0;
  do {
    const result = await client.fetchThreadHistory(threadId, ac.signal)
      .catch(() => ({ status: "error" as const }));
    if (ac.signal.aborted) return;
    if (result.status === "ok") {
      if (answering || result.messages.length > 0 || result.proposals.length > 0) {
        dispatch({ type: "restore_history", ownerId, threadId, messages: result.messages,
          proposals: result.proposals, answering: result.answering });
      }
      answering = result.answering === true;
      misses = 0;
    } else if (result.status === "gone") {
      dispatch({ type: "thread_gone", ownerId, threadId });
      answering = false;
    } else if (!answering) {
      onLoadError?.();
    } else if (++misses === ANSWER_POLL_MISSES) {
      dispatch({ type: "history_failed", ownerId, threadId, error: { code: "ANSWER_UNREACHABLE",
        message: "Lost the connection while waiting for that answer. Load the page again to see it." } });
      answering = false;
    }
    onSettled?.();
    if (answering) await pause(ANSWER_POLL_MS, ac.signal);
  } while (answering && !ac.signal.aborted);
}


function resetAssistantChat({ streamSeqRef, confirmSeqRef, abortActiveStream,
  clearPendingQueuedSend, historyAbortRef, setRestoringBoth, sendingRef, confirmingRef,
  setConfirmingIds, dispatch }: { streamSeqRef: { current: number };
  confirmSeqRef: { current: number }; abortActiveStream: () => void;
  clearPendingQueuedSend: () => void; historyAbortRef: { current: AbortController | null };
  setRestoringBoth: (value: boolean) => void; sendingRef: { current: boolean };
  confirmingRef: { current: Set<string> }; setConfirmingIds: (ids: ReadonlySet<string>) => void; dispatch: (action: Parameters<typeof assistantReducer>[1]) => void }) {
    streamSeqRef.current += 1;
    confirmSeqRef.current += 1;
    abortActiveStream();
    clearPendingQueuedSend();
    historyAbortRef.current?.abort();
    setRestoringBoth(false);
    sendingRef.current = false;
    confirmingRef.current.clear();
    setConfirmingIds(EMPTY_IDS);
    dispatch({ type: "reset" });
  }


function selectAssistantChatModel(model: string | null, { selectedModelRef, setSelectedModel,
  userIdRef, stateRef }: { selectedModelRef: { current: string | null };
  setSelectedModel: (model: string | null) => void; userIdRef: { current: string | null }; stateRef: { current: AssistantState } }) {
    selectedModelRef.current = model;
    setSelectedModel(model);
    // Same owner guard the persistence effect uses: in the window between an auth
    // change and the hydrate that follows it, stateRef still holds the prior
    // user's thread while userIdRef already points to the new user. Persisting
    // then would write the new user's model (and the OLD user's thread id) under
    // a mismatched key. Skip it — the state still updates, and the next settled
    // save persists it once the owner is consistent.
    const currentUserId = userIdRef.current;
    if (stateRef.current.ownerId === currentUserId) {
      saveThread(currentUserId, {
        threadId: stateRef.current.threadId,
        model,
      });
    }
  }


function hydrateAssistantChatOwner({ hydratedUserRef, userId, streamSeqRef, confirmSeqRef,
  abortActiveStream, clearPendingQueuedSend, historyAbortRef, setRestoringBoth, sendingRef,
  confirmingRef, setConfirmingIds, selectedModelRef, setSelectedModel,
  dispatch }: { hydratedUserRef: { current: string | null }; userId: string | null;
  streamSeqRef: { current: number }; confirmSeqRef: { current: number };
  abortActiveStream: () => void; clearPendingQueuedSend: () => void;
  historyAbortRef: { current: AbortController | null }; setRestoringBoth: (value: boolean) => void;
  sendingRef: { current: boolean }; confirmingRef: { current: Set<string> };
  setConfirmingIds: (ids: ReadonlySet<string>) => void; selectedModelRef: { current: string | null };
  setSelectedModel: (model: string | null) => void; dispatch: (action: Parameters<typeof assistantReducer>[1]) => void }) {
    if (hydratedUserRef.current === userId) return;
    streamSeqRef.current += 1;
    confirmSeqRef.current += 1;
    abortActiveStream();
    clearPendingQueuedSend();
    // Abort a pending thread-history load and re-open the composer so a switch
    // that was mid-restore for the prior user doesn't leave the new user's
    // conversation wedged closed.
    historyAbortRef.current?.abort();
    setRestoringBoth(false);
    sendingRef.current = false;
    confirmingRef.current.clear();
    setConfirmingIds(EMPTY_IDS);
    hydratedUserRef.current = userId;
    // Load the new user's own model preference (the prior user's must not carry
    // over). The ref is updated synchronously so a send on this commit reads it.
    const nextModel = loadThread(userId).model;
    selectedModelRef.current = nextModel;
    setSelectedModel(nextModel);
    dispatch({
      type: "hydrate",
      ownerId: userId,
      threadId: loadThread(userId).threadId,
      messages: [],
    });
  }


function persistAssistantChatSelection({ state, userIdRef,
  selectedModelRef }: { state: AssistantState; userIdRef: { current: string | null }; selectedModelRef: { current: string | null } }) {
    // Skip while the data's owner doesn't match the live user — the window
    // between an auth change and the hydrate that follows it. `selectedModelRef`
    // lives outside the reducer, so it can already hold the NEW user's preference
    // while `state.ownerId` still holds the OLD user's id; persisting then would
    // write the new user's model under the old user's key. The owner guard closes
    // that cross-account write, matching the same pattern `send`/`confirm` use.
    if (state.ownerId !== userIdRef.current) return;
    saveThread(state.ownerId, {
      threadId: state.threadId,
      model: selectedModelRef.current,
    });
    // `selectedModel` is intentionally NOT a dependency: a model-only change is
    // persisted immediately by `setModel` itself, so this effect only needs to
    // re-run on the conversation transitions above. If that direct persist is
    // ever removed, add `selectedModel` here.
  }


async function cancelAssistantChatProposal(proposal: PendingProposal, { dispatch, confirmingRef,
  setConfirmingIds, confirmSeqRef, clientRef }: { dispatch: (action: Parameters<typeof assistantReducer>[1]) => void;
  confirmingRef: { current: Set<string> }; setConfirmingIds: (ids: ReadonlySet<string>) => void;
  confirmSeqRef: { current: number }; clientRef: { current: ReturnType<typeof useAssistantClient> } }) {
    const pid = proposal.proposalId;
    // Once an answer is in flight the action may already be running server-side —
    // ignore a cancel click that races it, so the transcript can't show both
    // "cancelled" and the action's success.
    if (pid && confirmingRef.current.has(pid)) return;
    let result: CancelResult = { ok: true, cancelled: true };
    if (pid && clientRef.current.cancelProposal) {
      confirmingRef.current.add(pid);
      setConfirmingIds(new Set(confirmingRef.current));
      const seq = confirmSeqRef.current;
      result = await clientRef.current.cancelProposal(pid).catch(() => ({ ok: false as const }));
      // Another chat or person has this panel now; the set was cleared with it.
      if (confirmSeqRef.current !== seq) return;
      confirmingRef.current.delete(pid);
      setConfirmingIds(new Set(confirmingRef.current));
    }
    // The server still holds the card, so it stays here too.
    if (!result.ok) {
      dispatch({
        type: "proposal_retry_failed",
        callId: proposal.callId,
        message: "The cancel didn't go through, so this is still open. Try again.",
      });
      return;
    }
    dispatch({
      type: "proposal_resolved",
      callId: proposal.callId,
      status: {
        ...statusMessage(result.cancelled
          ? "Cancelled. Nothing changed."
          : "This card was already answered, or its time ran out."),
        quiet: true,
      },
      error: null,
    });
  }
