/** Chronological text, tool, and notice segments within one turn. */
import { useMemo, type ReactNode } from 'react'
import { useSmoothText } from './smooth-text'
import { pendingApprovalOf, toolCallFailed, ToolCallCard } from './chat-tool-call'
import { ReasoningRow } from './reasoning-row'
import { ChevronDown } from './control-glyphs'
import type { ChatToolCallInfo, ChatUiMessage, ChatMessageSegment, ChatNoticeTone, ProposalApprovalHandlers, ToolDetailRenderers } from './chat-message-types'
import { ActivityTimeline } from './tool-renders/activity-timeline'
import type { ToolRegistry } from './tool-renders/registry'

/** The blinking insertion caret shown at the end of streaming answer text.
 *  Shared by the segmented and legacy branches so their streaming cue can't
 *  visually diverge. */
function StreamingCaret() {
  return (
    <span
      className="ml-0.5 inline-block h-[1.1em] w-[3px] translate-y-[2px] animate-[agent-caret_1s_step-end_infinite] rounded-sm bg-foreground/70"
      data-motion="essential"
      aria-hidden
    />
  )
}

/** Only this text run re-renders between network updates. */
export function AnswerText({
  content,
  streaming,
  showCaret,
  renderBody,
  messageClassName,
}: {
  content: string
  streaming: boolean
  showCaret: boolean
  renderBody: (content: string) => ReactNode
  messageClassName: string
}) {
  const text = useSmoothText(content, streaming)
  const body = useMemo(() => renderBody(text), [renderBody, text])
  return (
    <div data-chat-content="assistant" className={messageClassName}>
      {body}
      {/* Gate on showCaret (not the smoothed `text`, which is '' on the first
          frame) so the caret is steady from the start instead of flickering. */}
      {showCaret && <StreamingCaret />}
    </div>
  )
}

/** A run of at least this many consecutive tool calls shares one disclosure,
 *  while its live summary keeps progress visible. Short runs remain inline. */
const COLLAPSE_TOOL_RUN_AT = 3

/** A tool call the user must not miss — a failure (by
 *  status OR by an `ok:false` outcome, the shared `toolCallFailed` predicate),
 *  a card awaiting their approval, or a tool still `running` after the turn has
 *  settled (i.e. stuck / timed out). A run containing one is never collapsed, so
 *  a failed, blocked, or stuck turn can't hide behind a "Worked through N steps"
 *  summary and read as successful. */
function isImportantTool(call: ChatToolCallInfo, streaming: boolean): boolean {
  return (
    (!streaming && call.status === 'running') ||
    toolCallFailed(call) ||
    pendingApprovalOf(call) !== null
  )
}

/** Renders a turn's ordered text/tool segments interleaved. The trailing text
 *  run carries the streaming caret; if the last segment is instead a tool, a
 *  trailing caret keeps the gap before the next run from looking frozen. Any
 *  `toolCalls` not represented in `segments` (a partially-migrated producer that
 *  set both) still render, so a tool row is never silently dropped. Long tool
 *  runs share a disclosure during streaming and after settlement. */
