// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'

import { ChatMessages, segmentsFromParts, type ChatTryAgainInput, type ChatUiMessage, type ComposerSendResult } from './index'
import { createToolRegistry } from './tool-renders/registry'
import { nativeTools } from './tool-renders/native-tools'

const NOT_ARRIVED = 'The answer did not arrive.'
const REFUSED = "That model isn't available here. Choose another model and send again."

/** A stored assistant row, projected from its parts as a product's history loader does. */
const row = (id: string, parts: Array<Record<string, unknown>>, content = ''): ChatUiMessage =>
  ({ id, role: 'assistant', content, parts, segments: segmentsFromParts(parts) })
const failed = (id: string, notice: Record<string, unknown> = {}) => row(id, [{ type: 'notice', id: `native-failure-${id}`,
  noticeKind: 'error', code: 'native_completion_failed', text: NOT_ARRIVED, retryable: true, ...notice }])
const hello: ChatUiMessage = { id: 'u1', role: 'user', content: 'hello' }

/** The failed notice that says `text`, where its Try again lives. */
const noticeOf = (text: string) => screen.getByText(text).closest('[data-notice-tone="error"]') as HTMLElement

/** The product's send path as a recorder: every Try again it received, answered with `outcome`. */
function product(outcome: () => ComposerSendResult = () => ({ ok: true })) {
  const sent: ChatTryAgainInput[] = []
  return { sent, onTryAgain: (input: ChatTryAgainInput) => { sent.push(input); return outcome() } }
}

describe('a failed answer offers Try again', () => {
  it('draws Try again inside the failed notice, and sends that answer with the question that began it', async () => {
    const send = product()
    render(<ChatMessages messages={[hello, failed('a1')]} onTryAgain={send.onTryAgain} />)

    await act(async () => { fireEvent.click(within(noticeOf(NOT_ARRIVED)).getByRole('button', { name: 'Try again' })) })

    expect(send.sent).toEqual([{ answer: expect.objectContaining({ id: 'a1' }), question: hello }])
    expect(within(noticeOf(NOT_ARRIVED)).getByRole('status').textContent).toBe('Sent again')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('offers none on a refusal, which would fail the same way again', () => {
    const send = product()
    render(<ChatMessages messages={[hello, failed('a1', { code: 'MODEL_REFUSED', text: REFUSED, retryable: false })]} onTryAgain={send.onTryAgain} />)
    expect(screen.getByText(REFUSED)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('offers none without the product callback', () => {
    render(<ChatMessages messages={[hello, failed('a1')]} />)
    expect(screen.getByText(NOT_ARRIVED)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('disables Try again while a turn is running and while it sends', async () => {
    let finish: (outcome: { ok: true }) => void = () => {}
    const send = product(() => new Promise<{ ok: true }>((resolve) => { finish = resolve }))
    const { rerender } = render(<ChatMessages messages={[hello, failed('a1'), { id: 'u2', role: 'user', content: 'next' }]}
      loading onTryAgain={send.onTryAgain} />)
    expect((screen.getByRole('button', { name: 'Try again' }) as HTMLButtonElement).disabled).toBe(true)

    rerender(<ChatMessages messages={[hello, failed('a1')]} onTryAgain={send.onTryAgain} />)
    const button = screen.getByRole('button', { name: 'Try again' }) as HTMLButtonElement
    expect(button.disabled).toBe(false)
    await act(async () => { fireEvent.click(button) })
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(send.sent).toHaveLength(1)
    await act(async () => { finish({ ok: true }) })
    expect(within(noticeOf(NOT_ARRIVED)).getByRole('status').textContent).toBe('Sent again')
  })

  it('keeps Try again and says why when the product refuses the send', async () => {
    const send = product(() => ({ ok: false, error: 'Wait for the current answer, then try again.' }))
    render(<ChatMessages messages={[hello, failed('a1')]} onTryAgain={send.onTryAgain} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })

    const notice = noticeOf(NOT_ARRIVED)
    expect(within(notice).getByRole('alert').textContent).toBe('Wait for the current answer, then try again.')
    expect((within(notice).getByRole('button', { name: 'Try again' }) as HTMLButtonElement).disabled).toBe(false)
    expect(within(notice).queryByRole('status')).toBeNull()
  })

  it('says the question was not sent when the product throws', async () => {
    const send = product(() => { throw new Error('') })
    render(<ChatMessages messages={[hello, failed('a1')]} onTryAgain={send.onTryAgain} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
    expect(within(noticeOf(NOT_ARRIVED)).getByRole('alert').textContent).toBe('Your question was not sent again.')
  })

  it("leaves the thread's own error row the only control while it offers Retry", () => {
    const send = product()
    render(<ChatMessages messages={[hello, failed('a1')]} error="The connection dropped." onRetry={() => {}} onTryAgain={send.onTryAgain} />)
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('offers Try again on each of two failed answers, for its own question', async () => {
    const send = product()
    const noWork: ChatUiMessage = { id: 'u0', role: 'user', content: 'no work?' }
    render(<ChatMessages messages={[noWork, failed('a0'), hello, failed('a1')]} onTryAgain={send.onTryAgain} />)
    const buttons = screen.getAllByRole('button', { name: 'Try again' })
    expect(buttons).toHaveLength(2)
    await act(async () => { fireEvent.click(buttons[0]!) })
    expect(send.sent.map(({ answer, question }) => [answer.id, question.content])).toEqual([['a0', 'no work?']])
  })

  it('draws Try again in the notice of a turn rendered through a tool registry', async () => {
    const send = product()
    const parts = [
      { type: 'tool', id: 'p1', tool: 'bash', state: { status: 'completed', input: { command: 'ls' }, output: 'a' } },
      { type: 'notice', id: 'native-failure-a1', noticeKind: 'error', code: 'native_completion_failed', text: NOT_ARRIVED, retryable: true },
    ]
    render(<ChatMessages messages={[hello, row('a1', parts)]} tools={createToolRegistry(nativeTools)} onTryAgain={send.onTryAgain} />)
    await act(async () => { fireEvent.click(within(noticeOf(NOT_ARRIVED)).getByRole('button', { name: 'Try again' })) })
    expect(send.sent.map(({ answer }) => answer.id)).toEqual(['a1'])
  })

  it('offers none on one agent’s share of a turn several agents answered', () => {
    const send = product()
    const parts = [
      { type: 'speaker', id: 'ada', name: 'Ada' },
      { type: 'text', text: 'Here is my half.' },
      { type: 'speaker', id: 'bo', name: 'Bo', state: 'failed' },
      { type: 'notice', id: 'speaker-failed:bo', noticeKind: 'error', text: NOT_ARRIVED, retryable: true },
    ]
    render(<ChatMessages messages={[hello, row('a1', parts)]} onTryAgain={send.onTryAgain} />)
    expect(screen.getByText(NOT_ARRIVED)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })
})
