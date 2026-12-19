import { describe, expect, it, vi } from 'vitest'

import {
  readCompletedSandboxTurn,
  type CompletedSandboxTurnSource,
} from '../../src/chat-routes/index'

function source(input: {
  completed?: unknown
  messages?: unknown[]
  result?: unknown
}): CompletedSandboxTurnSource {
  return {
    findCompletedTurn: vi.fn(async () => input.completed ?? null),
    session: vi.fn(() => ({
      messages: vi.fn(async () => input.messages ?? []),
      result: vi.fn(async () => input.result ?? {}),
    })),
  } as unknown as CompletedSandboxTurnSource
}

describe('readCompletedSandboxTurn', () => {
  it('fails closed when neither cache nor message belongs to the requested turn', async () => {
    const box = source({
      completed: {
        turnId: 'turn-other',
        sessionId: 'session-1',
        completedAt: '2026-07-29T00:00:01.000Z',
        result: { response: 'wrong answer' },
      },
      messages: [{
        id: 'assistant-other',
        role: 'assistant',
        timestamp: '2026-07-29T00:00:01.000Z',
        metadata: { turnId: 'turn-other', status: 'completed', completed: true },
        parts: [{ type: 'text', text: 'wrong answer' }],
      }],
    })

    await expect(readCompletedSandboxTurn(box, {
      turnId: 'turn-1',
      sessionId: 'session-1',
    })).rejects.toThrow('Completed Sandbox turn identity is inconsistent')
  })

  it('fails closed instead of guessing between duplicate completed messages', async () => {
    const duplicate = {
      id: 'assistant-duplicate',
      role: 'assistant',
      timestamp: '2026-07-29T00:00:01.000Z',
      metadata: { turnId: 'turn-1', status: 'completed', completed: true },
      parts: [{ type: 'text', text: 'ambiguous answer' }],
    }
    const box = source({
      messages: [duplicate, { ...duplicate, id: 'assistant-duplicate-2' }],
      result: { response: 'ambiguous answer' },
    })

    await expect(readCompletedSandboxTurn(box, {
      turnId: 'turn-1',
      sessionId: 'session-1',
    })).rejects.toThrow('Completed Sandbox turn identity is inconsistent')
  })

  it('recovers from the exact session message when the short-lived cache is unavailable', async () => {
    const box = {
      findCompletedTurn: vi.fn(async () => {
        throw new Error('cache unavailable')
      }),
      session: vi.fn(() => ({
        messages: vi.fn(async () => [{
          id: 'assistant-1',
          role: 'assistant',
          timestamp: '2026-07-29T00:00:01.000Z',
          metadata: { turnId: 'turn-1', status: 'completed', completed: true },
          parts: [
            { type: 'text', id: 'text-1', text: 'durable answer' },
            { type: 'step-finish', tokens: { input: 9, output: 2 } },
          ],
        }]),
        result: vi.fn(async () => ({
          response: 'durable answer',
          usage: { inputTokens: 9, outputTokens: 2 },
        })),
      })),
    } as unknown as CompletedSandboxTurnSource

    await expect(readCompletedSandboxTurn(box, {
      turnId: 'turn-1',
      sessionId: 'session-1',
    })).resolves.toMatchObject({
      text: 'durable answer',
      usage: { inputTokens: 9, outputTokens: 2 },
    })
  })

  it('keeps the reasoning and tool parts of a sidecar message named after the turn (disco-agent#623)', async () => {
    // The sidecar's run history names the message after the execution id and stamps no turn id.
    const turn = source({
      messages: [{
        id: 'turn-1',
        role: 'assistant',
        timestamp: '2026-12-19T00:00:01.000Z',
        metadata: { status: 'completed', completed: true },
        parts: [
          { type: 'reasoning', id: 'reasoning-1', text: 'Check the capital first.' },
          { type: 'tool', id: 'tool-1', callID: 'call-1', tool: 'bash', state: { status: 'completed', input: { command: 'echo Lisbon' }, output: 'Lisbon' } },
          { type: 'text', id: 'text-1', text: 'Lisbon.' },
        ],
      }],
      result: { response: 'Lisbon.' },
    })

    const reply = await readCompletedSandboxTurn(turn, { turnId: 'turn-1', sessionId: 'session-1' })
    expect(reply?.text).toBe('Lisbon.')
    const types = (reply?.parts ?? []).map((part) => (part as { type?: string }).type)
    expect(types).toContain('reasoning')
    expect(types.some((type) => type === 'tool' || type?.startsWith('tool-'))).toBe(true)
  })

  it('still refuses a sidecar message whose stamped turn id names another turn', async () => {
    const turn = source({
      messages: [{
        id: 'turn-1',
        role: 'assistant',
        metadata: { turnId: 'turn-2', status: 'completed', completed: true },
        parts: [{ type: 'text', id: 'text-1', text: 'other' }],
      }],
    })
    await expect(readCompletedSandboxTurn(turn, { turnId: 'turn-1', sessionId: 'session-1' })).resolves.toBeNull()
  })
})