export function SegmentedBody({
  segments,
  msg,
  streaming,
  showCaret = true,
  renderBody,
  approval,
  onToolCallClick,
  toolRenderers,
  tools,
  messageClassName,
  noticeAction,
  noticeActionIndex,
}: {
  segments: ChatMessageSegment[]
  msg: ChatUiMessage
  streaming: boolean
  showCaret?: boolean
  renderBody: (content: string) => ReactNode
  approval?: ProposalApprovalHandlers
  onToolCallClick?: (call: ChatToolCallInfo, message: ChatUiMessage) => void
  toolRenderers?: ToolDetailRenderers
  /** A tool renderer registry: the turn renders as one timeline of semantic rows. */
  tools?: ToolRegistry
  messageClassName: string
  /** A control drawn inside the notice at `noticeActionIndex`, such as a failed answer's Try again. */
  noticeAction?: ReactNode
  noticeActionIndex?: number
}) {
  const actionAt = (index: number) => (index === noticeActionIndex ? noticeAction : undefined)
  const lastIndex = segments.length - 1
  const segmentToolIds = new Set(
    segments.flatMap((s) => (s.kind === 'tool' ? [s.call.id] : [])),
  )
  const leftoverToolCalls = (msg.toolCalls ?? []).filter(
    (tc) => !segmentToolIds.has(tc.id),
  )
  if (tools) {
    const all: ChatMessageSegment[] = leftoverToolCalls.length
      ? [...segments, ...leftoverToolCalls.map((call): ChatMessageSegment => ({ kind: 'tool', call }))]
      : segments
    return (
      <div className="flex flex-col gap-2">
        <ActivityTimeline
          segments={all}
          streaming={streaming}
          registry={tools}
          renderText={(content, index, live) =>
            !content.trim() && !(showCaret && live) ? null : (
              <AnswerText
                key={`text-${index}`}
                content={content}
                streaming={live}
                showCaret={showCaret && live}
                renderBody={renderBody}
                messageClassName={live ? messageClassName : `${messageClassName} agent-stream-in`}
              />
            )}
          renderNotice={(segment, index) => <SegmentNotice tone={segment.tone} content={segment.content} action={actionAt(index)} />}
          renderCall={(call) =>
            (call.status === 'done' && pendingApprovalOf(call)) || call.name === 'schedule_followup' ? (
              <ToolCallCard call={call} message={msg} approval={approval} onOpenRun={onToolCallClick} renderers={toolRenderers} />
            ) : null}
        />
      </div>
    )
  }
  // `index` is the row's position WITHIN its group, so a run of six steps
  // cascades once instead of every group in the turn sharing one clock. The
  // index is stable to take from the map because segments only ever APPEND: a
  // row already on screen keeps the position it arrived at.
  const renderToolCard = (call: ChatToolCallInfo, index: number) => (
    <ToolCallCard
      key={`tool-${call.id}`}
      call={call}
      message={msg}
      approval={approval}
      onOpenRun={onToolCallClick}
      renderers={toolRenderers}
      staggerIndex={index}
    />
  )
  // Group consecutive tool segments so a run of many tool calls (a
  // multi-step turn, e.g. workflow authoring) collapses into one disclosure
  // instead of flooding the transcript with a card per step. Live progress
  // stays on its summary; the reader can expand the same rows at any time.
  // Text runs (the actual answer) always render in full.
  const groups: Array<
    | { kind: 'text'; index: number; content: string }
    | { kind: 'tools'; index: number; calls: ChatToolCallInfo[] }
    | { kind: 'notice'; index: number; tone: ChatNoticeTone; content: string }
    | { kind: 'reasoning'; index: number; content: string; startedAt?: number; endedAt?: number }
  > = []
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    if (!seg) continue
    if (seg.kind === 'text') {
      groups.push({ kind: 'text', index: i, content: seg.content })
    } else if (seg.kind === 'reasoning') {
      groups.push({ ...seg, index: i })
    } else if (seg.kind === 'notice') {
      groups.push({ kind: 'notice', index: i, tone: seg.tone, content: seg.content })
    } else {
      const last = groups[groups.length - 1]
      if (last && last.kind === 'tools') last.calls.push(seg.call)
      else groups.push({ kind: 'tools', index: i, calls: [seg.call] })
    }
  }

  // ONE flat child list rather than a wrapper element per group, because React
  // identity is per PARENT: a call the producer reports in `toolCalls` before
  // the segment carrying it arrives starts life in `leftoverToolCalls` and later
  // lands in a `tool` segment, and a change of parent is an unmount plus a mount
  // — the row replays its entrance although the reader has been watching it for
  // seconds. Flat, every card is a sibling keyed on its call id, so that
  // migration is a re-order at worst and usually not even that (segments append,
  // and a leftover sits at the end, which is exactly where its segment lands).
  // The outer `gap-2` is what the removed per-group wrapper supplied, so the
  // layout is byte-for-byte what it was.
  const children: ReactNode[] = []
  for (const g of groups) {
    if (g.kind === 'reasoning') {
      // Thinking reads where it happened. Only the trailing run of a live turn is still thinking; one the model moved
      // on from (a tool call, text) is settled even when its producer sent no end time.
      children.push(
        <ReasoningRow
          key={`reasoning-${g.index}`}
          text={g.content}
          startedAt={g.startedAt}
          endedAt={g.endedAt}
          thinking={streaming && g.index === lastIndex && g.endedAt === undefined}
        />,
      )
      continue
    }
    if (g.kind === 'notice') {
      children.push(<SegmentNotice key={`notice-${g.index}`} tone={g.tone} content={g.content} action={actionAt(g.index)} />)
      continue
    }
    if (g.kind === 'text') {
      const live = streaming && g.index === lastIndex
      if (!g.content.trim() && !(showCaret && live)) continue
      children.push(
        <AnswerText
          // Segments only ever append within a turn, so the index is a stable
          // key — a finalized run keeps its slot as later runs/tools are added,
          // so its smooth-text state isn't reset.
          key={`text-${g.index}`}
          content={g.content}
          // Only the trailing run of the live turn types out + shows the caret.
          streaming={live}
          showCaret={showCaret && live}
          renderBody={renderBody}
          messageClassName={live ? messageClassName : `${messageClassName} agent-stream-in`}
        />,
      )
      continue
    }
    if (
      g.calls.length >= COLLAPSE_TOOL_RUN_AT &&
      !g.calls.some((call) => isImportantTool(call, streaming))
    ) {
      const running = g.calls.filter((call) => call.status === 'running')
      const summary = running.length > 1
        ? `Working · ${running.length} active steps`
        : running.length === 1
          ? `Working · step ${g.calls.indexOf(running[0]!) + 1}`
          : `Worked through ${g.calls.length} steps`
      // The fold is a quiet disclosure line, not a filled box — the canonical
      // rows inside it carry the row chrome.
      //
      // Deliberately still a `<details>` and NOT `.agent-disclose`: a closed
      // `<details>` gives its children no box at all, so their `.agent-arrive`
      // has not run yet and the run genuinely cascades on the click that
      // reveals it. `.agent-disclose` keeps the subtree laid out and merely
      // clipped, which would spend the arrival behind a zero height and open
      // onto rows that were already there. The reasoning box is the opposite
      // case — it is open while the model thinks, so what has to animate there
      // is the HEIGHT.
      //
      // Keep the disclosure identity as calls append or settle. Its native
      // open state belongs to the reader, not to each streaming update.
      children.push(
        <details key={`tools-fold-${g.index}`} className="group/fold">
          {/* No horizontal padding: the fold line hangs on the same left edge
              as the rows it reveals, so opening it does not shift the column. */}
          <summary className="flex w-fit cursor-pointer list-none select-none items-center gap-1 rounded-md py-0.5 text-xs font-medium text-muted-foreground [transition:color_var(--motion-control)] hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronDown className="size-3.5 -rotate-90 [transition:transform_var(--motion-control)] group-open/fold:rotate-0" />
            <span aria-live="polite">{summary}</span>
          </summary>
          <div className="mt-1.5 flex flex-col gap-1.5">
            {g.calls.map(renderToolCard)}
          </div>
        </details>,
      )
      continue
    }
    g.calls.forEach((call, index) => children.push(renderToolCard(call, index)))
  }
  leftoverToolCalls.forEach((call, index) => children.push(renderToolCard(call, index)))
  if (showCaret && streaming && segments[lastIndex]?.kind === 'tool') {
    children.push(<StreamingCaret key="streaming-caret" />)
  }

  return <div className="flex flex-col gap-2">{children}</div>
}

const NOTICE_TONE_CLASS: Record<ChatNoticeTone, string> = {
  error: 'border-destructive/40 bg-destructive/5 text-destructive',
  warning: 'border-warning/40 bg-warning/10 text-warning-strong',
}

/** An in-turn notice segment: the same status-toned box as the stream error
 *  row, inline in the transcript, with an optional control after its text. Not
 *  `role="alert"` — a reloaded history must not re-announce every past failure;
 *  the live failure path keeps `StreamErrorRow` for that. With a control, the
 *  text keeps at least 10rem and the control wraps below it on a narrow phone,
 *  so a control's own message never squeezes the notice to a word per line. */
function SegmentNotice({ tone, content, action }: { tone: ChatNoticeTone; content: string; action?: ReactNode }) {
  return (
    <div
      data-notice-tone={tone}
      className={`flex ${action ? 'flex-wrap ' : ''}items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm ${NOTICE_TONE_CLASS[tone]}`}
    >
      <svg className="mt-0.5 h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 8v4m0 4h.01" />
      </svg>
      <span className={`${action ? 'min-w-[10rem]' : 'min-w-0'} flex-1 whitespace-pre-wrap break-words`}>{content}</span>
      {action}
    </div>
  )
}
