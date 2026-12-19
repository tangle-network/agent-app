/** Message-thread composition and per-message presentation. */
import { useCallback, useEffect, useMemo, useRef, useState, memo, type ReactNode } from 'react'
import { isViewerMessage, MessageAuthor, partitionBySpeaker, SpeakerHeader, TRANSCRIPT_TEXT, type SpeakerPart } from '@tangle-network/ui/chat'
import { Markdown } from '@tangle-network/ui/markdown'
import type { ChatAuthor } from '@tangle-network/ui/types'
import { POPOVER_OPTION_FOCUS } from './controls'
import { DurableChatCards, type DurableChatCardsProps } from './durable-chat-cards'
import { attachmentPartsFromMessageParts, type ChatAttachmentPart } from './chat-attachments'
import { MessageAttachments } from './message-attachments'
import { WorkProductCard, workProductPartsFromMessageParts } from './work-product'
import type { WorkProductPersistedPart } from '../work-product/types'
import type { TurnPhaseData } from '../chat-routes/turn-progress'
import { TurnProgress } from './turn-progress'
import { ReasoningRow } from './reasoning-row'
import { ThinkingRow as TimelineThinkingRow } from './tool-renders/activity-row'
import { useChatScroll, useMessageFollow } from './chat-scroll'

import type { CatalogModel } from '../runtime/model-catalog'
import type { ChatMessageSegment, ChatToolCallInfo, ChatTryAgainInput, ChatUiMessage, ProposalApprovalHandlers, ToolDetailRenderers } from './chat-message-types'
import type { ChatMessagesProps } from './chat-message-types'
import type { ComposerSendResult } from './chat-composer-types'
import { failedAnswerQuestions } from './failed-answer'
import { ChatEmptyState } from './chat-empty-state'
import { chatReasoningFromParts } from './chat-stream'
import { segmentsFromParts, toolCallsFromParts } from './message-projection'
import { formatModelCost, formatTokensPerSecond } from './chat-message-metrics'
import { AnswerText, SegmentedBody } from './chat-message-body'
import { ToolCallCard } from './chat-tool-call'

const EMPTY_MODELS: CatalogModel[] = []

/** One answer of a turn answered by several agents: its responder and the stored row it was split from. */
type SpokenMessage = ChatUiMessage & { speaker?: SpeakerPart; splitFrom?: string }

/** A turn addressed to several agents is one stored row with a speaker part
 *  before each answer; the transcript draws each answer as its own row under
 *  its responder, in stored order. A split row holds only its responder's
 *  parts, so its reasoning and tool timeline are rebuilt from them; the whole
 *  row's views never apply to one share. Other rows pass through untouched. */
function splitBySpeaker(rows: readonly ChatUiMessage[]): SpokenMessage[] {
  return rows.flatMap((row): SpokenMessage[] => {
    const sections = row.role === 'assistant' && row.parts ? partitionBySpeaker(row.parts) : []
    if (!sections.some((section) => section.speaker)) return [row]
    return sections.map(({ speaker, parts }, index) => {
      const reasoning = chatReasoningFromParts(parts)
      const segments = segmentsFromParts(parts)
      return {
        ...row,
        id: `${row.id}#${index}:${speaker?.id ?? ''}`,
        splitFrom: row.id,
        ...(speaker ? { speaker } : {}),
        content: parts.flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : [])).join(''),
        parts,
        segments: segments.length > 0 ? segments : undefined,
        toolCalls: segments.length > 0 ? undefined : toolCallsFromParts(parts),
        reasoning: reasoning?.text,
        reasoningStartedAt: reasoning?.startedAt,
        reasoningEndedAt: reasoning?.endedAt,
      }
    })
  })
}

// ── Quiet chrome ────────────────────────────────────────────────────────────

