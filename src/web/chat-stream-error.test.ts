import { describe, expect, it } from 'vitest'
import { parseChatStreamErrorEvent } from './chat-stream-error'

describe('a stream error says whether sending the same message again can help', () => {
  it("takes the server's own word over the code", () => {
    expect(parseChatStreamErrorEvent({ type: 'error', data: { message: 'Insufficient credits.', code: 'sandbox.stream_failed', retryable: false } }))
      .toMatchObject({ code: 'sandbox.stream_failed', retryable: false })
    expect(parseChatStreamErrorEvent({ type: 'error', data: { message: 'That answer stopped.', code: 'AGENT_EXECUTION_FAILED', retryable: true } }))
      .toMatchObject({ code: 'AGENT_EXECUTION_FAILED', retryable: true })
  })

  it('without one, offers a severed sandbox turn again and leaves any other failure unsaid', () => {
    expect(parseChatStreamErrorEvent({ type: 'error', data: { message: 'Severed.', code: 'sandbox.stream_failed' } }).retryable).toBe(true)
    expect(parseChatStreamErrorEvent({ type: 'error', data: { message: 'Failed.', code: 'AGENT_EXECUTION_FAILED' } })).not.toHaveProperty('retryable')
    expect(parseChatStreamErrorEvent({ type: 'error', data: { message: 'Failed.', retryable: 'yes' } })).not.toHaveProperty('retryable')
  })
})
