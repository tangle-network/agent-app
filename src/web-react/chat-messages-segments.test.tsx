// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'

// No `../brand` mock: web-react reaches the Tangle mark through `./brand-mark`,
// a lazy boundary that degrades to reserved space when the sandbox-ui brand
// module cannot load. The branded first-run state renders here via that spacer
// fallback. (web-react does import other sandbox-ui subpaths statically — the
// profile editor and composer profile pill — so the peer itself is present.)

import { ChatMessages, type ChatUiMessage } from './index'

afterEach(cleanup)

/** Index of a substring in the rendered text, for asserting DOM order; -1 when
 *  absent. Returns a plain `number` so callers can compare without unguarded
 *  array-index access. */
function indexIn(container: HTMLElement, needle: string): number {
  return (container.textContent ?? '').indexOf(needle)
}

/** The reasoning trace's disclosure control — the button that replaced the
 *  `<summary>`, found by the region it declares rather than by its label, which
 *  changes with the turn's phase ("Thinking…" / "Thought for 3s"). */
function reasoningToggle(container: HTMLElement): HTMLElement {
  const toggle = container.querySelector('button[data-state][aria-expanded]')
  if (!toggle) throw new Error('no reasoning disclosure button rendered')
  return toggle as HTMLElement
}

describe('ChatMessages segmented turns', () => {
  it('renders assistant replies with shared Markdown by default and preserves literal user input', () => {
    const { container, getByText, getByRole } = render(<ChatMessages messages={[
      { id: 'question', role: 'user', content: 'What does **rank** mean?' },
      { id: 'reply', role: 'assistant', content: '## Curve data' },
      { id: 'follow-up', role: 'assistant', content: '', segments: [
        { kind: 'text', content: 'Read the [curve record](https://www.lmfdb.org/) and its **rank** at $s=1$.' },
      ] },
    ]}/>)
    expect(getByText('What does **rank** mean?').tagName).toBe('P')
    expect(getByRole('heading', { level: 2, name: 'Curve data' })).toBeTruthy()
    expect(getByRole('link', { name: 'curve record' }).getAttribute('href')).toBe('https://www.lmfdb.org/')
    expect(getByText('rank').tagName).toBe('STRONG')
    expect(container.querySelector('math annotation')?.textContent).toBe('s=1')
  })

  it('applies the large reading size to user and assistant messages together', () => {
    const messages: ChatUiMessage[] = [
      { id: 'user-1', role: 'user', content: 'User question' },
      { id: 'assistant-1', role: 'assistant', content: 'Assistant answer' },
    ]
    const { getByText } = render(
      <ChatMessages
        messages={messages}
        messageSize="large"
        renderMarkdown={(content) => (
          <div className="text-sm">{content}</div>
        )}
      />,
    )

    expect(getByText('User question').parentElement?.className).toContain(
      '[--transcript-font-size:1.0625rem]',
    )
    expect(getByText('Assistant answer').parentElement?.className).toContain(
      '[--transcript-font-size:1.0625rem]',
    )
    expect(
      getByText('Assistant answer').parentElement?.className,
    ).toContain('agent-app-message-copy')
  })

  it('renders a notice segment in its status tone, after the answer text and apart from it', () => {
    const message: ChatUiMessage = {
      id: 'failed-1',
      role: 'assistant',
      content: '',
      segments: [
        { kind: 'text', content: 'Partial answer' },
        { kind: 'notice', tone: 'error', content: 'The sandbox agent returned an error.' },
        { kind: 'notice', tone: 'warning', content: 'Served by a fallback model.' },
      ],
    }
    const { container, getByText } = render(
      <ChatMessages messages={[message]} renderMarkdown={(content) => <p>{content}</p>} />,
    )

    const error = getByText('The sandbox agent returned an error.').closest('[data-notice-tone]')
    expect(error?.getAttribute('data-notice-tone')).toBe('error')
    expect(error?.className).toContain('text-destructive')
    expect(error?.className).not.toContain('text-warning')
    const warning = getByText('Served by a fallback model.').closest('[data-notice-tone]')
    expect(warning?.className).toContain('text-warning-strong')
    // The notice is not answer prose: the markdown renderer never received it.
    expect(getByText('Partial answer').closest('[data-notice-tone]')).toBeNull()
    expect(indexIn(container, 'Partial answer')).toBeLessThan(
      indexIn(container, 'The sandbox agent returned an error.'),
    )
  })

  it('renders text and tool segments in chronological order', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      segments: [
        { kind: 'text', content: 'Checking the workflow format first.' },
        {
          kind: 'tool',
          call: { id: 't1', name: 'get_workflow_schema', status: 'done' },
        },
        { kind: 'text', content: 'Now validating the definition.' },
        {
          kind: 'tool',
          call: { id: 't2', name: 'validate_workflow', status: 'done' },
        },
        { kind: 'text', content: 'Validated. Here is the plan.' },
      ],
    }

    const { container } = render(<ChatMessages messages={[message]} />)

    const pre = indexIn(container, 'Checking the workflow format first.')
    // Unmapped tool names render as humanized titles, e.g. "Get workflow schema".
    const schema = indexIn(container, 'Get workflow schema')
    const mid = indexIn(container, 'Now validating the definition.')
    const validate = indexIn(container, 'Validate workflow')
    const post = indexIn(container, 'Validated. Here is the plan.')
    // Every needle is present...
    expect(Math.min(pre, schema, mid, validate, post)).toBeGreaterThanOrEqual(0)
    // ...and they appear strictly interleaved in emission order, not as one
    // text blob followed by a tool group.
    expect(pre).toBeLessThan(schema)
    expect(schema).toBeLessThan(mid)
    expect(mid).toBeLessThan(validate)
    expect(validate).toBeLessThan(post)
  })

  it('falls back to content + toolCalls when a message carries no segments', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: 'All done.',
      toolCalls: [{ id: 't1', name: 'list_workflows', status: 'done' }],
    }

    const { container } = render(<ChatMessages messages={[message]} />)

    const body = indexIn(container, 'All done.')
    const tool = indexIn(container, 'List workflows')
    expect(body).toBeGreaterThanOrEqual(0)
    expect(tool).toBeGreaterThanOrEqual(0)
    // Legacy producers keep the prior layout: content first, tool chips after.
    expect(body).toBeLessThan(tool)
  })

  it('ignores an empty segments array (uses the content fallback)', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: 'Plain answer with no tools.',
      segments: [],
    }

    const { container } = render(<ChatMessages messages={[message]} />)
    expect(container.textContent).toContain('Plain answer with no tools.')
  })

  it('skips an empty text segment without disturbing the following segments', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: 'After.',
      segments: [
        { kind: 'text', content: '   ' },
        { kind: 'tool', call: { id: 't1', name: 'list_skills', status: 'done' } },
        { kind: 'text', content: 'After.' },
      ],
    }
    const { container } = render(<ChatMessages messages={[message]} />)
    const text = container.textContent ?? ''
    expect(text).toContain('List skills')
    expect(text.indexOf('After.')).toBeGreaterThan(text.indexOf('List skills'))
  })

  it('renders a toolCall not represented in segments rather than dropping it', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: 'Working.',
      segments: [{ kind: 'text', content: 'Working.' }],
      // A partially-migrated producer set both fields; the orphan tool must show.
      toolCalls: [{ id: 'orphan', name: 'list_workflows', status: 'done' }],
    }
    const { container } = render(<ChatMessages messages={[message]} />)
    expect(container.textContent).toContain('List workflows')
  })

  it('does not duplicate a toolCall already present as a segment', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      segments: [
        { kind: 'tool', call: { id: 't1', name: 'validate_workflow', status: 'done' } },
      ],
      toolCalls: [{ id: 't1', name: 'validate_workflow', status: 'done' }],
    }
    const { container } = render(<ChatMessages messages={[message]} />)
    const matches = (container.textContent ?? '').match(/Validate workflow/g) ?? []
    expect(matches).toHaveLength(1)
  })

  it('humanizes an unmapped tool name for the chip title', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      segments: [
        { kind: 'tool', call: { id: 't1', name: 'get_credit_balance', status: 'done' } },
      ],
    }
    const { container } = render(<ChatMessages messages={[message]} />)
    // The snake_case slug shows as a sentence-cased label, never the raw name.
    expect(container.textContent).toContain('Get credit balance')
    expect(container.textContent).not.toContain('get_credit_balance')
  })

  it('draws thinking where it happened, live, and never twice', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      reasoning: 'Find the plays first.\n\nTwo match.',
      segments: [
        { kind: 'reasoning', content: 'Find the plays first.', startedAt: 1_000, endedAt: 3_000 },
        { kind: 'tool', call: { id: 't1', name: 'search_plays', status: 'done' } },
        { kind: 'reasoning', content: 'Two match.', startedAt: Date.now() - 5_000 },
      ],
    }
    const { container, rerender } = render(<ChatMessages chrome="quiet" loading messages={[message]} />)
    const first = indexIn(container, 'Find the plays first.')
    const tool = indexIn(container, 'Search plays')
    const second = indexIn(container, 'Two match.')
    expect(Math.min(first, tool, second)).toBeGreaterThanOrEqual(0)
    expect(first).toBeLessThan(tool)
    expect(tool).toBeLessThan(second)
    // One row per run: the message-level row above the body is not drawn as well.
    expect(container.textContent?.match(/Two match\./g)).toHaveLength(1)
    // The settled run reads as finished; the trailing live run is still thinking and open.
    expect(container.textContent).toContain('Thought for 2 seconds')
    expect(container.querySelector('[data-reasoning="thinking"]')?.textContent).toContain('Two match.')
    // A running turn has no copy or reply actions; the finished reply does.
    expect(container.querySelector('[data-testid="message-meta-lane"]')).toBeNull()
    rerender(<ChatMessages chrome="quiet" loading={false} messages={[message]} />)
    expect(container.querySelector('[data-testid="message-meta-lane"]')).not.toBeNull()
    expect(container.querySelector('[data-reasoning="thinking"]')).toBeNull()
  })

  it('does not leave the reasoning panel Thinking for a segmented message with empty content', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      reasoning: 'Considering the options.',
      segments: [{ kind: 'text', content: 'Here is the answer.' }],
    }
    const { container } = render(<ChatMessages messages={[message]} />)
    expect(container.textContent).toContain('Here is the answer.')
    // The answer exists, so the reasoning box is collapsed and NOT pulsing
    // "Thinking…" — even though `content` is '' and the answer is in a segment.
    expect(container.textContent).not.toContain('Thinking…')
    // The reasoning trace now runs on the canonical RunRowShell (Radix
    // Collapsible): the trigger keeps `aria-expanded`, the content region
    // reports `data-state` and is `hidden` when closed.
    expect(container.querySelector('details')).toBeNull()
    const region = container.querySelector('div[data-state]')
    expect(region?.getAttribute('data-state')).toBe('closed')
    expect(reasoningToggle(container).getAttribute('aria-expanded')).toBe('false')
  })

  it('hides the reasoning trace when collapsed', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      reasoning: 'Considering the options.',
    }
    const { container } = render(<ChatMessages messages={[message]} loading />)
    const region = () => container.querySelector('div[data-state]')!
    // Open: the region is present and not hidden.
    expect(region().hasAttribute('hidden')).toBe(false)
    fireEvent.click(reasoningToggle(container))
    // Collapsed: genuinely gone — Radix drives the content to
    // data-state=closed (and hides it from the a11y tree).
    expect(region().getAttribute('data-state')).toBe('closed')
  })

  it('keeps a tool row on its own DOM node when it migrates from toolCalls into a segment', () => {
    const call = { id: 't1', name: 'validate_workflow', status: 'running' as const }
    const before: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      segments: [{ kind: 'text', content: 'Working.' }],
      // The producer reported the call before the segment carrying it arrived,
      // so it renders through the leftover path first.
      toolCalls: [call],
    }
    const { container, rerender } = render(<ChatMessages messages={[before]} loading />)
    const arrivedRow = () =>
      Array.from(container.querySelectorAll('.agent-arrive')).find((el) =>
        (el.textContent ?? '').includes('Validate workflow'))
    const first = arrivedRow()
    expect(first).toBeTruthy()

    rerender(
      <ChatMessages
        messages={[{
          ...before,
          segments: [{ kind: 'text', content: 'Working.' }, { kind: 'tool', call }],
        }]}
        loading
      />,
    )
    // The row the reader has been watching must be the SAME element. React
    // identity is per parent, so a leftover card wrapped in a per-group <div>
    // once it becomes a segment is an unmount plus a mount, and `.agent-arrive`
    // plays again on a row that never left the screen.
    expect(arrivedRow()).toBe(first)
  })

  it('names the reasoning trace it controls, and keeps a click from being undone by the next frame', async () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      reasoning: 'Considering the options.',
    }
    const { container, rerender } = render(<ChatMessages messages={[message]} loading />)
    const toggle = reasoningToggle(container)
    // The button names the region, which is what `<summary>` got from the
    // browser and a button has to state.
    const controlled = toggle.getAttribute('aria-controls')
    expect(controlled).toBeTruthy()
    // `getElementById`, not a selector: `useId` mints ids containing characters
    // a CSS selector would have to escape. The live trace types itself out.
    await waitFor(() => expect(document.getElementById(controlled!)?.textContent).toContain('Considering the options.'), { timeout: 5_000 })

    // `<details open={…}>` could not hold this: React re-asserted the attribute
    // on every render, so a reader who opened the box mid-stream lost it to the
    // next chunk of tokens. The explicit toggle outranks the default from then
    // on, across a re-render carrying more reasoning.
    fireEvent.click(toggle)
    expect(container.querySelector('div[data-state]')?.getAttribute('data-state')).toBe('closed')
    rerender(
      <ChatMessages messages={[{ ...message, reasoning: 'Considering the options. Still going.' }]} loading />,
    )
    expect(container.querySelector('div[data-state]')?.getAttribute('data-state')).toBe('closed')
  })

  it('renders a pending proposal as a primary Approve / quiet Reject decision card with a preview', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      toolCalls: [
        {
          id: 't1',
          name: 'submit_proposal',
          status: 'done',
          args: { title: 'Launch poster', summary: 'Publish Launch poster', channels: ['X', 'LinkedIn'], cost: 4 },
          result: { ok: true, result: { status: 'queued_for_approval', proposalId: 'p1' } },
        },
      ],
    }
    const onApprove = vi.fn()
    const onReject = vi.fn()
    const { getByText, container } = render(
      <ChatMessages messages={[message]} approval={{ onApprove, onReject }} />,
    )
    // Decision verb leads, not the internal tool taxonomy.
    expect(getByText('Approve: Launch poster?')).toBeTruthy()
    // Plain-English preview of WHAT it does, with destinations woven in.
    expect(container.textContent).toContain('Publish Launch poster to X and LinkedIn')
    // Cost surfaced from the data.
    expect(container.textContent).toContain('$4.00')
    // Approve is the filled brand-primary action; Reject is the quiet outline.
    const approve = getByText('Approve & run').closest('button') as HTMLButtonElement
    const reject = getByText('Reject').closest('button') as HTMLButtonElement
    expect(approve.className).toContain('bg-primary')
    expect(reject.className).toContain('border-border')
    expect(reject.className).not.toContain('bg-primary')
  })

  it('renders a scheduled follow-up distinctly from a proposal', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      toolCalls: [
        { id: 't1', name: 'schedule_followup', status: 'done', args: { title: 'post launch poster', when: 'Tomorrow 9am' } },
      ],
    }
    const { container } = render(<ChatMessages messages={[message]} />)
    expect(container.textContent).toContain('Scheduled: post launch poster')
    expect(container.textContent).toContain('Tomorrow 9am')
  })

  it('keeps the clock identity when the schedule FAILS, and still arrives once', () => {
    // A failed schedule is still a follow-up: it reports the failure in place
    // rather than falling through to the generic tool row, which would drop the
    // clock the reader is looking for. The row is `.agent-arrive` like every
    // other one — the failure changes what the row SAYS, never what it is.
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      toolCalls: [
        {
          id: 't1',
          name: 'schedule_followup',
          status: 'error',
          args: { title: 'post launch poster', when: 'Tomorrow 9am' },
          result: { ok: false, message: 'Scheduler rejected the time' },
        },
      ],
    }
    const { container } = render(<ChatMessages messages={[message]} />)
    expect(container.textContent).toContain('Scheduled: post launch poster')
    expect(container.textContent).toContain('Tomorrow 9am')
    expect(container.textContent).toContain('Scheduler rejected the time')
    const row = Array.from(container.querySelectorAll('.agent-arrive')).find((el) =>
      (el.textContent ?? '').includes('post launch poster'))
    expect(row).toBeTruthy()
  })

  it('shows the branded first-run state when there are no messages', () => {
    const onSelect = vi.fn()
    const { container, getByText } = render(
      <ChatMessages messages={[]} emptyState={{ doors: [{ label: 'Start from a template', onSelect }] }} />,
    )
    // The Tangle mark loads through a lazy boundary that degrades to a spacer
    // when the opt-in sandbox-ui peer is absent (as in this env), so we assert
    // the peer-independent empty-state content — the door the user actually acts on.
    expect(getByText('Start from a template')).toBeTruthy()
  })

  it('collapses a SETTLED run of 3+ consecutive tool calls into one disclosure', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: 'All set.',
      segments: [
        { kind: 'tool', call: { id: 't1', name: 'get_workflow_schema', status: 'done' } },
        { kind: 'tool', call: { id: 't2', name: 'validate_workflow', status: 'done' } },
        { kind: 'tool', call: { id: 't3', name: 'validate_workflow', status: 'done' } },
        { kind: 'text', content: 'All set.' },
      ],
    }
    const { container } = render(<ChatMessages messages={[message]} />)
    // The run folds into one summary; the answer text is never collapsed.
    expect(container.textContent).toContain('Worked through 3 steps')
    expect(container.textContent).toContain('All set.')
  })

  it('does NOT collapse a run below the threshold (2 tools render inline)', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      segments: [
        { kind: 'tool', call: { id: 't1', name: 'get_workflow_schema', status: 'done' } },
        { kind: 'tool', call: { id: 't2', name: 'validate_workflow', status: 'done' } },
      ],
    }
    const { container } = render(<ChatMessages messages={[message]} />)
    expect(container.textContent).not.toContain('Worked through')
    expect(container.textContent).toContain('Get workflow schema')
    expect(container.textContent).toContain('Validate workflow')
  })

  it('keeps a live run disclosure and its open state as steps arrive and the turn settles', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      segments: [
        { kind: 'tool', call: { id: 't1', name: 'get_workflow_schema', status: 'done' } },
        { kind: 'tool', call: { id: 't2', name: 'validate_workflow', status: 'done' } },
        { kind: 'tool', call: { id: 't3', name: 'validate_workflow', status: 'running' } },
      ],
    }
    // `loading` + last message → this turn is streaming.
    const { container, getByText, rerender } = render(<ChatMessages messages={[message]} loading />)
    const summary = getByText('Working · step 3').closest('summary')!
    const disclosure = summary.parentElement as HTMLDetailsElement
    expect(disclosure.tagName).toBe('DETAILS')
    expect(disclosure.open).toBe(false)
    fireEvent.click(summary)
    summary.focus()
    expect(disclosure.open).toBe(true)
    const firstTool = disclosure.querySelector('.agent-arrive')

    const next: ChatUiMessage = {
      ...message,
      segments: [
        ...message.segments!.map(segment => segment.kind === 'tool'
          ? { ...segment, call: { ...segment.call, status: 'done' as const } }
          : segment),
        { kind: 'tool', call: { id: 't4', name: 'list_workflows', status: 'running' } },
      ],
    }
    rerender(<ChatMessages messages={[next]} loading />)
    expect(getByText('Working · step 4').closest('details')).toBe(disclosure)
    expect(disclosure.open).toBe(true)
    expect(disclosure.querySelector('.agent-arrive')).toBe(firstTool)
    expect(document.activeElement).toBe(summary)

    const settled: ChatUiMessage = { ...next, segments: [
      ...next.segments!.map(segment => segment.kind === 'tool'
        ? { ...segment, call: { ...segment.call, status: 'done' as const } }
        : segment),
      { kind: 'text', content: 'All set.' },
    ] }
    rerender(<ChatMessages messages={[settled]} />)
    expect(getByText('Worked through 4 steps').closest('details')).toBe(disclosure)
    expect(disclosure.open).toBe(true)
    expect(disclosure.querySelector('.agent-arrive')).toBe(firstTool)
    expect(document.activeElement).toBe(summary)
    expect(getByText('All set.').closest('details')).toBeNull()
    fireEvent.click(summary)
    expect(disclosure.open).toBe(false)
    expect(container.textContent).toContain('All set.')
  })

  it('names concurrent active steps without presenting a finished tool run', () => {
    const { container } = render(<ChatMessages loading messages={[{
      id: 'parallel', role: 'assistant', content: '', segments: [
        { kind: 'tool', call: { id: 't1', name: 'read_record', status: 'done' } },
        { kind: 'tool', call: { id: 't2', name: 'read_record', status: 'running' } },
        { kind: 'tool', call: { id: 't3', name: 'read_record', status: 'running' } },
      ],
    }]} />)
    expect(container.querySelector('summary')?.textContent).toBe('Working · 2 active steps')
    expect(container.textContent).not.toContain('Worked through')
  })

  it('surfaces a tool failure that arrives inside a closed live disclosure', () => {
    const message: ChatUiMessage = {
      id: 'changing-result', role: 'assistant', content: '', segments: [
        { kind: 'tool', call: { id: 't1', name: 'get_workflow_schema', status: 'done' } },
        { kind: 'tool', call: { id: 't2', name: 'validate_workflow', status: 'done' } },
        { kind: 'tool', call: { id: 't3', name: 'create_workflow', status: 'running' } },
      ],
    }
    const { container, rerender } = render(<ChatMessages messages={[message]} loading />)
    expect(container.querySelector('details')?.open).toBe(false)
    rerender(<ChatMessages loading messages={[{ ...message, segments: message.segments!.map(segment =>
      segment.kind === 'tool' && segment.call.id === 't3'
        ? { ...segment, call: { ...segment.call, status: 'done', result: { ok: false, message: 'Creation refused' } } }
        : segment),
    }]} />)
    expect(container.querySelector('summary')).toBeNull()
    expect(container.textContent).not.toContain('Worked through')
    expect(container.textContent).not.toContain('Working ·')
    expect(container.textContent).toContain('Create workflow')
  })

  it.each([false, true])('does NOT collapse a run containing a FAILED tool (streaming=%s)', loading => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: 'Done.',
      segments: [
        { kind: 'tool', call: { id: 't1', name: 'get_workflow_schema', status: 'done' } },
        { kind: 'tool', call: { id: 't2', name: 'validate_workflow', status: 'error' } },
        { kind: 'tool', call: { id: 't3', name: 'validate_workflow', status: 'done' } },
        { kind: 'text', content: 'Done.' },
      ],
    }
    const { container } = render(<ChatMessages messages={[message]} loading={loading} />)
    expect(container.textContent).not.toContain('Worked through')
  })

  it.each([false, true])('does NOT collapse a run containing a proposal awaiting approval (streaming=%s)', loading => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      segments: [
        { kind: 'tool', call: { id: 't1', name: 'get_workflow_schema', status: 'done' } },
        { kind: 'tool', call: { id: 't2', name: 'list_workflows', status: 'done' } },
        {
          kind: 'tool',
          call: {
            id: 't3',
            name: 'submit_proposal',
            status: 'done',
            result: { ok: true, result: { status: 'queued_for_approval', proposalId: 'p1' } },
          },
        },
      ],
    }
    const { container } = render(
      <ChatMessages messages={[message]} loading={loading} approval={{ onApprove: vi.fn(), onReject: vi.fn() }} />,
    )
    expect(container.textContent).not.toContain('Worked through')
  })

  it.each([false, true])('does NOT collapse a run with an ok:false outcome (streaming=%s)', loading => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: 'Done.',
      segments: [
        { kind: 'tool', call: { id: 't1', name: 'get_workflow_schema', status: 'done' } },
        // status 'done' but a failed outcome — the card renders as failed, so it
        // must not hide behind the collapse summary.
        {
          kind: 'tool',
          call: { id: 't2', name: 'validate_workflow', status: 'done', result: { ok: false, message: 'bad' } },
        },
        { kind: 'tool', call: { id: 't3', name: 'validate_workflow', status: 'done' } },
        { kind: 'text', content: 'Done.' },
      ],
    }
    const { container } = render(<ChatMessages messages={[message]} loading={loading} />)
    expect(container.textContent).not.toContain('Worked through')
  })

  it('does NOT collapse a settled run that still has a running tool (stuck / timed out)', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      segments: [
        { kind: 'tool', call: { id: 't1', name: 'get_workflow_schema', status: 'done' } },
        { kind: 'tool', call: { id: 't2', name: 'list_workflows', status: 'done' } },
        { kind: 'tool', call: { id: 't3', name: 'validate_workflow', status: 'running' } },
      ],
    }
    // No `loading` → the turn has settled, so a still-running tool is stuck and
    // must stay visible rather than collapse.
    const { container } = render(<ChatMessages messages={[message]} />)
    expect(container.textContent).not.toContain('Worked through')
  })

  it('shows a streaming caret when the live turn ends on a tool segment', () => {
    const message: ChatUiMessage = {
      id: 'm1',
      role: 'assistant',
      content: 'Checking.',
      segments: [
        { kind: 'text', content: 'Checking.' },
        { kind: 'tool', call: { id: 't1', name: 'validate_workflow', status: 'running' } },
      ],
    }
    // `loading` + last message → this turn is streaming.
    const { container } = render(<ChatMessages messages={[message]} loading />)
    // The caret blinks on a hard step, not a pulse: `animate-pulse` is a 2s
    // ease fade, which is the cue a skeleton placeholder uses. Asserting the
    // caret animation by name also keeps this from passing on any other
    // decorative span that happens to pulse.
    const caret = container.querySelector('span[aria-hidden][class*="agent-caret"]')
    expect(caret).not.toBeNull()
  })
})