/** Reserve space for controls even while hidden. The default is 18px.
 *  With reply actions, reserve larger targets and allow long metadata to wrap.
 *  The reveal is pure opacity to avoid layout shift. The row
 *  fades in on row hover/focus-within, staying visible on touch via
 *  `@media (hover: none)`. The fade is reduced-motion-guarded. Tabular figures
 *  keep the tok/s and cost columns from jittering as they change; no letter
 *  tracking — a meta lane is data, not an eyebrow. */
const QUIET_LANE =
  'mt-1 flex items-center text-xs tabular-nums text-muted-foreground opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100'
const QUIET_META_LANE_CLASS = `${QUIET_LANE} h-[18px] gap-2`
const REPLY_ACTIONS_CLASS = [
  QUIET_LANE,
  'min-h-7 flex-wrap gap-1 [overflow-wrap:anywhere] has-[audio]:opacity-100 has-[[role=alert]]:opacity-100 [@media(hover:none)]:min-h-10',
  '[&>button]:inline-flex [&>button]:size-7 [&>button]:shrink-0 [&>button]:items-center [&>button]:justify-center [@media(hover:none)]:[&>button]:size-10',
].join(' ')

/** The text a copy of the message should carry: the ordered text runs when the
 *  turn is segmented (they render in place of `content`), else `content`. */
function copyTextOf(msg: ChatUiMessage): string {
  const textRuns = msg.segments?.filter((s) => s.kind === 'text') ?? []
  if (textRuns.length > 0) return textRuns.map((s) => s.content).join('\n\n')
  return msg.content
}

/** Copies the message's plain text; swaps to a check for a beat on success.
 *  Quiet chrome only — labeled mode's meta line is information, not action. */
function CopyMessageButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current)
    },
    [],
  )
  const copy = () => {
    const clipboard = navigator.clipboard
    if (!clipboard) return
    void clipboard.writeText(text).then(
      () => {
        setCopied(true)
        if (timerRef.current !== null) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(() => setCopied(false), 1200)
      },
      () => {},
    )
  }
  return (
    <button
      type="button"
      onClick={copy}
      aria-label="Copy message"
      title="Copy message"
      className="rounded p-0.5 text-muted-foreground transition hover:bg-accent hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {copied ? (
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <polyline points="20 6 9 17 4 12" />
        </svg>
      ) : (
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <rect x="9" y="9" width="13" height="13" rx="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      )}
    </button>
  )
}

/** The Try again button's look: the stream error row's Retry, inside the notice. */
const TRY_AGAIN_BUTTON = `shrink-0 rounded border border-destructive/40 bg-card px-2 py-0.5 text-xs font-medium text-destructive transition hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-60 ${POPOVER_OPTION_FOCUS}`
const TRY_AGAIN_NOT_SENT = 'Your question was not sent again.'

type TryAgainState = { state: 'idle' | 'sending' | 'sent'; error?: string }

function lastErrorNoticeIndex(segments: readonly ChatMessageSegment[] | undefined): number {
  for (let index = (segments?.length ?? 0) - 1; index >= 0; index--) {
    const segment = segments![index]!
    if (segment.kind === 'notice' && segment.tone === 'error') return index
  }
  return -1
}

/** A failed answer's Try again inside its notice: sends the question again through the product, then reads "Sent
 *  again"; a refused send keeps the button and shows why. */
function TryAgainControl({ state, busy, onClick }: { state: TryAgainState; busy: boolean; onClick: () => void }) {
  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      {state.state === 'sent' ? (
        <span role="status" className="text-xs text-muted-foreground">Sent again</span>
      ) : (
        <button type="button" onClick={onClick} disabled={busy || state.state === 'sending'} className={TRY_AGAIN_BUTTON}>
          Try again
        </button>
      )}
      {state.error && <p role="alert" className="max-w-[16rem] text-right text-xs">{state.error}</p>}
    </div>
  )
}

