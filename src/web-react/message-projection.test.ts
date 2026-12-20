import { describe, expect, it } from 'vitest'
import { appendReasoningSegment, segmentsFromParts, settleReasoningSegment, toolCallsFromParts } from './message-projection'

describe('message projection from stored parts', () => {
  const parts = [
    { type: 'reasoning', text: 'think' },
    { type: 'text', text: 'Looking' },
    { type: 'text', text: ' it up.' },
    { type: 'tool', id: 'p1', callID: 'call_1', tool: 'search', state: { status: 'completed', input: { q: 'risks' }, output: { hits: 3 } } },
    { type: 'notice', id: 'n1', noticeKind: 'warning', text: 'Rate limited once.' },
    { type: 'tool', id: 'p2', tool: 'write', state: { status: 'error', error: 'denied' } },
    { type: 'text', text: 'Three risks.' },
  ]

  it('interleaves folded text runs, tool cards and notices in stored order', () => {
    expect(segmentsFromParts(parts)).toEqual([
      { kind: 'reasoning', content: 'think' },
      { kind: 'text', content: 'Looking it up.' },
      { kind: 'tool', call: { id: 'call_1', name: 'search', status: 'done', args: { q: 'risks' }, result: { hits: 3 } } },
      { kind: 'notice', tone: 'warning', content: 'Rate limited once.' },
      // A stored error's reason reaches the row as a failed outcome, so the collapsed row can say why.
      { kind: 'tool', call: { id: 'p2', name: 'write', status: 'error', result: { ok: false, message: 'denied' } } },
      { kind: 'text', content: 'Three risks.' },
    ])
    expect(toolCallsFromParts(parts).map((call) => call.name)).toEqual(['search', 'write'])
  })

  it('says on each error notice whether its failed answer offers Try again, and leaves warnings as they were', () => {
    const notice = (fields: Record<string, unknown>) => ({ type: 'notice', id: 'n', noticeKind: 'error', text: 'The answer did not arrive.', ...fields })
    expect(segmentsFromParts([
      notice({ code: 'native_completion_failed', retryable: true }),
      notice({ code: 'native_dispatch_refused', retryable: false }),
      // Stored before the stamp: read by code and sentence.
      notice({ code: 'director.execution_failed' }),
      notice({ code: 'MODEL_REFUSED', text: "That model isn't available here. Choose another model and send again." }),
      notice({ code: 'sandbox.stream_error', text: 'Insufficient credits to cover this request. Add funds, then send again.' }),
      { type: 'notice', id: 'w', noticeKind: 'warning', text: 'Rate limited once.' },
    ])).toEqual([
      { kind: 'notice', tone: 'error', content: 'The answer did not arrive.', retryable: true },
      { kind: 'notice', tone: 'error', content: 'The answer did not arrive.', retryable: false },
      { kind: 'notice', tone: 'error', content: 'The answer did not arrive.', retryable: true },
      { kind: 'notice', tone: 'error', content: "That model isn't available here. Choose another model and send again.", retryable: false },
      { kind: 'notice', tone: 'error', content: 'Insufficient credits to cover this request. Add funds, then send again.', retryable: false },
      { kind: 'notice', tone: 'warning', content: 'Rate limited once.' },
    ])
  })

  it('carries a stored call\'s start and end, so a reloaded row shows how long it took', () => {
    const [call] = toolCallsFromParts([
      { type: 'tool', id: 'p1', tool: 'bash', state: { status: 'completed', input: { command: 'ls' }, output: 'a', time: { start: 1_000, end: 3_500 } } },
    ])
    expect(call).toEqual({ id: 'p1', name: 'bash', status: 'done', args: { command: 'ls' }, result: 'a', startedAt: 1_000, endedAt: 3_500 })
  })

  it('returns no segments for a plain text message, so the body renders as prose', () => {
    expect(segmentsFromParts([{ type: 'text', text: 'Hello' }])).toEqual([])
    expect(segmentsFromParts(null)).toEqual([])
  })

  it('projects the thinking in stored order when asked, separating adjacent runs and keeping their times', () => {
    const thought = [
      { type: 'reasoning', text: 'Find the plays first.', time: { start: 1_000, end: 2_000 } },
      { type: 'reasoning', text: 'Search by topic.', time: { start: 2_000, end: 3_000 } },
      { type: 'tool', id: 'p1', tool: 'search', state: { status: 'completed' } },
      { type: 'reasoning', text: 'Two match.', time: { start: 4_000, end: 5_000 } },
      { type: 'text', text: 'Two plays fit.' },
    ]
    expect(segmentsFromParts(thought, { reasoning: true })).toEqual([
      { kind: 'reasoning', content: 'Find the plays first.', startedAt: 1_000, endedAt: 2_000 },
      { kind: 'reasoning', content: 'Search by topic.', startedAt: 2_000, endedAt: 3_000 },
      { kind: 'tool', call: { id: 'p1', name: 'search', status: 'done' } },
      { kind: 'reasoning', content: 'Two match.', startedAt: 4_000, endedAt: 5_000 },
      { kind: 'text', content: 'Two plays fit.' },
    ])
    // A host with its own thought rows can still request text and tools alone.
    expect(segmentsFromParts(thought, { reasoning: false }).map((segment) => segment.kind)).toEqual(['tool', 'text'])
    // A reasoning run needs a row even if the model never used a tool.
    expect(segmentsFromParts([{ type: 'reasoning', text: 'x' }, { type: 'text', text: 'y' }], { reasoning: true })).toEqual([
      { kind: 'reasoning', content: 'x' }, { kind: 'text', content: 'y' },
    ])
  })

  it('builds live thinking runs between tool calls and settles the open one', () => {
    let segments = appendReasoningSegment([], 'Find ', 10)
    segments = appendReasoningSegment(segments, 'the plays.', 11)
    expect(segments).toEqual([{ kind: 'reasoning', content: 'Find the plays.', startedAt: 10 }])
    segments = settleReasoningSegment(segments, 12)
    segments = [...segments, { kind: 'tool', call: { id: 't1', name: 'search', status: 'running' } }]
    // A run the model moved on from never reopens: the next delta starts a new run after the tool row.
    segments = appendReasoningSegment(segments, ' Two match.', 20)
    expect(segments.map((segment) => segment.kind)).toEqual(['reasoning', 'tool', 'reasoning'])
    expect(segments[0]).toEqual({ kind: 'reasoning', content: 'Find the plays.', startedAt: 10, endedAt: 12 })
    expect(segments[2]).toEqual({ kind: 'reasoning', content: ' Two match.', startedAt: 20 })
    // Settling twice, or a list without an open run, changes nothing.
    const settled = settleReasoningSegment(segments, 30)
    expect(settleReasoningSegment(settled, 40)).toBe(settled)
    // Keep leading whitespace so a split markdown indent survives.
    expect(appendReasoningSegment(settled, '  ', 50).at(-1)).toMatchObject({ content: '  ' })
  })
})
