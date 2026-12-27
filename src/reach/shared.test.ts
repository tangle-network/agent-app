// What every adopting app would otherwise write again: one open request for one thing, what is current, and sealing.
import { describe, expect, it } from 'vitest'
import { app, ask, dana, DAY, NOON, PDF } from './test-app'

const one = { ...ask, separate: false }
const lee = { ...dana, id: 'p_lee', name: 'Lee Park', addresses: { email: 'lee@example.com' } }

describe('one open request for one person and record', () => {
  it('two tabs that draft at once get the same one, and it goes out once', async () => {
    const t = app(), made = await Promise.all([t.reach.draft(one, 'u_ana'), t.reach.draft({ ...one, title: 'The return again' }, 'u_ben')])
    const [a, b] = made.map((draft) => { if (!draft.succeeded) throw new Error(draft.error); return draft.value })
    expect(b!.request.id).toBe(a!.request.id)
    expect([a!.existing, b!.existing].filter(Boolean)).toHaveLength(1)
    await Promise.all([a!, b!].map(({ request }) => t.reach.approve(request, { contentHash: request.contentHash, by: 'u_ana' })))
    expect(t.mail).toHaveLength(1)
    // It is still open, so a third press finds it where it is now.
    expect(await t.reach.draft(one, 'u_ana')).toMatchObject({ value: { existing: true, request: { id: a!.request.id, state: 'sent' } } })
  })

  it('another person, another record, a deliberate second one and the next one after the end are new', async () => {
    const t = app(), first = await t.send(one)
    for (const other of [{ person: lee }, { record: { client: 'c_12', year: '2025' } }, { separate: true }, { workspaceId: 'ws_b' }]) {
      const made = await t.reach.draft({ ...one, ...other }, 'u_ana')
      expect(made.succeeded && [made.value.existing, made.value.request.id === first.id], JSON.stringify(other)).toEqual([undefined, false])
    }
    // The order of the ids in a record means nothing.
    expect(await t.reach.draft({ ...one, record: { year: '2026', client: 'c_12' } }, 'u_ana')).toMatchObject({ value: { request: { id: first.id } } })
    t.time.now += 15 * DAY
    expect(await t.reach.draft(one, 'u_ana')).toMatchObject({ succeeded: true, value: { request: { state: 'draft' } } })
    expect((await t.state(first)).state).toBe('expired')
  })

  it('a change keeps the place of the request it replaces', async () => {
    const t = app(), old = await t.send(one), next = await t.replace(old, { words: 'Again: {link}' })
    expect(await t.reach.draft(one, 'u_ana')).toMatchObject({ value: { existing: true, request: { id: next.id } } })
    // Moving a draft onto a person who already has one is refused.
    const second = await t.ask({ ...one, person: lee })
    expect(await t.reach.revise(second, { person: dana }, 'u_ana')).toMatchObject({ succeeded: false, code: 'changed' })
    await t.reach.close(next, 'u_ana')
    expect((await t.ask(one)).id === next.id).toBe(false)
  })
})

describe('what is current for a record', () => {
  const at = { workspaceId: 'ws_a', record: ask.record }

  it('is the newest request that still counts, with what came back', async () => {
    const t = app()
    expect(await t.reach.current(at)).toBeNull()
    await t.send(one)
    await t.submit(t.url(), { 'ask-return': ['a.pdf', PDF] })
    t.time.now += DAY
    const cancelled = await t.ask(one)
    expect(await t.reach.current(at)).toMatchObject({ request: { id: cancelled.id, state: 'draft' }, received: [] })
    await t.reach.close(cancelled, 'u_ana')
    expect(await t.reach.current(at)).toMatchObject({ request: { state: 'done' }, received: [{ file: { name: 'a.pdf' } }] })
    expect(await t.reach.current({ ...at, personId: 'p_lee' })).toBeNull()
    expect(await t.reach.current({ ...at, workspaceId: 'ws_b' })).toBeNull()
  })

  it('stays with the request that is out while a change to it waits for approval', async () => {
    const t = app(), old = await t.send(one)
    t.time.now = NOON + DAY
    const next = await t.reach.revise(old, { words: 'Again: {link}' }, 'u_ana')
    if (!next.succeeded) throw new Error(next.error)
    expect(await t.reach.current(at)).toMatchObject({ request: { id: old.id }, change: { id: next.value.request.id } })
    await t.reach.approve(next.value.request, { contentHash: next.value.request.contentHash, by: 'u_ana' })
    expect(await t.reach.current(at)).toMatchObject({ request: { id: next.value.request.id }, change: null })
  })

  it('says why a draft cannot go', async () => {
    const t = app()
    await t.ask({ ...one, channel: 'sms' })
    expect(await t.reach.current(at)).toMatchObject({ blocked: { reason: expect.stringContaining('has not agreed'), instead: ['email', 'link'] } })
  })
})