function AssistantMessageImpl({
  msg,
  streaming,
  models,
  agentLabel,
  renderBody,
  approval,
  onToolCallClick,
  toolRenderers,
  tools,
  renderExtras,
  renderAssistantActions,
  durableCards,
  resolveAttachmentUrl,
  workProductCards,
  messageClassName,
  chrome,
  tryAgainQuestion,
  onTryAgain,
  tryAgainBusy = false,
}: {
  msg: SpokenMessage
  streaming: boolean
  models: CatalogModel[]
  agentLabel: string
  renderBody: (content: string) => ReactNode
  approval?: ProposalApprovalHandlers
  onToolCallClick?: (call: ChatToolCallInfo, message: ChatUiMessage) => void
  toolRenderers?: ToolDetailRenderers
  tools?: ChatMessagesProps['tools']
  renderExtras?: (message: ChatUiMessage) => ReactNode
  renderAssistantActions?: ChatMessagesProps['renderAssistantActions']
  durableCards?: Omit<DurableChatCardsProps, 'parts' | 'renderMarkdown'>
  resolveAttachmentUrl?: (part: ChatAttachmentPart) => string
  workProductCards?: { onOpen?: (part: WorkProductPersistedPart) => void }
  messageClassName: string
  chrome: 'labeled' | 'quiet'
  /** The viewer's question this failed answer may send again; absent offers no Try again. */
  tryAgainQuestion?: ChatUiMessage
  onTryAgain?: (input: ChatTryAgainInput) => ComposerSendResult
  tryAgainBusy?: boolean
}) {
  // With a registry, a producer that only sets `toolCalls` still renders its calls as timeline rows.
  const segments = msg.segments?.length || !tools || !msg.toolCalls?.length ? msg.segments : [
    ...msg.toolCalls.map((call): ChatMessageSegment => ({ kind: 'tool', call })),
    ...(msg.content ? [{ kind: 'text', content: msg.content } as ChatMessageSegment] : []),
  ]
  // "Has the answer started?" — true once any answer text exists, whether the
  // producer puts it in `content` (legacy) or in a text `segment`. Ends the
  // reasoning row's thinking state for a producer that sends no end time, so a
  // segmented message with `content: ''` doesn't read as perpetually
  // "Thinking…" after its answer segments are visible.
  const hasAnswerText = Boolean(msg.content || segments?.some(
    (s) => (s.kind === 'text' || s.kind === 'notice') && s.content.trim(),
  ))

  const inlineReasoning = Boolean(segments?.some((s) => s.kind === 'reasoning'))
  const [tryAgain, setTryAgain] = useState<TryAgainState>({ state: 'idle' })
  const sendAgain = async () => {
    if (!tryAgainQuestion || !onTryAgain) return
    setTryAgain({ state: 'sending' })
    try {
      const outcome = await onTryAgain({ answer: msg, question: tryAgainQuestion })
      setTryAgain(typeof outcome === 'object' && outcome !== null && outcome.ok === false
        ? { state: 'idle', error: outcome.error?.trim() || TRY_AGAIN_NOT_SENT }
        : { state: 'sent' })
    } catch (error) {
      setTryAgain({ state: 'idle', error: error instanceof Error && error.message.trim() ? error.message : TRY_AGAIN_NOT_SENT })
    }
  }
  // Drawn in the row's last error notice, which is what said the answer failed.
  const tryAgainAt = !streaming && ((tryAgainQuestion && onTryAgain) || tryAgain.state === 'sent')
    ? lastErrorNoticeIndex(segments)
    : -1
  const answerScroll = useChatScroll()
  const quiet = chrome === 'quiet'
  const actions = quiet ? renderAssistantActions?.(msg) : null
  const authorClassName = quiet ? 'mb-1.5' : undefined
  const author = msg.speaker ? (
    <SpeakerHeader speaker={msg.speaker} live={streaming} className={authorClassName} />
  ) : msg.author ? (
    <MessageAuthor author={msg.author} className={authorClassName} />
  ) : null
  return (
    <div data-chat-message="assistant" className={`mx-auto w-full max-w-3xl px-6 ${quiet ? 'group pb-1 pt-3' : 'py-3'}`}>
      {quiet && author}
      {!quiet && (
        <div
          className={`mb-1 flex ${author ? 'items-center' : 'items-baseline'} gap-2 text-xs tabular-nums text-muted-foreground`}
        >
          {author ?? <span className="font-semibold uppercase tracking-[0.05em]">{agentLabel}</span>}
          {msg.modelUsed && <span className="font-mono normal-case">{msg.modelUsed}</span>}
          {formatTokensPerSecond(msg) && <span>{formatTokensPerSecond(msg)}</span>}
          {formatModelCost(msg, models) && <span>{formatModelCost(msg, models)}</span>}
        </div>
      )}
      <div ref={msg.speaker ? answerScroll.viewportRef : undefined} className={msg.speaker ? 'agent-speaker-answer' : undefined} tabIndex={msg.speaker ? 0 : undefined} role={msg.speaker ? 'region' : undefined} aria-label={msg.speaker ? `Answer from ${msg.speaker.name}` : undefined}>
      <div ref={msg.speaker ? answerScroll.contentRef : undefined}>
      {tools && !inlineReasoning && msg.reasoning?.trim() ? (
        // With a registry, the thinking above a plain answer is the same row the timeline draws.
        <div className="mb-2">
          <TimelineThinkingRow
            text={msg.reasoning}
            startedAt={msg.reasoningStartedAt}
            endedAt={msg.reasoningEndedAt}
            live={streaming && !hasAnswerText && msg.reasoningEndedAt === undefined}
          />
        </div>
      ) : (
        <ReasoningRow
          className="mb-2"
          // Segments that carry the thinking in order draw it in place, so it is never shown twice.
          text={inlineReasoning ? '' : msg.reasoning ?? ''}
          startedAt={msg.reasoningStartedAt}
          endedAt={msg.reasoningEndedAt}
          thinking={streaming && !hasAnswerText && msg.reasoningEndedAt === undefined}
        />
      )}
      {segments && segments.length > 0 ? (
        <SegmentedBody
          segments={segments}
          msg={msg}
          streaming={streaming}
          showCaret={!msg.speaker}
          renderBody={renderBody}
          approval={approval}
          onToolCallClick={onToolCallClick}
          toolRenderers={toolRenderers}
          tools={tools}
          messageClassName={messageClassName}
          noticeActionIndex={tryAgainAt}
          noticeAction={tryAgainAt >= 0
            ? <TryAgainControl state={tryAgain} busy={tryAgainBusy} onClick={() => void sendAgain()} />
            : undefined}
        />
      ) : (
        <>
          <AnswerText
            content={msg.content}
            streaming={streaming}
            showCaret={!msg.speaker && streaming && !!msg.content && !msg.toolCalls?.length}
            renderBody={renderBody}
            messageClassName={messageClassName}
          />
          {msg.toolCalls && msg.toolCalls.length > 0 && (
            <div className="mt-2 flex flex-col gap-1.5">
              {msg.toolCalls.map((tc, index) => (
                <ToolCallCard
                  key={tc.id}
                  call={tc}
                  message={msg}
                  approval={approval}
                  onOpenRun={onToolCallClick}
                  renderers={toolRenderers}
                  staggerIndex={index}
                />
              ))}
            </div>
          )}
        </>
      )}
      {durableCards && msg.parts && (
        <DurableChatCards
          {...durableCards}
          parts={msg.parts}
          renderMarkdown={renderBody}
          className="mt-3"
        />
      )}
      {workProductCards &&
        workProductPartsFromMessageParts(msg.parts).map((part) => (
          <WorkProductCard
            key={`${part.ref.id}:${part.ref.version}`}
            part={part}
            onOpen={workProductCards.onOpen}
            className="mt-3"
          />
        ))}
      {renderExtras?.(msg)}
      {resolveAttachmentUrl && attachmentPartsFromMessageParts(msg.parts).length > 0 && (
        <div className="mt-2">
          <MessageAttachments
            parts={attachmentPartsFromMessageParts(msg.parts)}
            resolveFileUrl={resolveAttachmentUrl}
            justify="start"
          />
        </div>
      )}
      </div></div>
      {/* Copy and the reply's actions belong to a finished reply, not to a running turn. */}
      {quiet && !streaming && (
        <div
          data-testid="message-meta-lane"
          className={actions ? REPLY_ACTIONS_CLASS : QUIET_META_LANE_CLASS}
        >
          <CopyMessageButton text={copyTextOf(msg)} />
          {actions}
          {msg.modelUsed && <span className="font-mono">{msg.modelUsed}</span>}
          {formatTokensPerSecond(msg) && <span>{formatTokensPerSecond(msg)}</span>}
          {formatModelCost(msg, models) && <span>{formatModelCost(msg, models)}</span>}
        </div>
      )}
    </div>
  )
}

