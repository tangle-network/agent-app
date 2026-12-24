// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSandboxChatProducer } from '../../src/chat-routes/sandbox-producer'
import { ChatMessages } from '../../src/web-react/chat-messages'
import type { ChatUiMessage } from '../../src/web-react/chat-message-types'
import { consumeChatStream } from '../../src/web-react/chat-stream'
import { liveChatMessage } from '../../src/web-react/message-projection'
import { AssistantTranscript } from '../../src/assistant/transcript'

beforeEach(() => vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame', 'cancelAnimationFrame'] }))
afterEach(() => { cleanup(); vi.useRealTimers() })

const empty: ChatUiMessage = { id: 'a', role: 'assistant', content: '' }

function openTurn() {
  let publish!: (message: ChatUiMessage) => void
  function Thread() {
    const [message, setMessage] = useState(empty)
    publish = setMessage
    return <ChatMessages messages={[message]} loading followLatest={false} />
  }
  const view = render(<Thread />)
  let writer!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start(controller) { writer = controller } })
  let latest = empty
  const projected = liveChatMessage('a', message => { latest = message; publish(message) })
  const consumed = consumeChatStream(body, projected.callbacks)
  return {
    ...view,
    latest: () => latest,
    async send(...events: unknown[]) {
      writer.enqueue(new TextEncoder().encode(events.map(event => JSON.stringify(event)).join('\n') + '\n'))
      await act(async () => {})
    },
    frame: () => act(() => vi.advanceTimersByTime(16)),
    async close() {
      writer.close()
      await act(async () => { await consumed })
    },
  }
}

it('paints all 60 pieces on their next frame, without rebuilding the same frame twice', async () => {
  const turn = openTurn()
  let text = ''
  for (let i = 0; i < 60; i++) {
    const piece = `Word ${i}. `
    await turn.send({ type: 'text', text: piece })
    expect(turn.latest().content).toBe(text)
    text += piece
    turn.frame()
    expect(turn.container.querySelector('[data-chat-content="assistant"]')?.textContent?.trimEnd()).toBe(text.trimEnd())
  }
  await turn.close()
})

it('keeps both growing thoughts in order, even after settlement and reload', async () => {
  const part = (id: string, type: string, text: string) => ({ type: 'message.part.updated', data: { part: { type, id, text } } })
  const producer = createSandboxChatProducer({ events: (async function* () {
    yield part('one', 'reasoning', 'Check')
    yield part('two', 'reasoning', 'Count')
    yield part('one', 'reasoning', 'Check rooms.')
    yield part('two', 'reasoning', 'Count beds.')
    yield part('three', 'text', 'Four beds.')
    yield { type: 'result', data: { finalText: 'Four beds.' } }
  })() })
  const turn = openTurn()
  const observed: string[][] = []
  for await (const event of producer.stream) {
    await turn.send(event)
    turn.frame()
    if (event.type === 'reasoning') {
      observed.push(screen.getAllByRole('region', { name: 'Reasoning' }).map(row => row.textContent!))
    }
  }
  expect(observed).toEqual([['Check'], ['Check', 'Count'], ['Check rooms.', 'Count'], ['Check rooms.', 'Count beds.']])
  await turn.close()
  expect(turn.latest().segments?.map(s => s.kind)).toEqual(['reasoning', 'reasoning', 'text'])
  turn.rerender(<ChatMessages messages={[turn.latest()]} />)
  expect(screen.getAllByRole('button', { name: /Thought/ })).toHaveLength(2)
  turn.unmount()
  const parts = JSON.parse(JSON.stringify(producer.assistantParts!()))
  render(<ChatMessages messages={[{ ...empty, parts, content: 'Four beds.' }]} />)
  const rows = screen.getAllByRole('button', { name: /Thought/ })
  expect(rows).toHaveLength(2)
  for (const row of rows) fireEvent.click(row)
  expect(screen.getAllByRole('region', { name: 'Reasoning' }).map(row => row.textContent)).toEqual(['Check rooms.', 'Count beds.'])
})

it('shows each running tool snapshot in the open card before the tool finishes', async () => {
  const snapshots = ['First line', 'First line\nSecond line', 'First line\nSecond line\nThird line']
  const producer = createSandboxChatProducer({ events: (async function* () {
    for (const output of snapshots) yield { type: 'message.part.updated', data: { part: {
      id: 'rooms', type: 'tool', tool: 'check_rooms', state: { status: 'running', output },
    } } }
    yield { type: 'message.part.updated', data: { part: { id: 'rooms', type: 'tool', tool: 'check_rooms',
      state: { status: 'completed', output: snapshots.at(-1) } } } }
  })() })
  const turn = openTurn()
  const displayed: string[] = []
  for await (const event of producer.stream) {
    await turn.send(event)
    turn.frame()
    if (event.type === 'tool_call') fireEvent.click(screen.getByRole('button', { name: /Check rooms/i }))
    if (event.type === 'tool.event') displayed.push(turn.container.querySelector('pre')!.textContent!)
  }
  await turn.close()
  expect(displayed).toEqual(snapshots)
})

it('drains a suspended frame in arrival order when the stream closes', async () => {
  const turn = openTurn()
  await turn.send({ type: 'text', text: 'First ' }, { type: 'text', text: 'second.' })
  await turn.close()
  expect(turn.latest().content).toBe('First second.')
  turn.frame()
  expect(turn.latest().content).toBe('First second.')
})

// The panel uses the peer's default tool detail. Remove .fails when the peer
// accepts running output in src/run/expanded-tool-detail.tsx.
it.fails('shows running output in the installed generic assistant tool detail', () => {
  render(<AssistantTranscript view={{ messages: [{ id: 'tool-count', role: 'tool', text: '',
    tool: { name: 'count_rooms', status: 'running', output: 'Room 101 passed.' } }],
    model: null, isThinking: false, isStreaming: true, streamingId: null, reasoning: null, pendingProposals: [],
    usage: null, renderProposal: () => null }} />)
  fireEvent.click(screen.getByRole('button', { name: /Count rooms/i }))
  expect(screen.queryByText('Room 101 passed.')).toBeTruthy()
})
