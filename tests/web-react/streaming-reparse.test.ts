// @vitest-environment jsdom
// The transport owns the paint clock. Markdown receives one complete prefix per
// frame and changing neighboring rows does not reparse unchanged text.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement, useState } from 'react'
import { act, cleanup, render } from '@testing-library/react'

import { ChatMessages, consumeChatStream, liveChatMessage, type ChatUiMessage } from '../../src/web-react/index'

afterEach(cleanup)

// Drive requestAnimationFrame manually so we control the per-frame dt and can
// step the reveal one frame at a time.
let rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = []
let rafId = 0
let now = 0

beforeEach(() => {
  rafCallbacks = []
  rafId = 0
  now = 0
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
    const id = ++rafId
    rafCallbacks.push({ id, cb })
    return id
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id: number) => {
    rafCallbacks = rafCallbacks.filter((r) => r.id !== id)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** Flush every currently-queued rAF callback, advancing the clock by `dtMs`.
 *  Callbacks scheduled DURING the flush run on the next flush, not this one. */
function flushFrame(dtMs: number) {
  now += dtMs
  const pending = rafCallbacks
  rafCallbacks = []
  act(() => {
    for (const { cb } of pending) cb(now)
  })
}

describe('streaming markdown re-parse', () => {
  it('parses all pieces from one frame together and stays idle between updates', async () => {
    const renderMarkdown = vi.fn((content: string) => createElement('p', null, content))
    const page = (message: ChatUiMessage) => createElement(ChatMessages, {
      messages: [message], loading: true, followLatest: false, renderMarkdown,
    })
    let publish!: (message: ChatUiMessage) => void
    function Host() {
      const [current, setCurrent] = useState<ChatUiMessage>({ id: 'a', role: 'assistant', content: '' })
      publish = setCurrent
      return page(current)
    }
    render(createElement(Host))
    const message = liveChatMessage('a', next => publish(next))
    let writer!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start(controller) { writer = controller } })
    const consumed = consumeChatStream(body, message.callbacks)
    const send = async (text: string) => {
      writer.enqueue(new TextEncoder().encode(JSON.stringify({ type: 'text', text }) + '\n'))
      await act(async () => {})
    }
    await send('Hello')
    await send(' world')
    expect(renderMarkdown).not.toHaveBeenCalledWith('Hello')
    flushFrame(16)
    expect(renderMarkdown).toHaveBeenLastCalledWith('Hello world')
    expect(renderMarkdown).not.toHaveBeenCalledWith('Hello')
    const afterFirstPaint = renderMarkdown.mock.calls.length
    flushFrame(16)
    expect(renderMarkdown).toHaveBeenCalledTimes(afterFirstPaint)
    await send('!')
    flushFrame(16)
    expect(renderMarkdown).toHaveBeenCalledTimes(afterFirstPaint + 1)
    expect(renderMarkdown).toHaveBeenLastCalledWith('Hello world!')
    writer.close()
    await consumed
    expect(rafCallbacks).toHaveLength(0)
  })

  it('a non-streaming (historical) message parses exactly once', () => {
    const renderMarkdown = vi.fn((content: string) => createElement('p', null, content))
    const messages: ChatUiMessage[] = [
      { id: 'a1', role: 'assistant', content: 'done answer' },
    ]
    render(
      createElement(ChatMessages, {
        messages,
        loading: false, // not streaming → full text immediately, no rAF
        renderMarkdown,
      }),
    )
    // No rAF should have been queued for a non-streaming message.
    expect(rafCallbacks.length).toBe(0)
    expect(renderMarkdown).toHaveBeenCalledTimes(1)
    expect(renderMarkdown).toHaveBeenCalledWith('done answer')
  })
})