/**
 * Only the actively-streaming message changes per frame; historical messages
 * are referentially stable. `memo` keeps a stable `AssistantMessage` from
 * re-rendering (and re-running its markdown parse) when a sibling streams —
 * default shallow-equal prop comparison is exactly right here since every prop
 * is referentially stable except the one being streamed.
 */
const AssistantMessage = memo(AssistantMessageImpl)

/** Whole seconds elapsed while `active`, ticking once a second; counts from
 *  when `active` first turns true and freezes when it clears. Kept for
 *  existing consumers: `ReasoningRow` times reasoning from the stream's own
 *  start instead. */
export function useThinkingSeconds(active: boolean): number {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (!active) return
    // Reset on each (re)activation so a reused component resuming "thinking"
    // counts from 0 rather than showing the prior phase's stale elapsed time.
    setSeconds(0)
    const id = setInterval(() => setSeconds((s) => s + 1), 1000)
    return () => clearInterval(id)
  }, [active])
  return seconds
}

function ThinkingRow({ agentLabel, chrome = 'labeled', phase }: {
  agentLabel: string
  chrome?: 'labeled' | 'quiet'
  phase?: Pick<TurnPhaseData, 'message'> | null
}) {
  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-3">
      {chrome !== 'quiet' && (
        <p className="mb-1 text-xs font-semibold uppercase tracking-[0.05em] text-muted-foreground">{agentLabel}</p>
      )}
      <TurnProgress phase={phase} pendingMessage="Thinking…" className="text-[15px]" />
    </div>
  )
}

