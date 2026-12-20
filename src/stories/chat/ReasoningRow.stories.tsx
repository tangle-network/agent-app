import { useEffect, useState, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import {
  ChatMessages,
  ReasoningRow,
  useChatScroll,
  consumeChatStream,
  liveChatMessage,
  type ChatUiMessage,
} from '../../web-react'
import { Button } from '@tangle-network/ui/primitives'

/**
 * Replay the same ordered NDJSON records the chat app consumes.
 */
const meta: Meta<typeof ReasoningRow> = {
  title: 'Chat/ReasoningRow',
  component: ReasoningRow,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-background py-6 text-foreground">
        <Story />
      </div>
    ),
  ],
}

export default meta
type Story = StoryObj<typeof ReasoningRow>

/** A reasoning summary as a gpt-6 model streams it: a bold heading, then prose, in small deltas. */
const REASONING = [
  '**Checking', ' what is', ' ready**\n\n', 'The question is', ' how many rooms', ' can take a guest', ' tonight.',
  ' Ready means', ' cleaned and', ' inspected,', ' so I should', ' count only rooms', ' whose last inspection', ' passed.',
  '\n\n**Answering', ' briefly**\n\n', 'Four rooms', ' passed inspection', ' this afternoon;', ' I will give', ' the number', ' and name them.',
]
const ANSWER = ['Four rooms ', 'are ready tonight: ', '101, 104, 207 ', 'and 210.']

type Replay = 'thoughts' | 'answer' | 'tool'
const question: Record<Replay, string> = {
  thoughts: 'How many rooms are ready tonight?',
  answer: 'What did the morning walk cover?',
  tool: 'Which rooms passed inspection?',
}

function replayEvents(replay: Replay): Record<string, unknown>[] {
  if (replay === 'answer') {
    const words = ('The morning walk started beside the river and continued past the old bridge. ' +
      'We stopped at the garden to check the young trees and followed the path back to the market. ' +
      'Along the way we saw the first spring flowers, two herons fishing near the bank, and a family of ducks resting beside the reeds in the warm morning sun.').split(' ')
    return words.map((word, i) => ({ type: 'text', text: (i ? ' ' : '') + word }))
  }
  if (replay === 'tool') {
    const lines = ['Room 101 passed.', 'Room 104 passed.', 'Room 207 passed.']
    return [
      { type: 'tool_call', call: { toolCallId: 'rooms', toolName: 'check_rooms', args: {} } },
      ...lines.map((_, i) => ({ type: 'tool.event', data: { kind: 'output', toolCallId: 'rooms', data: lines.slice(0, i + 1).join('\n') } })),
      { type: 'tool_result', toolCallId: 'rooms', outcome: { ok: true, result: lines.join('\n') } },
    ]
  }
  return [
    ...REASONING.map((text, i) => ({ type: 'reasoning', partId: i < 14 ? 'count' : 'answer', text })),
    ...ANSWER.map(text => ({ type: 'text', text })),
  ]
}

function LiveTurnDemo({ replay = 'thoughts' }: { replay?: Replay }) {
  const [run, setRun] = useState(0)
  const [message, setMessage] = useState<ChatUiMessage>({ id: 'answer', role: 'assistant', content: '' })
  const [streaming, setStreaming] = useState(true)
  useEffect(() => {
    let active = true
    const live = liveChatMessage(`answer-${run}`, next => { if (active) setMessage(next) })
    live.reset()
    setStreaming(true)
    const events = replayEvents(replay)
    const encoder = new TextEncoder()
    const gap = replay === 'tool' ? 1000 : replay === 'answer' ? 16 : 200
    let index = 0
    let closed = false
    let timer: ReturnType<typeof setInterval>
    let source: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      source = controller
      timer = setInterval(() => {
        if (index < events.length) controller.enqueue(encoder.encode(JSON.stringify(events[index++]) + '\n'))
        else { clearInterval(timer); closed = true; controller.close() }
      }, gap)
    } })
    void consumeChatStream(body, live.callbacks).then(() => { if (active) setStreaming(false) })
    return () => { active = false; clearInterval(timer); if (!closed) source.close() }
  }, [run, replay])
  return <div>
    <ChatMessages messages={[{ id: 'question', role: 'user', content: question[replay] }, message]} loading={streaming} />
    <div className="mx-auto w-full max-w-3xl px-6">
      <Button variant="outline" onClick={() => setRun(n => n + 1)}>Replay turn</Button>
    </div>
  </div>
}

export const LiveTurn: Story = { render: () => <LiveTurnDemo /> }
export const StreamingAnswer: Story = { render: () => <LiveTurnDemo replay="answer" /> }
export const ToolOutput: Story = { render: () => <LiveTurnDemo replay="tool" /> }

const framed = (row: ReactNode) => <div className="mx-auto w-full max-w-3xl px-6">{row}</div>

/** Mid-thought: the model started eight seconds ago and is still reasoning. */
export const Thinking: Story = {
  render: function ThinkingStory() {
    const [startedAt] = useState(() => Date.now() - 8_000)
    return framed(<ReasoningRow text={REASONING.slice(0, 9).join('')} startedAt={startedAt} />)
  },
}

/** A reloaded turn: the saved reasoning parts, read back collapsed with how long the model thought. */
export const Saved: Story = {
  render: () => {
    return framed(<ChatMessages messages={[{ id: 'saved', role: 'assistant', content: ANSWER.join(''), parts: [
      { type: 'reasoning', text: REASONING.slice(0, 14).join(''), time: { start: 1000, end: 4200 } },
      { type: 'reasoning', text: REASONING.slice(14).join(''), time: { start: 5000, end: 8100 } },
      { type: 'text', text: ANSWER.join('') },
    ] }]} />)
  },
}

/** A turn saved before reasoning carried its times: still collapsed and expandable, without a duration. */
export const SavedWithoutTimes: Story = {
  name: 'Saved without times',
  render: () => framed(<ReasoningRow text={REASONING.join('')} />),
}

/** A turn without reasoning: the row renders nothing. */
export const NoReasoning: Story = {
  name: 'No reasoning',
  render: () => framed(<ReasoningRow text="" />),
}

/** Long continuous reasoning: use wheel, keyboard or touch to read earlier paragraphs. */
export const StreamingReading: Story = {
  render: function StreamingReadingStory() {
    const paragraph = (n: number) => `**Step ${n}.** Compare the evidence with the goal. Keep the earlier observations visible while new reasoning arrives. The reader should be able to pause here and understand the tradeoff before returning to the latest update.\n\n`
    const [text, setText] = useState(() => Array.from({ length: 12 }, (_, i) => paragraph(i + 1)).join(''))
    useEffect(() => {
      let n = 12
      const timer = setInterval(() => setText(value => value + paragraph(++n)), 350)
      return () => clearInterval(timer)
    }, [])
    const scroll = useChatScroll()
    return (
      <div className="mx-auto flex h-[85dvh] max-w-3xl flex-col px-4">
        <div ref={scroll.viewportRef} data-transcript-viewport tabIndex={0} role="region" aria-label="Conversation"
          className="min-h-0 flex-1 overflow-y-auto">
          <div ref={scroll.contentRef} className="space-y-6 py-4">
            {Array.from({ length: 8 }, (_, i) => <p key={i} className="py-4">Earlier message {i + 1}: retain the conversation while the model works.</p>)}
            <ReasoningRow text={text} thinking />
            <p>Tool activity and answers appear here without taking the reader away.</p>
          </div>
        </div>
        {!scroll.following && <Button type="button" variant="outline" onClick={scroll.jumpToLatest}>Jump to latest message</Button>}
      </div>
    )
  },
}
