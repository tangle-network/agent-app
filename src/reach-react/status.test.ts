import { describe, expect, it } from 'vitest'

import { ask, app, DAY, question } from '../reach/test-app'
import type { ReachReceived, ReachRequest } from '../reach'
import { reachStatus, targetsFor } from './status'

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
    await t.reach.dismiss((await t.reach.held('ws_a'))[0]!, 'u_ana')
    await t.reach.revise(draft, { words: 'Again. {link}' }, 'u_ana')
    await look()
    t.time.now += 20 * DAY
    await t.reach.tick()
    await t.reach.close((await current(t)).change ?? (await current(t)).request, 'u_ana')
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
    expect(reachStatus({ request: await t.state(request), change: null, received: [] })).toMatchObject({ label: 'May not have arrived', waits: true })
  })
})

describe('what something held can answer', () => {
  it('offers every ask and option it fits, the likeliest first', () => {
    const asks: ReachRequest['asks'] = [{ id: 'w2', kind: 'file', label: 'W-2' }, { id: 'when', kind: 'text', label: 'When?' }, { id: 'status', kind: 'choice', label: 'Married?', options: ['Yes', 'No'] }]
    const words = { id: 'i', askId: null, text: 'no' } as ReachReceived
    expect(targetsFor(asks, words).map((target) => target.label)).toEqual(['Married? No', 'When?', 'Married? Yes'])
    expect(targetsFor(asks, { ...words, askId: 'when', text: 'maybe' })[0]!.askId).toBe('when')
    expect(targetsFor(asks, { ...words, text: undefined, file: { name: 'a.pdf' } as ReachReceived['file'] })).toEqual([{ askId: 'w2', label: 'W-2' }])
  })
})
