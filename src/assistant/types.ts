/**
 * Wire + UI types for the in-app assistant panel. The wire shapes mirror the
 * SSE contract emitted by `POST /v1/assistant/chat` (platform-api
 * `routes/assistant.ts`). Drift here only mis-renders the client; the server
 * is the source of truth for what it accepts and emits.
 */

import type { ReactNode } from "react";

/** Define delivery modes for assistant interaction as either steering or queue */
export type AssistantDeliveryMode = "steering" | "queue";

/**
 * The page the user has open while talking to the assistant. The panel header
 * shows `label`, and every turn sends the whole object so the model answers
 * about the same page the header names. Ids are the ones the assistant's tools
 * accept (e.g. `{ workflowId, runId }`), so "this run" resolves without asking.
 */
export interface AssistantPageContext {
  /** Short name of what is open, e.g. "nightly-ping · run 3f2a1c". */
  label: string;
  /** In-app path of the page, e.g. "/app/workflows/wf_1/runs/wfrun_2". */
  path: string;
  /** Tool-facing ids of the objects on the page. */
  ids?: Record<string, string>;
}

/** Request body for `POST /api/v1/assistant/chat`. */
export interface ChatRequest {
  message: string;
  /** How to deliver text when a session may already be active. Defaults to steering. */
  deliveryMode?: AssistantDeliveryMode;
  /** Model slug to run this turn against; omit to use the server default. */
  model?: string;
  /** Omit to start a new thread; pass to continue an existing one. */
  threadId?: string;
  /** Per-turn idempotency key — guards against double-charge on retry. */
  turnKey?: string;
  /** The page the user has open; omitted when the host names none. */
  context?: AssistantPageContext;
  /** The user's IANA time zone, so "yesterday" means their yesterday. The
   *  client fills it in from the browser. */
  timeZone?: string;
}

// --- Server SSE event payloads (one per `event:` name) ----------------------

/** Describe the structure of data representing a thread event with optional model information */
export interface ThreadEventData {
  threadId: string;
  turnId: string;
  /** The model slug this turn ran against, when the server reports it. */
  model?: string | null;
}

/** Define data structure representing a delta event with associated text content */
export interface DeltaEventData {
  text: string;
}

/** A chunk of the model's reasoning/thinking, streamed BEFORE the answer for
 *  reasoning models. Surfaced as a dim "thinking" block so a long reasoning gap
 *  doesn't read as a frozen panel. Absent for non-reasoning models. */
export interface ReasoningEventData {
  partId?: string;
  text: string;
}

/** Emitted when a read-only tool STARTS running, before its result. Lets the
 *  panel show live "running <tool>…" progress instead of a silent gap. */
export interface ToolCallEventData {
  callId: string;
  name: string;
  /** The parsed arguments the agent invoked the tool with. Lets a renderer show
   *  exactly what was called. Omitted by servers predating the field. */
  args?: Record<string, unknown>;
}

/** Describe event data emitted after a tool execution completes with success or error details */
export interface ToolResultEventData {
  callId: string;
  name: string;
  ok: boolean;
  output?: unknown;
  error?: { code: string; message: string };
}

/** What kind of connection a requirement names — drives the card's label and
 *  connect target. "integration" is an OAuth/api-key connection on the
 *  integrations page; "github_app" is the GitHub App installed on the repo (the
 *  event source for a GitHub trigger), connected via the App install flow. */
export type ConnectionRequirementKind = "integration" | "github_app";

/** Names one requirement in the same list, by its (provider, kind) identity. */
export interface ConnectionRequirementRef {
  provider: string;
  kind: ConnectionRequirementKind;
}

/** A connection a proposed workflow references, and whether the user has it
 *  connected right now. Surfaced on an authoring proposal so the card can show
 *  what must be connected — and WHERE — before the workflow can be created. */
export interface ConnectionRequirement {
  provider: string;
  connected: boolean;
  /** What must be connected. Absent on proposals predating the field — treated
   *  as "integration" by the card. */
  kind?: ConnectionRequirementKind;
  /** Where the user connects this requirement, supplied by the server (the
   *  GitHub App install URL is deploy config the client can't derive). Null when
   *  there's no link to offer (e.g. a github_app requirement on a deploy with no
   *  app slug); the card then shows the requirement without a connect link. */
  connectUrl?: string | null;
  /**
   * Another requirement in the SAME list that must be satisfied before this one
   * can be, supplied by the server. A GitHub App installation is claimed
   * through the user's own GitHub OAuth token, so the install is refused while
   * that connection is missing — the card withholds a connect that could only
   * end that way, and names the step that comes first instead.
   *
   * The server lists a prerequisite BEFORE the requirement naming it. Absent on
   * proposals predating the field, and on a requirement nothing blocks.
   */
  prerequisite?: ConnectionRequirementRef | null;
}

