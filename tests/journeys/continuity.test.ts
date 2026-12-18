import { describe, expect, it, vi } from 'vitest'
import type { Locator, Page } from 'playwright'
import { checkConversation, followSavedResult, runConversationVisit, type ConversationSurface, type ConversationView } from '../../src/journeys/continuity.js'
import type { Journey } from '../../src/journeys/journey.js'

const prior: ConversationView = {
  thread: 'job-a', turns: [{ question: 'How much?', answer: 'Hold 350.' }],
  bottomGap: 0, lastLineVisible: true, sideways: 0, composerVisible: true,
}
const next = { question: 'Really?', answer: 'The revision says 210.' }
const current = { ...prior, turns: [...prior.turns, next] }

describe('conversation continuity', () => {
  it('permits reflow, but proves the new turn separately', () => {
    const wrapped = { ...prior, turns: [{ question: 'How  much?', answer: 'Hold\n350.' }] }
    checkConversation(wrapped, prior)
    checkConversation(current, wrapped, next.question)
    expect(() => checkConversation(current, prior, 'Wrong question')).toThrow(/Submitted/)
  })

  it.each([
    [{ thread: 'same-looking-copy' }, /changed/],
    [{ turns: [] }, /count/],
    [{ turns: [next] }, /turn 1/],
    [{ bottomGap: 823 }, /823px/],
    [{ lastLineVisible: false }, /covered/],
    [{ composerVisible: false }, /composer/],
    [{ sideways: 20 }, /overflow/],
  ] as [Partial<ConversationView>, RegExp][])('rejects %j on resume', (patch, error) => {
    expect(() => checkConversation({ ...prior, ...patch }, prior)).toThrow(error)
  })

  it('requires a real address and both sides of every saved turn', () => {
    expect(() => checkConversation({ ...prior, thread: '' })).toThrow(/address/)
    expect(() => checkConversation({ ...prior, turns: [{ question: 'What?', answer: '  ' }] })).toThrow(/incomplete/i)
  })

  it.each(['', prior.thread])('uses the opening action only without a thread, then resumes (%j)', async thread => {
    const states = [{ ...prior, thread, turns: [] }, prior, prior, prior, current]
    let displayed: ConversationView
    const page = {
      locator: () => ({ evaluate: async () => { displayed = states.shift()!; return displayed } }),
    } as unknown as Page
    const surface: ConversationSurface = { viewport: 'main', questions: '.ask', answers: '.answer', composer: 'textarea', thread: () => displayed.thread }
    const sent = async () => ({ outcome: 'completed' })
    const sendNew = vi.fn(sent)
    const sendInThread = vi.fn(sent)
    const journey = { sendNew, sendInThread, shot: vi.fn(), step: (_: string, work: () => Promise<void>) => work() } as unknown as Journey
    const enter = vi.fn()
    const verify = vi.fn()
    const ask = vi.fn(async turns => turns.length ? next.question : 'How much?')
    const steps = [{ caption: 'Check revision', ask, verify }]
    const prepare = vi.fn()
    const field = await runConversationVisit(journey, page, surface, { label: 'field', enter, steps })
    const result = await runConversationVisit(journey, page, surface, {
      label: 'office', enter, steps: [{ ...steps[0]!, prepare }],
    }, field)
    expect(enter).toHaveBeenLastCalledWith(page, prior)
    expect(prepare).toHaveBeenCalledWith(page, prior)
    expect(ask).toHaveBeenLastCalledWith(prior.turns)
    expect(sendNew).toHaveBeenCalledTimes(thread ? 0 : 1)
    expect(sendInThread).toHaveBeenCalledTimes(thread ? 2 : 1)
    expect(sendInThread).toHaveBeenLastCalledWith(page, next.question, expect.any(Object))
    expect(verify).toHaveBeenCalledTimes(2)
    expect(result).toEqual(current)
  })
})

it('opens the actual same-app link and rechecks the destination after refresh', async () => {
  const reload = vi.fn()
  const click = vi.fn()
  const verify = vi.fn()
  const page = { url: () => 'https://app.test/#chat', waitForURL: vi.fn(), reload } as unknown as Page
  const link = (href: string | null) => ({ click, getAttribute: async () => href, isVisible: async () => true }) as unknown as Locator
  for (const bad of [null, '#chat', 'https://another.test/doc', 'javascript:void(0)'])
    await expect(followSavedResult(page, link(bad), verify)).rejects.toThrow()
  expect(click).not.toHaveBeenCalled()
  await expect(followSavedResult(page, link('#doc-5'), verify)).resolves.toBe('https://app.test/#doc-5')
  expect(click).toHaveBeenCalledTimes(1)
  expect(verify).toHaveBeenCalledTimes(2)
  expect(verify.mock.invocationCallOrder[0]).toBeLessThan(reload.mock.invocationCallOrder[0]!)
  expect(verify.mock.invocationCallOrder[1]).toBeGreaterThan(reload.mock.invocationCallOrder[0]!)
})
