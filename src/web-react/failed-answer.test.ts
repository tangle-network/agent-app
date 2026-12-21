import { describe, expect, it } from 'vitest'
import type { ChatUiMessage } from './chat-message-types'
import { failedAnswerQuestions } from './failed-answer'
import { segmentsFromParts } from './message-projection'

/** A stored assistant row as a product loads it: its parts projected by the shared projection. */
const answer = (id: string, notice?: Record<string, unknown>): ChatUiMessage => {
  const parts = notice ? [{ type: 'notice', id: `native-failure-${id}`, noticeKind: 'error', ...notice }] : [{ type: 'text', text: 'Here it is.' }]
  return { id, role: 'assistant', content: notice ? '' : 'Here it is.', parts, segments: segmentsFromParts(parts) }
}
const failed = (id: string) => answer(id, { code: 'native_completion_failed', text: 'The answer did not arrive.', retryable: true })
const ask = (id: string, content: string, author?: ChatUiMessage['author']): ChatUiMessage =>
  ({ id, role: 'user', content, ...(author ? { author } : {}) })

describe('failed answers that offer Try again', () => {
  it('maps each failed answer to the question that began it', () => {
    // Magnetar, 19 Dec: "no work?" and "hello" each ended in an answer that did not arrive.
    const noWork = ask('u1', 'no work?')
    const hello = ask('u2', 'hello')
    const questions = failedAnswerQuestions([noWork, failed('a1'), hello, failed('a2')])
    expect([...questions]).toEqual([['a1', noWork], ['a2', hello]])
  })

  it("offers none for an answer to someone else's question, and uses the viewer's id to tell", () => {
    const viewer = { id: 'rowan', name: 'Rowan' }
    const colleague = { id: 'sam', name: 'Sam' }
    const mine = ask('u1', 'mine', viewer)
    expect([...failedAnswerQuestions([ask('u0', 'theirs', colleague), failed('a0'), mine, failed('a1')], 'rowan')])
      .toEqual([['a1', mine]])
  })

  it('offers none once the viewer has sent the same question again', () => {
    const hello = ask('u1', 'hello')
    const again = ask('u2', '  hello ')
    expect([...failedAnswerQuestions([hello, failed('a1'), again, failed('a2')])]).toEqual([['a2', again]])
    expect(failedAnswerQuestions([hello, failed('a1'), again, answer('a2')]).size).toBe(0)
  })

  it('offers none for a refusal, an answer, a warning or a question without words', () => {
    const hello = ask('u1', 'hello')
    expect(failedAnswerQuestions([hello, answer('a1', { code: 'native_dispatch_refused', text: 'Insufficient credits.', retryable: false })]).size).toBe(0)
    expect(failedAnswerQuestions([hello, answer('a1')]).size).toBe(0)
    expect(failedAnswerQuestions([hello, answer('a1', { noticeKind: 'warning', text: 'Rate limited once.' })]).size).toBe(0)
    expect(failedAnswerQuestions([ask('u1', '   '), failed('a1')]).size).toBe(0)
  })

  it('offers none on a later failed row once an earlier row answered the question', () => {
    // An autonomous turn (a mission step, a queue job) fails after the viewer's question was answered or refused:
    // sending that question again would answer it a second time.
    const hello = ask('u1', 'hello')
    expect(failedAnswerQuestions([hello, answer('a1'), failed('a2')]).size).toBe(0)
    const refused = answer('a1', { code: 'MODEL_REFUSED', text: "That model isn't available here.", retryable: false })
    expect(failedAnswerQuestions([hello, refused, failed('a2')]).size).toBe(0)
  })

  it('keeps the question for a failure written after an empty or thinking-only row, and offers it on one row', () => {
    const hello = ask('u1', 'hello')
    const empty: ChatUiMessage = { id: 'a0', role: 'assistant', content: '' }
    const thinking: ChatUiMessage = { id: 'a0', role: 'assistant', content: '', segments: [{ kind: 'reasoning', content: 'Reading the thread.' }] }
    expect([...failedAnswerQuestions([hello, empty, failed('a1')])]).toEqual([['a1', hello]])
    expect([...failedAnswerQuestions([hello, thinking, failed('a1')])]).toEqual([['a1', hello]])
    expect([...failedAnswerQuestions([hello, failed('a1'), failed('a2')])]).toEqual([['a1', hello]])
  })

  it('offers none for a row whose failure notice the product left out of its segments', () => {
    const row = { ...failed('a1'), segments: undefined }
    expect(failedAnswerQuestions([ask('u1', 'hello'), row]).size).toBe(0)
  })

  it('reads only the last error notice of a row', () => {
    const parts = [
      { type: 'notice', id: 'n1', noticeKind: 'error', text: 'The answer did not arrive.', retryable: true },
      { type: 'notice', id: 'n2', noticeKind: 'error', text: "That model isn't available here.", retryable: false },
    ]
    const row: ChatUiMessage = { id: 'a1', role: 'assistant', content: '', parts, segments: segmentsFromParts(parts) }
    expect(failedAnswerQuestions([ask('u1', 'hello'), row]).size).toBe(0)
  })
})
