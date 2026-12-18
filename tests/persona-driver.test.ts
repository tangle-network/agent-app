import { expect, it } from 'vitest'
import type { ChatClient, ChatRequest } from '@tangle-network/agent-eval'
import { userTurnContextDigest } from '@tangle-network/agent-eval/multishot'
import { decidePersonaTurn, decidePersonaTurnWithEvidence, type DecidePersonaTurnOpts, type DecidePersonaTurnWithEvidenceOpts } from '../src/eval'

async function drive(history: DecidePersonaTurnOpts['history']) {
  const prompts: string[] = []
  const message = await decidePersonaTurn({
    defaultModel: 'participant', transport: 'mock',
    async chat(input) {
      prompts.push(...input.messages.map(m => String(m.content)))
      return {
        content: 'Which substrate is approved?', model: 'participant', servedModel: 'participant',
        usage: { promptTokens: 50, completionTokens: 6, totalTokens: 56 }, durationMs: 23, costUsd: 0,
        finishReason: 'stop', raw: {},
      }
    },
  }, {
    actor: 'simulated-owner', model: 'participant', history,
    persona: { id: 'owner', maxTurns: 5, role: 'owner', expertise: 'a busy owner', goal: 'Verify a submittal', completionCriteria: [], rigor: 'relentless',
      pressurePoints: ['Unapproved substitution'], curveballs: ['A late delivery'] },
    state: { tasks: 1, events: history.length, vaultFiles: ['original.pdf'], proposals: { pending: 0, approved: 0, rejected: 0 }, codeBlocks: 0, generations: 0 },
    productContext: 'Review the original and keep the request short.',
  })
  expect(message).toBe('Which substrate is approved?')
  return prompts.join('\n')
}

it('starts from the user brief without inviting a critique of an answer that never happened', async () => {
  const prompt = await drive([])
  expect(prompt).toContain('Verify a submittal')
  expect(prompt).toContain('original.pdf')
  expect(prompt).toContain('Review the original')
  expect(prompt).not.toMatch(/last response|latest response|DONE|Unapproved substitution|A late delivery|attack it/i)
})

it('can challenge an actual answer while keeping a later user note distinct', async () => {
  const prompt = await drive([
    { role: 'user', content: 'What was approved?' },
    { role: 'assistant', content: 'Concrete only.' },
    { role: 'user', content: 'One more thing.' },
  ])
  expect(prompt).toContain("The agent's latest response:\nConcrete only.")
  expect(prompt).toContain('user: One more thing.')
  expect(prompt).toContain('Unapproved substitution')
  expect(prompt).toContain('DONE')
})

const raw = '  What did we agree on?\n'
function participant(servedModel: string | null = 'participant') {
  const requests: ChatRequest[] = []
  const chat: ChatClient = {
    defaultModel: 'participant', transport: 'mock',
    async chat(request) {
      requests.push(request)
      return {
        model: 'participant', servedModel, content: raw, finishReason: 'length',
        usage: { promptTokens: 42, completionTokens: 7, totalTokens: 49 },
        costUsd: null, durationMs: 37, raw: { private: 'provider-only' },
      }
    },
  }
  return { chat, requests }
}

function options(history: DecidePersonaTurnWithEvidenceOpts['history']): DecidePersonaTurnWithEvidenceOpts {
  return {
    taskId: 'private-case-1', actor: 'visitor', model: 'participant', history,
    persona: { id: 'visitor', maxTurns: 8, role: 'visitor', goal: 'Check the handoff', completionCriteria: [] },
    state: { tasks: 1, events: history.length, vaultFiles: [], proposals: { pending: 0, approved: 0, rejected: 0 }, codeBlocks: 0, generations: 0 },
  }
}

it('binds the entire visible dialogue to the task, preserves raw text and keeps the default excerpt compatible', async () => {
  const { chat, requests } = participant()
  const conversation = (name: string) => [
    { role: 'user' as const, content: 'This note is for ' + name, internal: 'hidden tool result' },
    { role: 'assistant' as const, content: 'Understood.' },
    ...Array.from({ length: 3 }, (_, i) => [
      { role: 'user' as const, content: 'Review ' + i + ' '.repeat(510) + 'end of note' },
      { role: 'assistant' as const, content: 'Answer ' + i + ' '.repeat(2010) + 'end of answer' },
    ]).flat(),
  ]
  const a = conversation('the lead')
  const b = conversation('the coordinator')
  const first = await decidePersonaTurnWithEvidence(chat, options(a))
  const second = await decidePersonaTurnWithEvidence(chat, options(b))
  const context = a.map(({ role, content }) => ({ role, content }))
  expect(first).toEqual({
    text: raw, taskId: 'private-case-1', contextDigest: userTurnContextDigest({ taskId: 'private-case-1', context }),
    model: 'participant', servedModel: 'participant', finishReason: 'length',
    usage: { promptTokens: 42, completionTokens: 7, totalTokens: 49 }, durationMs: 37, costUsd: null,
  })
  expect(second.contextDigest).not.toBe(first.contextDigest)
  expect(userTurnContextDigest({ taskId: 'another-case', context })).not.toBe(first.contextDigest)
  const prompt = requests[0]!.messages.map(m => m.content).join('\n')
  expect(prompt.split(JSON.stringify(context))).toHaveLength(2)
  expect(prompt).not.toMatch(/hidden tool result|private-case-1|provider-only/)
  expect(JSON.stringify(requests[1]!.messages)).toContain('the coordinator')
  expect(await decidePersonaTurn(chat, { ...options(a), history: a })).toBe(raw.trim())
  expect(requests).toHaveLength(3)
  expect(JSON.stringify(requests[2]!.messages)).not.toMatch(/the lead|end of note|end of answer/)
})

it('keeps opening context free of phantom answers and refuses hidden roles or empty task IDs before dispatch', async () => {
  const { chat, requests } = participant()
  await expect(decidePersonaTurnWithEvidence(chat, { ...options([]), taskId: ' ' })).rejects.toThrow(/task/i)
  const unsafe = [{ role: 'tool', content: 'Never visible' }] as unknown as DecidePersonaTurnWithEvidenceOpts['history']
  await expect(decidePersonaTurnWithEvidence(chat, options(unsafe))).rejects.toThrow(/history/i)
  const opening = await decidePersonaTurnWithEvidence(chat, options([]))
  expect(requests).toHaveLength(1)
  expect(JSON.stringify(requests[0]!.messages)).not.toMatch(/last response|DONE|Never visible/)
  expect(opening.contextDigest).toBe(userTurnContextDigest({ taskId: 'private-case-1', context: [] }))
})

it('requires a reported participant model for evidence while keeping the original string API permissive', async () => {
  const { chat, requests } = participant(null)
  await expect(decidePersonaTurnWithEvidence(chat, options([]))).rejects.toThrow(/model/i)
  await expect(decidePersonaTurnWithEvidence(participant('another-provider').chat, options([]))).rejects.toThrow(/model/i)
  expect(await decidePersonaTurn(chat, { ...options([]), history: [] })).toBe(raw.trim())
  expect(requests).toHaveLength(2)
})
