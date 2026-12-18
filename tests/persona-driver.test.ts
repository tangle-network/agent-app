import { expect, it } from 'vitest'
import { decidePersonaTurn, type DecidePersonaTurnOpts } from '../src/eval/persona-driver'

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