/** Top-level turn-failure row with an optional Retry — the affordance a failed
 *  stream otherwise lacks (the turn just stopped). */
function StreamErrorRow({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-3">
      <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
        <svg className="mt-0.5 h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8v4m0 4h.01" />
        </svg>
        <span className="min-w-0 flex-1 break-words">{message}</span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className={`shrink-0 rounded border border-destructive/40 bg-card px-2 py-0.5 text-xs font-medium text-destructive transition hover:bg-destructive/10 ${POPOVER_OPTION_FOCUS}`}
          >
            Retry
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * Someone other than the reader, in a thread several people share: start-
 * aligned under their avatar, name and role, on a card rather than the
 * reader's inverse fill, so "mine" and "theirs" differ before the names are
 * read. Mirrors the reader's bubble otherwise: the same width cap, the same
 * attachment row and, in quiet chrome, the same copy lane.
 */
function OtherPersonMessage({
  msg,
  author,
  quiet,
  messageClassName,
  resolveAttachmentUrl,
}: {
  msg: ChatUiMessage
  author: ChatAuthor
  quiet: boolean
  messageClassName: string
  resolveAttachmentUrl?: (part: ChatAttachmentPart) => string
}) {
  const attachments = resolveAttachmentUrl ? attachmentPartsFromMessageParts(msg.parts) : []
  return (
    <div className={`mx-auto w-full max-w-3xl px-6 ${quiet ? 'group pb-1 pt-3' : 'py-3'}`}>
      <div className={`w-fit ${quiet ? 'max-w-[72%]' : 'max-w-[85%]'}`}>
        <MessageAuthor author={author} className="mb-1.5" />
        <div
          className={`w-fit max-w-full rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-2.5 text-[hsl(var(--foreground))] ${quiet ? '' : 'rounded-tl-md '}${messageClassName}`}
        >
          <p className="whitespace-pre-wrap">{msg.content}</p>
        </div>
        {resolveAttachmentUrl && attachments.length > 0 && (
          <div className="mt-1.5">
            <MessageAttachments parts={attachments} resolveFileUrl={resolveAttachmentUrl} justify="start" />
          </div>
        )}
      </div>
      {quiet && (
        <div data-testid="message-meta-lane" className={`${QUIET_META_LANE_CLASS} justify-start`}>
          <CopyMessageButton text={msg.content} />
        </div>
      )}
    </div>
  )
}

const renderDefaultMarkdown = (content: string) => <Markdown>{content}</Markdown>

/**
 * The message thread: one centered column; user messages are right-aligned
 * bubbles with a User label; agent messages carry an Agent meta line with
 * model id, tokens/sec, and cost, plus a collapsible thinking section and
 * tool rows. `chrome="quiet"` opts into the label-free variant: the
 * label/meta row becomes a hover-revealed meta lane under each row.
 * A thread shared by several people passes each message's `author` and the
 * reader's `viewerId`: the reader's own messages stay right-aligned, everyone
 * else's are named, and a named agent replaces the agent label.
 */
export function ChatMessages({
  messages: storedMessages,
  followLatest = true,
  threadId,
  messageSize = 'default',
  chrome = 'labeled',
  models = EMPTY_MODELS,
  renderMarkdown,
  renderExtras,
  renderAssistantActions,
  durableCards,
  userLabel = 'User',
  agentLabel = 'Agent',
  loading,
  turnPhase,
  approval,
  onToolCallClick,
  toolRenderers,
  tools,
  error,
  onRetry,
  renderEmpty,
  emptyState,
  header,
  resolveAttachmentUrl,
  workProductCards,
  viewerId,
  renderUserExtras,
  onTryAgain,
}: ChatMessagesProps) {
  // Brand's one transcript scale for both roles: they differ only by alignment
  // and surface. `large` raises the shared size token, never one role's size.
  const messageClassName =
    messageSize === 'large'
      ? `agent-app-message-copy ${TRANSCRIPT_TEXT} [--transcript-font-size:1.0625rem]`
      : `agent-app-message-copy ${TRANSCRIPT_TEXT}`
  // Resolve role colors at the message, so nested host themes can override
  // the raw tokens without also redefining Tailwind's root color aliases.
  const assistantMessageClassName = `${messageClassName} bg-transparent text-[hsl(var(--foreground))]`
  const renderBody = renderMarkdown ?? renderDefaultMarkdown
  const messages = useMemo(() => splitBySpeaker(storedMessages), [storedMessages])
  // Failed answers that offer Try again, each with the viewer's question to send again.
  const offersTryAgain = Boolean(onTryAgain)
  const tryAgainQuestions = useMemo(
    () => (offersTryAgain ? failedAnswerQuestions(storedMessages, viewerId) : undefined),
    [offersTryAgain, storedMessages, viewerId],
  )
  // One callback for every row, so a new product callback each render does not re-render the memoized rows.
  const tryAgainRef = useRef(onTryAgain)
  tryAgainRef.current = onTryAgain
  const tryAgainLatest = useCallback((input: ChatTryAgainInput) => tryAgainRef.current?.(input), [])
  // While the thread's own error row offers Retry, the answer it is about offers no second control.
  const retriedAnswerId = error && onRetry
    ? [...storedMessages].reverse().find((message) => message.role === 'assistant')?.id
    : undefined
  const tryAgainProps = (msg: SpokenMessage) => {
    const question = msg.splitFrom || msg.id === retriedAnswerId ? undefined : tryAgainQuestions?.get(msg.id)
    return question ? { tryAgainQuestion: question, onTryAgain: tryAgainLatest, tryAgainBusy: Boolean(loading) } : {}
  }
  // The row the turn in flight writes. Its responders answer at the same time,
  // so every share of it streams until that responder reports its end.
  const liveId = loading ? storedMessages[storedMessages.length - 1]?.id : undefined
  const lastIsUser = messages[messages.length - 1]?.role === 'user'
  const quiet = chrome === 'quiet'
  const emptyThread = messages.length === 0 && !loading && !error
  const marker = useMessageFollow(threadId, Boolean(loading), followLatest && !emptyThread)
  if (emptyThread) {
    // Explicit renderEmpty wins (incl. `() => null` to opt out); otherwise show
    // the branded first-run state instead of a blank thread.
    const empty = renderEmpty ? renderEmpty() : <ChatEmptyState {...emptyState} />
    return (
      <>
        {header}
        {empty}
      </>
    )
  }
  return (
    <>
      {header}
      {followLatest && <template ref={marker} />}
      {messages.map((msg) =>
        msg.role === 'user' && msg.author && !isViewerMessage(msg.author, viewerId) ? (
          <OtherPersonMessage
            key={msg.id}
            msg={msg}
            author={msg.author}
            quiet={quiet}
            messageClassName={messageClassName}
            resolveAttachmentUrl={resolveAttachmentUrl}
          />
        ) : msg.role === 'user' ? (
          <div key={msg.id} className={`mx-auto w-full max-w-3xl px-6 ${quiet ? 'group pb-1 pt-3' : 'py-3'}`}>
            <div className={`ml-auto w-fit ${quiet ? 'max-w-[72%]' : 'max-w-[85%]'}`}>
              {!quiet && (
                <p className="mb-1 text-right text-xs font-semibold uppercase tracking-[0.05em] text-muted-foreground">
                  {userLabel}
                </p>
              )}
              <div
                className={`rounded-2xl bg-[hsl(var(--foreground))] px-4 py-2.5 text-[hsl(var(--background))] ${quiet ? '' : 'rounded-tr-md '}${messageClassName}`}
              >
                <p data-chat-content="user" className="whitespace-pre-wrap">{msg.content}</p>
              </div>
              {resolveAttachmentUrl && attachmentPartsFromMessageParts(msg.parts).length > 0 && (
                <div className="mt-1.5">
                  <MessageAttachments
                    parts={attachmentPartsFromMessageParts(msg.parts)}
                    resolveFileUrl={resolveAttachmentUrl}
                    justify="end"
                  />
                </div>
              )}
              {renderUserExtras?.(msg)}
            </div>
            {quiet && (
              <div data-testid="message-meta-lane" className={`${QUIET_META_LANE_CLASS} justify-end`}>
                <CopyMessageButton text={msg.content} />
              </div>
            )}
          </div>
        ) : (
          <AssistantMessage
            key={msg.id}
            msg={msg}
            streaming={liveId !== undefined && (msg.splitFrom ?? msg.id) === liveId && !msg.speaker?.state}
            models={models}
            agentLabel={agentLabel}
            renderBody={renderBody}
            approval={approval}
            onToolCallClick={onToolCallClick}
            toolRenderers={toolRenderers}
            tools={tools}
            renderExtras={renderExtras}
            renderAssistantActions={renderAssistantActions}
            durableCards={durableCards}
            resolveAttachmentUrl={resolveAttachmentUrl}
            workProductCards={workProductCards}
            messageClassName={assistantMessageClassName}
            chrome={chrome}
            {...tryAgainProps(msg)}
          />
        ),
      )}
      {loading && lastIsUser && <ThinkingRow agentLabel={agentLabel} chrome={chrome} phase={turnPhase} />}
      {error && !loading && <StreamErrorRow message={error} onRetry={onRetry} />}
    </>
  )
}