/**
 * Outcome of a host-driven, in-place connect for a single proposal requirement
 * (see {@link AssistantDockProps.onConnectRequirement}). The host owns the whole
 * connect experience — an OAuth popup, an api-key entry modal, an app install,
 * and any error surfacing — and the assistant stays agnostic to how it happens:
 * the host reports back only whether the requirement is now satisfied, which the
 * card uses to flip that requirement to connected without a reload. `connected:
 * false` (a failed or cancelled connect) leaves the card unchanged so the user
 * can retry.
 */
export interface ConnectRequirementResult {
  connected: boolean;
}

/**
 * What an approval card says, written by the server from the live resource. A
 * card without one is described from the tool's name and arguments.
 */
export interface ProposalDisplay {
  /** The action, naming what it acts on: "Delete checkout-api". */
  title: string;
  /** The approve button: "Delete". */
  confirmLabel: string;
  /** What changes, one line each; `before` is what it is now. */
  rows?: Array<{ label: string; before?: string; value: string }>;
  /** Text the action saves and later runs, shown whole. */
  code?: string;
  /** The action cannot be undone, so the card asks a second time. */
  destructive?: boolean;
  /** What the transcript says once it has run: "Deleted checkout-api." */
  done?: string;
}

/** Describe the data structure for events proposing tool usage with optional integration requirements */
export interface ToolProposalEventData {
  /** Null only if the server has no proposal store wired (tools then unusable). */
  proposalId: string | null;
  callId: string;
  name: string;
  args: unknown;
  /** The card's words, when the server writes them. */
  display?: ProposalDisplay;
  /** Present on a workflow-authoring proposal: the integrations it references
   *  and their current connection status. Omitted for non-authoring tools. */
  requirements?: ConnectionRequirement[];
}

/** Describe usage event data including tokens, cost, balance, duration, and replay status */
export interface UsageEventData {
  promptTokens: number | null;
  completionTokens: number | null;
  costUsd: number | null;
  balanceUsd: number | null;
  /** Wall-clock duration of the turn in milliseconds, when the server measures
   *  it. Drives the renderer's tokens/sec figure. Omitted by older servers. */
  durationMs?: number | null;
  /** True when a completed turn was replayed from storage (no charge). */
  replayed?: boolean;
}

/** Describe the data emitted when a process turn completes including status and optional flags */
export interface DoneEventData {
  turnId: string;
  status: string;
  /** True when a mutating tool was proposed and is awaiting confirmation. */
  proposed?: boolean;
  /** True when the agentic loop hit its tool-round cap. */
  capped?: boolean;
}

/** Describe error event data including code and message fields */
export interface ErrorEventData {
  code: string;
  message: string;
  /** The server answered the send with an error instead of a stream, so there
   *  is no reply. The words go back to the composer. */
  refused?: true;
}

/** Discriminated union the stream reader hands to the reducer. */
export type AssistantStreamEvent =
  | { type: "thread"; data: ThreadEventData }
  | { type: "delta"; data: DeltaEventData }
  | { type: "reasoning"; data: ReasoningEventData }
  | { type: "tool_output"; data: { callId: string; output: string } }
  | { type: "tool_call"; data: ToolCallEventData }
  | { type: "tool_result"; data: ToolResultEventData }
  | { type: "tool_proposal"; data: ToolProposalEventData }
  | { type: "usage"; data: UsageEventData }
  | { type: "done"; data: DoneEventData }
  | { type: "error"; data: ErrorEventData };

// --- UI model ---------------------------------------------------------------

/** A `tool` message is the inline activity chip for a read-only tool the agent
 *  ran during a turn (e.g. "Validating workflow… ✓"). */
export type ChatRole = "reasoning" | "user" | "assistant" | "status" | "tool";

/** Live status of a tool-activity chip. */
export type ToolActivityStatus = "running" | "ok" | "failed";

/** The outcome of a finished read-only tool, retained on the chip so a renderer
 *  can show the result body (not just the name + status). Mirrors the
 *  `tool_result` event: a success carries the tool's `result`; a failure carries
 *  the error. Absent while the tool is still running. */
export type ToolOutcome =
  | { ok: true; result?: unknown }
  | { ok: false; error?: { code: string; message: string } };

