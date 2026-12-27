import { describe, expect, it } from 'vitest'

import { ask, app, DAY, question } from '../reach/test-app'
import type { ReachReceived, ReachRequest } from '../reach'
import { answersFor, reachStatus } from './status'

const current = async (t: ReturnType<typeof app>) => (await t.reach.current({ workspaceId: 'ws_a', record: ask.record }))!

describe('where a request stands', () => {
  it('says who has to act, from the first draft to the answer', async () => {
    const t = app(), seen: [string, boolean][] = [], look = async () => { const { label, waits } = reachStatus(await current(t)); seen.push([label, waits]) }
    const draft = await t.ask()
    await look()
    await t.reach.approve(draft, { contentHash: draft.contentHash, by: 'u_ana' })
    await look()
    await t.reach.receive({ externalId: 'x', workspaceId: 'ws_a', channel: 'email', from: 'dana@example.com', at: t.time.now, text: 'Is a photo fine?', requestId: draft.id, verified: true })
    await look()
    await t.reach.dismiss((await t.held())[0]!, 'u_ana')
    await t.reach.revise(draft, { words: 'Again. {link}' }, 'u_ana')
    await look()
    t.time.now += 20 * DAY
    await t.reach.tick()
    await t.reach.drop(draft, 'u_ana')
    await look()
    expect(seen).toEqual([['Waiting for your approval', true], ['Sent', false], ['Look at what came back', true], ['Change to approve', true], ['No answer', false]])
  })

  it('says so when a draft cannot go, when a message is lost and when nobody could file', async () => {
    const t = app({ onAnswer: async () => { throw new Error('drive') } })
    await t.ask({ channel: 'sms' })
    expect(reachStatus(await current(t))).toMatchObject({ label: 'Cannot go yet', waits: true })
    await t.agree()
    t.outcome.next = () => ({ state: 'uncertain' })
    const request = await t.send(question)
    expect(reachStatus({ request: await t.state(request), received: [] })).toMatchObject({ label: 'May not have arrived', waits: true })
  })
})

describe('what something held can answer', () => {
  const asks: ReachRequest['asks'] = [{ id: 'w2', kind: 'file', label: 'W-2' }, { id: 'when', kind: 'text', label: 'When?' }, { id: 'status', kind: 'choice', label: 'Married?', options: ['Yes', 'No'] }]
  const request = { asks, answered: [] as string[], declined: [] as string[] } as ReachRequest, words = { id: 'i', askId: null, text: 'no' } as ReachReceived
  const labels = (over: Partial<ReachRequest>, item: ReachReceived) => answersFor({ ...request, ...over }, item).map((one) => one.label)

  it('is the one open question that fits, so one press files it', () => {
    expect(answersFor({ ...request, answered: ['status'] }, words)).toEqual([{ askId: 'when', label: 'When?' }])
    expect(answersFor({ ...request, answered: ['when'] }, words)).toEqual([{ askId: 'status', text: 'No', label: 'No' }])
    expect(answersFor(request, { ...words, text: undefined, file: { name: 'a.pdf', type: 'application/pdf' } as ReachReceived['file'] })).toEqual([{ askId: 'w2', label: 'W-2' }])
  })

  it('is each option when the words name none, and what the app’s reader says comes first', () => {
    expect(labels({ answered: ['when'] }, { ...words, text: 'that is the case' })).toEqual(['Yes', 'No'])
    expect(labels({}, words)).toEqual(['When?', 'Married? No'])
    expect(labels({}, { ...words, suggests: { askId: 'status', text: 'No' } })).toEqual(['Married? No', 'When?'])
  })

  it('is what a second answer was about, though that has one', () => {
    expect(labels({ answered: ['when', 'status'] }, { ...words, askId: 'when' })).toEqual(['When?'])
    expect(labels({ answered: ['when', 'status'] }, words)).toEqual(['When?', 'Married? No'])
  })
})
