import type { Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import {
  resolveJourneysConfig,
  runJourneySessions,
  type JourneyCheckpoint,
  type JourneyReceipt,
  type JourneySessions,
} from '../../src/journeys'

const legs = [
  { id: 'draft', identity: 'author', caption: 'Submit a request' },
  { id: 'review', identity: 'reviewer', caption: 'Report a discrepancy', device: 'phone' },
  { id: 'correct', identity: 'author', caption: 'Submit the correction' },
] as const

function example() {
  const users: Record<string, string> = { author: 'user-1', reviewer: 'user-2' }
  const log: string[] = []
  const stored = new Map<string, string>()
  let checkpoint: JourneyCheckpoint | undefined
  let open = false
  const options: JourneySessions<typeof legs[number]> = {
    runId: 'run-one',
    legs,
    journey: {
      config: resolveJourneysConfig({
        app: 'review', baseUrl: 'https://review.example.test',
        identities: {
          author: { emailEnv: 'AUTHOR_EMAIL', passwordEnv: 'AUTHOR_PASS', signIn: 'password' },
          reviewer: { emailEnv: 'REVIEWER_EMAIL', passwordEnv: 'REVIEWER_PASS', signIn: 'password' },
        },
      }, {}),
      async open(id, identity, opts) {
        expect(open).toBe(false)
        expect(opts?.fresh).toBe(true)
        expect(opts?.device).toBe(id === 'review' ? 'phone' : undefined)
        open = true
        const request = {
          get: async () => ({ ok: () => true, json: async () => ({ user: { id: users[identity] } }) }),
        }
        return { context: () => ({ request }) } as unknown as Page
      },
      async step(_, work) { return work() },
      async close() { open = false },
    },
    async save(value) { checkpoint = JSON.parse(JSON.stringify(value)) },
    async act({ leg, previousReceipt }) {
      log.push('act-' + leg.id)
      expect(previousReceipt?.observations).toEqual(leg.id === 'correct' ? 'private-draft' : undefined)
      const committedKey = 'revision-' + leg.id
      stored.set(leg.id, committedKey)
      return { caseId: 'record', committedKey, observations: 'a claim is not proof' }
    },
    async read({ leg, receipt, phase }) {
      log.push(phase + '-' + leg.id)
      expect(receipt).toEqual(phase === 'recover' ? undefined : { caseId: 'record' })
      return { caseId: 'record', committedKey: stored.get(leg.id)!, observations: 'private-' + leg.id }
    },
  }
  return { options, users, log, stored, get checkpoint() { return checkpoint! }, get open() { return open } }
}

describe('recorded sessions through the public journey kit', () => {
  it('re-reads the saved prefix before acting, separates identities and returns observed state only', async () => {
    const h = example()
    await runJourneySessions({ ...h.options, stopAfter: 'review' })
    expect(JSON.stringify(h.checkpoint)).not.toMatch(/user-[12]|private-|claim/)
    const result = await runJourneySessions({ ...h.options, checkpoint: h.checkpoint })
    expect(result.map(r => r.observations)).toEqual(['private-draft', 'private-review', 'private-correct'])
    expect(h.log).toEqual(['act-draft', 'verify-draft', 'act-review', 'verify-review', 'resume-draft', 'resume-review', 'act-correct', 'verify-correct'])
    expect(h.open).toBe(false)
  })

  it('recovers an interrupted action by reading the app without submitting it again', async () => {
    const h = example()
    await expect(runJourneySessions({
      ...h.options, async act(visit): Promise<JourneyReceipt> {
        await h.options.act(visit)
        throw new Error('closed before receiving confirmation')
      },
    })).rejects.toThrow(/closed before/)
    expect(h.open).toBe(false)
    expect(h.checkpoint.completed).toHaveLength(0)
    expect(h.checkpoint.pending?.leg).toBe('draft')
    await runJourneySessions({ ...h.options, checkpoint: h.checkpoint })
    expect(h.log.slice(0, 3)).toEqual(['act-draft', 'recover-draft', 'act-review'])
  })

  it('fails closed on a claimed, unverified effect and on its attempted recovery', async () => {
    const h = example()
    await expect(runJourneySessions({
      ...h.options, act: async () => ({ caseId: 'record', committedKey: 'claimed' }),
    })).rejects.toThrow(/verify the committed effect/)
    await expect(runJourneySessions({ ...h.options, checkpoint: h.checkpoint })).rejects.toThrow(/verify the committed effect/)
    expect(h.log).toEqual(['verify-draft', 'recover-draft'])
    expect(h.open).toBe(false)
  })

  it('rejects skipped legs, wrong runs, stale evidence and new principals before any further write', async () => {
    const h = example()
    await runJourneySessions({ ...h.options, stopAfter: 'review' })
    const checkpoint = h.checkpoint
    const resume = { ...h.options, checkpoint }
    h.log.length = 0
    await expect(runJourneySessions({ ...resume, runId: 'other' })).rejects.toThrow(/ordered plan/)
    await expect(runJourneySessions({ ...resume, checkpoint: { ...checkpoint, completed: checkpoint.completed.slice(1) } })).rejects.toThrow(/ordered plan/)
    await expect(runJourneySessions({ ...resume, stopAfter: 'draft' })).rejects.toThrow(/before validating/)
    expect(h.log).toEqual([])
    h.stored.set('review', 'different')
    await expect(runJourneySessions(resume)).rejects.toThrow(/verify the committed effect/)
    h.users.author = 'replacement'
    await expect(runJourneySessions(resume)).rejects.toThrow(/Unexpected signed-in user/)
    expect(h.log).toEqual(['resume-draft', 'resume-review'])
    expect(h.open).toBe(false)
  })

  it('does not certify a fresh action with an earlier revision from the same account', async () => {
    const h = example()
    const stale = { caseId: 'record', committedKey: 'revision-draft' }
    await expect(runJourneySessions({
      ...h.options,
      act: visit => visit.leg.id === 'correct' ? Promise.resolve(stale) : h.options.act(visit),
      read: visit => visit.leg.id === 'correct' ? Promise.resolve(stale) : h.options.read(visit),
    })).rejects.toThrow(/Reused a prior receipt/)
    expect(h.checkpoint.completed).toHaveLength(2)
    expect(h.open).toBe(false)
  })

  it('refuses two roles on the same account and a mid-session account switch', async () => {
    const h = example()
    h.users.reviewer = 'user-1'
    await expect(runJourneySessions(h.options)).rejects.toThrow(/Unexpected signed-in user/)
    expect(h.log).toEqual(['act-draft', 'verify-draft'])
    const next = example()
    await expect(runJourneySessions({
      ...next.options,
      act: async visit => {
        next.users.author = 'user-3'
        return next.options.act(visit)
      },
    })).rejects.toThrow(/Session changed/)
    expect(next.checkpoint.completed).toHaveLength(0)
  })
})