/**
 * The result of a CONFIRMED mutating tool, retained on the resolving `status`
 * message so a host can render it prominently (e.g. a one-time API-key reveal).
 *
 * SECURITY: `output` may carry a one-time secret (e.g. a freshly minted API
 * key). It lives ONLY in the in-memory transcript for the session — the message
 * transcript is deliberately never cached (see `persistence.ts`) and is never
 * sent back to the model (a turn request carries only the new user text, see
 * {@link ChatRequest}). So the secret is shown once and is gone on reload,
 * matching how a dedicated create-key page reveals a key exactly once. A host
 * renderer must uphold the same contract: reveal-on-demand, never persist it.
 */
export interface ConfirmedResult {
  /** The confirmed tool's name (e.g. "create_api_key"). */
  name: string;
  /** The tool's raw output. May contain a one-time secret — see the type doc. */
  output: unknown;
  /** The arguments the action was confirmed with, for a renderer that needs them
   *  (e.g. the key's name). */
  args?: unknown;
}

/** Define the structure and properties of a chat message including optional tool activity details */
export interface ChatMessage {
  id: string;
  role: ChatRole;
  partId?: string;
  text: string;
  /** Set on a `status` message that reports no success, such as a cancelled
   *  action, so it carries no tick. */
  quiet?: boolean;
  /** Present only on `tool` messages — the activity's tool name, the arguments it
   *  was called with, its state, and (once finished) its outcome. */
  tool?: {
    name: string;
    status: ToolActivityStatus;
    args?: Record<string, unknown>;
    output?: string;
    outcome?: ToolOutcome;
  };
  /** Present only on a `status` message that resolved a confirmed mutating tool
   *  which returned a renderable result — carries that result so the transcript
   *  can render a host-supplied card (e.g. a one-time key reveal) next to the
   *  status line. See {@link ConfirmedResult} for the one-time-secret contract. */
  result?: ConfirmedResult;
}

/** A mutating action the assistant proposed, awaiting the user's confirmation. */
export interface PendingProposal {
  proposalId: string | null;
  callId: string;
  name: string;
  args: unknown;
  /** The card's words, when the server writes them. */
  display?: ProposalDisplay;
  /** Integration requirements for a workflow-authoring proposal (each provider
   *  + whether it's connected); omitted for non-authoring proposals. */
  requirements?: ConnectionRequirement[];
  /** Inline error shown ON the card after a RETRYABLE confirm failure (an
   *  unconnected integration): the card stays so the user can connect and
   *  confirm again. Null/absent when the card has not failed a retry. */
  retryError?: string | null;
}

/** Describe usage cost, balance, token counts, duration, and replay status for a settled turn */
export interface UsageInfo {
  costUsd: number | null;
  balanceUsd: number | null;
  /** Token counts + wall-clock duration for the settled turn, when the server
   *  reports them — drive per-message tokens/sec + cost in a renderer. Optional
   *  so a consumer constructing this on the prior `{ costUsd, balanceUsd,
   *  replayed }` shape stays valid; a renderer treats a missing value as null. */
  promptTokens?: number | null;
  completionTokens?: number | null;
  durationMs?: number | null;
  replayed: boolean;
}

/**
 * The transcript slice the panel hands `AssistantTranscript`: the reducer's
 * messages plus turn-level state, and the panel's bound `renderProposal`, which
 * returns the proposal card wired to the panel's confirm/cancel flow.
 */
export interface AssistantTranscriptView {
  messages: ChatMessage[];
  /** The current turn's reasoning/thinking text, if any (streamed before the
   *  answer for reasoning models). */
  reasoning: string | null;
  /** Id of the assistant message currently accumulating deltas, if any. */
  streamingId: string | null;
  /** Model slug the current/most-recent turn ran against, or null. */
  model: string | null;
  /** True while a turn is streaming. */
  isStreaming: boolean;
  /** True while the agent is working but has produced no visible output yet
   *  (drives a "thinking" affordance). */
  isThinking: boolean;
  pendingProposals: PendingProposal[];
  /** Cost/tokens/duration for the most recently settled turn, or null before any
   *  turn settles. Optional so a host predating the field stays a valid consumer;
   *  a renderer treats a missing value the same as null. */
  usage?: UsageInfo | null;
  /** The panel's bound proposal card for a pending proposal — render it where the
   *  confirm/cancel UI should appear. */
  renderProposal: (proposal: PendingProposal) => ReactNode;
}
