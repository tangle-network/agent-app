// What waits for a person: who may read it, what it holds up, and what a stop or a yes covers.
import { describe, expect, it } from 'vitest'
import { app, ask, dana, DAY, HOUR, NOON, PDF, question, text } from './test-app'
import type { InboundReach, NewReach, ReachReceived } from './index'
import { readWords, withoutLinks, linkIds } from './words'

const PHONE = '+12025550142', DOC = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 1, 2, 3]), VOICE = { name: 'voice.ogg', bytes: new TextEncoder().encode('OggS\0\x02 voice') }
const job = (id: string, more: Partial<NewReach> = {}): Partial<NewReach> => ({ record: { job: id }, separate: false, asks: [{ id: 'a', kind: 'text', label: 'What happened?' }], title: `Job ${id}`, ...more })
const mail = (id: string, words: string, more: Partial<InboundReach> = {}): InboundReach => text('dana@example.com', words, { channel: 'email', requestId: id, verified: true, ...more })
const said = (items: ReachReceived[]) => items.map((item) => [item.state, item.file?.name ?? item.text])

describe('words of another request', () => {
  it('approving here lets the message go and leaves the answer where it belongs', async () => {
    const t = app(), by = { workspaceId: 'ws_a', by: 'u_ana' }, one = await t.send(job('1'))
    t.time.now += HOUR
    await t.reach.receive(mail(one.id, 'Under the kitchen sink, behind the bin', { at: t.time.now }))
    const two = await t.ask(job('2')), current = (await t.reach.current({ ...by, record: { job: '2' } }))!, [item] = current.unread!
    expect(await t.reach.act(by, { do: 'approve', id: two.id, contentHash: two.contentHash, read: [item!.id] })).toMatchObject({ succeeded: true })
    expect((await t.state(two)).state).toBe('sent')
    expect((await t.reach.get(one))!.received).toMatchObject([{ state: 'held', requestId: one.id }])
    // Job 1 still waits for it, and job 2 does not.
    t.time.now += 3 * DAY
    await t.reach.tick()
    expect(t.mail.map(([message]) => /Job \d/.exec(message.subject)![0])).toEqual(['Job 1', 'Job 2', 'Job 2'])
    expect(await t.reach.act(by, { do: 'file', id: one.id, item: item!.id })).toMatchObject({ succeeded: true })
    expect(t.answers).toMatchObject([{ request: { id: one.id }, received: [{ text: 'Under the kitchen sink, behind the bin' }] }])
  })

  it('words that could belong to several stay held after one of them is approved, and the others wait', async () => {
    const t = app(), by = { workspaceId: 'ws_a', by: 'u_ana' }
    await t.agree()
    const one = await t.send(job('1', { channel: 'sms' })), two = await t.send(job('2', { channel: 'sms' }))
    t.time.now += HOUR
    await t.reach.receive(text(PHONE, 'Under the sink', { at: t.time.now }))
    const next = await t.reach.revise(two, { words: 'One more thing: {link}' }, 'u_ana')
    if (!next.succeeded) throw new Error(next.error)
    const [item] = await t.held()
    expect(item).toMatchObject({ requestId: null, could: expect.arrayContaining([one.id, two.id]) })
    expect(await t.reach.act(by, { do: 'approve', id: two.id, contentHash: next.value.request.change!.contentHash, read: [item!.id] })).toMatchObject({ succeeded: true })
    expect(t.texts).toHaveLength(3)
    expect(await t.held()).toHaveLength(1)
    t.time.now += 3 * DAY
    await t.reach.tick()
    expect(t.texts.slice(3).map((message) => message.request.id)).toEqual([two.id])
    expect(await t.reach.act(by, { do: 'file', id: one.id, item: item!.id })).toMatchObject({ succeeded: true })
    expect((await t.state(one)).state).toBe('done')
  })
})

describe('who may read what is held', () => {
  /** Two requests to one phone. Ben may not open the first. */
  async function two() {
    const t = app({ canFile: async (userId, request) => userId === 'u_ana' || request.record.job !== 'hr' }), ben = { workspaceId: 'ws_a', by: 'u_ben' }
    await t.agree()
    const hr = await t.send(job('hr', { channel: 'sms' })), leak = await t.send(job('leak', { channel: 'sms' }))
    t.time.now += HOUR
    await t.reach.receive(text(PHONE, 'I was in hospital on Friday', { at: t.time.now }))
    const next = await t.reach.revise(leak, { words: 'Again: {link}' }, 'u_ben')
    if (!next.succeeded) throw new Error(next.error)
    return { t, ben, hr, leak, contentHash: next.value.request.change!.contentHash, item: (await t.held())[0]! }
  }
  it('words that could answer several are only for someone who may open all of them', async () => {
    const { t, ben, leak, contentHash, item } = await two(), look = (by?: string) => t.reach.current({ workspaceId: 'ws_a', record: { job: 'leak' }, by })
    expect([(await look())!.unread, (await look('u_ben'))!.unread, await t.reach.held(ben)]).toEqual([[], [], []])
    expect((await look('u_ana'))!.unread).toHaveLength(1)
    for (const action of [{ do: 'dismiss', item: item.id }, { do: 'dismiss', item: item.id, stop: true }, { do: 'file', id: leak.id, item: item.id }, { do: 'approve', id: leak.id, contentHash, read: [item.id] }]) expect((await t.reach.act(ben, action)).succeeded).toBe(false)
    expect(await t.reach.act(ben, { do: 'approve', id: leak.id, contentHash })).toMatchObject({ error: expect.stringContaining('not yours') })
    expect(await t.held()).toHaveLength(1)
    expect(t.texts).toHaveLength(2)
  })
  it('the notice goes to someone who can open all of them', async () => {
    const { t } = await two()
    expect(t.notices.at(-1)).toMatchObject({ why: 'held', to: 'u_ana', request: null })
  })
  it('erasing one of them takes the words with it, and counts them as a stop', async () => {
    const { t, hr, ben } = await two()
    await t.reach.erase(hr)
    expect([await t.held(), await t.reach.held(ben)]).toEqual([[], []])
    expect((await t.reach.draft({ ...ask, ...job('new', { channel: 'sms' }) }, 'u_ben'))).toMatchObject({ value: { blocked: { reason: expect.stringContaining('no more messages') } } })
  })
  it('when nobody can open all of them, the notice says which they are, and the server can settle it', async () => {
    const jobs: Record<string, string> = { u_ana: '1', u_ben: '2' }, t = app({ canFile: async (userId, request) => jobs[userId] === request.record.job })
    await t.agree()
    const one = await t.send(job('1', { channel: 'sms' })), two = await t.ask(job('2', { channel: 'sms' }))
    await t.reach.approve(two, { contentHash: two.contentHash, by: 'u_ben' })
    t.time.now += HOUR
    const { received: [item] } = await t.reach.receive(text(PHONE, 'Thanks, it was my divorce', { at: t.time.now })), notice = t.notices.at(-1)!
    expect(notice).toMatchObject({ why: 'held', to: null, waits: { items: [item!.id], requests: expect.arrayContaining([one.id, two.id]) } })
    expect(JSON.stringify(notice)).not.toContain('divorce')
    for (const by of ['u_ana', 'u_ben']) expect(await t.reach.held({ workspaceId: 'ws_a', by })).toEqual([])
    // Asked of the server itself, without a member's rights.
    expect(await t.reach.dismiss({ workspaceId: 'ws_a', id: notice.waits!.items[0]! }, 'owner')).toMatchObject({ succeeded: true })
    const next = await t.reach.revise(one, { words: 'Again: {link}' }, 'u_ana')
    if (!next.succeeded) throw new Error(next.error)
    expect(await t.reach.approve(one, { contentHash: next.value.request.change!.contentHash, by: 'u_ana' })).toMatchObject({ succeeded: true })
    expect(t.texts).toHaveLength(3)
  })
  it('words after the end, with a quote nobody knows, belong to what that address was asked before', async () => {
    for (const channel of ['sms', 'whatsapp'] as const) {
      const t = app({ canFile: async (userId) => userId === 'u_ana' })
      await t.agree()
      const one = await t.send(job('1', { channel: 'sms' }))
      await t.reach.close(one, 'u_ana')
      t.time.now += HOUR
      const { received: [item] } = await t.reach.receive(text(PHONE, 'My divorce is not final', { channel, quotedId: 'her-own', at: t.time.now }))
      expect(item, channel).toMatchObject({ requestId: null, could: [one.id] })
      expect(await t.reach.item({ workspaceId: 'ws_a', by: 'u_ben' }, item!.id), channel).toBeNull()
      expect(await t.held(), channel).toHaveLength(1)
    }
  })
  it('a notice goes to who files it, or to the last one who worked on it and still can', async () => {
    const t = app(), one = await t.ask(job('1'))
    await t.reach.approve(one, { contentHash: one.contentHash, by: 'u_ben' })
    t.time.now += HOUR
    await t.reach.receive(mail(one.id, 'It is complicated', { at: t.time.now }))
    t.members.delete('u_ben')
    await t.reach.receive(mail(one.id, 'And one more thing', { at: t.time.now }))
    t.members.clear()
    await t.reach.receive(mail(one.id, 'Hello?', { at: t.time.now }))
    expect(t.notices.map((notice) => notice.to)).toEqual(['u_ben', 'u_ana', null])
    expect(t.notices[1]!.text).toContain('Dana Ruiz')
    expect(t.notices[2]!.text).not.toMatch(/Dana|Job 1/)
    expect(t.notices[2]!.received).toBeUndefined()
  })
})

it('words typed on the page are checked for a stop as any others are', async () => {
  for (const words of ['Please stop texting me, I already told Marco on Monday', 'Under the sink. And please no more messages, just call', 'Ya les dije. Por favor no me manden más mensajes']) {
    const t = app()
    await t.agree()
    await t.send(job('1', { channel: 'sms' }))
    await t.submit(t.texts[0]!.url, { 'ask-a': words })
    expect(await t.held()).toMatchObject([{ mayStop: true, askId: 'a' }])
    const next = await t.ask(job('2', { channel: 'sms' }))
    expect(await t.reach.approve(next, { contentHash: next.contentHash, by: 'u_ana', read: (await t.held()).map((item) => item.id) })).toMatchObject({ code: 'blocked' })
  }
})

describe('a yes and a stop', () => {
  const yes = { workspaceId: 'ws_a', personId: 'p_dana', wording: 'You may text me.', source: 'form 7', confirmed: true, address: PHONE }
  const can = async (t: ReturnType<typeof app>, channel: 'sms' | 'whatsapp', id: string) => { const drafted = await t.reach.draft({ ...ask, ...job(id, { channel }) }, 'u_ana'); return drafted.succeeded && !drafted.value.blocked }
  it('a yes older than the stop changes nothing, however often it comes', async () => {
    const t = app(), old = { ...yes, channel: 'sms' as const, at: NOON - DAY }
    expect(await t.reach.allow(old)).toMatchObject({ succeeded: true })
    expect(await can(t, 'sms', '1')).toBe(true)
    await t.reach.stop({ workspaceId: 'ws_a', channel: 'sms', address: PHONE, source: 'desk' })
    t.time.now += HOUR
    expect(await t.reach.allow(old)).toMatchObject({ code: 'closed' })
    expect(await can(t, 'sms', '2')).toBe(false)
    expect(await t.reach.allow({ ...old, at: t.time.now })).toMatchObject({ succeeded: true })
    expect(await can(t, 'sms', '3')).toBe(true)
  })
  it('a yes with a clock that runs ahead cannot undo the stop that followed it', async () => {
    const t = app(), ahead = { ...yes, channel: 'sms' as const, at: NOON + 50_000 }
    expect(await t.reach.allow(ahead)).toMatchObject({ succeeded: true })
    t.time.now += 20_000
    await t.reach.stop({ workspaceId: 'ws_a', channel: 'sms', address: PHONE, source: 'desk' })
    for (const later of [0, 1_000, HOUR]) { t.time.now += later; expect(await t.reach.allow(ahead), String(later)).toMatchObject({ code: 'closed' }) }
    expect(await can(t, 'sms', '1')).toBe(false)
  })
  it('a second stop counts from when it came', async () => {
    const t = app(), stop = () => t.reach.stop({ workspaceId: 'ws_a', channel: 'sms', address: PHONE, source: 'desk' })
    await stop()
    t.time.now += 2 * HOUR
    await stop()
    expect(await t.reach.allow({ ...yes, channel: 'sms', at: NOON + HOUR })).toMatchObject({ code: 'closed' })
    expect(t.notices).toHaveLength(1)
  })
  it('a yes has a time, and not one ahead of now', async () => {
    const t = app()
    for (const at of [undefined, Number.NaN, NOON + DAY]) expect(await t.reach.allow({ ...yes, channel: 'sms', at: at! })).toMatchObject({ code: 'invalid' })
  })
  it('an old yes of whoever had the number before does not take it back', async () => {
    const t = app()
    await t.reach.allow({ ...yes, channel: 'sms', personId: 'p_lee', at: NOON - DAY })
    await t.reach.allow({ ...yes, channel: 'sms', at: NOON - HOUR })
    expect(await t.reach.allow({ ...yes, channel: 'sms', personId: 'p_lee', at: NOON - DAY })).toMatchObject({ code: 'closed' })
    expect(await can(t, 'sms', '1')).toBe(true)
  })
  it('a stop on a number covers every channel that uses it, and none of them is offered instead', async () => {
    const told: string[] = [], line = { send: async () => ({ state: 'sent' as const }) }
    const t = app(); t.options.senders!.sms!.stop = async (address) => void told.push(`sms ${address}`); t.options.senders!.whatsapp = { ...line, stop: async (address) => void told.push(`whatsapp ${address}`) }
    for (const channel of ['sms', 'whatsapp'] as const) await t.reach.allow({ ...yes, channel, at: NOON - HOUR })
    const one = await t.send(job('1', { channel: 'sms' })), other = await t.send(job('2', { channel: 'whatsapp' }))
    t.time.now += HOUR
    expect((await t.reach.receive(text(PHONE, 'STOP', { quotedId: 't_1' }))).outcome).toBe('stopped')
    expect([(await t.state(one)).state, (await t.state(other)).state]).toEqual(['stopped', 'stopped'])
    expect(await t.reach.draft({ ...ask, ...job('3', { channel: 'sms' }) }, 'u_ana')).toMatchObject({ value: { blocked: { instead: ['email', 'link'] } } })
    expect(await can(t, 'whatsapp', '4')).toBe(false)
    // Email is another address, so it goes on.
    expect(t.notices.filter((notice) => notice.why === 'stopped')).toHaveLength(1)
    expect(told).toEqual([`sms ${PHONE}`, `whatsapp ${PHONE}`])
    // A new yes is for the channel they said it for.
    t.time.now += HOUR
    await t.reach.allow({ ...yes, channel: 'whatsapp', at: t.time.now })
    expect([await can(t, 'whatsapp', '5'), await can(t, 'sms', '6')]).toEqual([true, false])
  })
  /** Does `meanwhile` after the next thing to be saved was decided, and before it is saved. */
  const beforeSaving = (t: ReturnType<typeof app>, meanwhile: () => Promise<unknown>) => {
    const batch = t.d1.batch
    t.d1.batch = async (statements) => { t.d1.batch = batch; await meanwhile(); return batch(statements) }
  }
  const kinds = (t: ReturnType<typeof app>) => (t.sqlite.prepare(`SELECT record ->> 'kind' AS kind FROM reach_consent WHERE channel = 'sms' ORDER BY seq`).all() as { kind: string }[]).map((row) => row.kind)
  const desk = (t: ReturnType<typeof app>) => t.reach.stop({ workspaceId: 'ws_a', channel: 'sms', address: PHONE, source: 'desk' })
  it('a stop that comes while an older yes is being saved wins, and only a new yes counts after it', async () => {
    for (const confirmed of [true, false]) {
      const t = app({ consent: { sms: confirmed ? 'confirmed' : 'agreed' } }), old = { ...yes, confirmed, channel: 'sms' as const, at: NOON }
      beforeSaving(t, () => desk(t))
      expect(await t.reach.allow(old)).toMatchObject({ code: 'closed' })
      expect(kinds(t)).toEqual(['stopped'])
      expect(await can(t, 'sms', '1')).toBe(false)
      t.time.now += HOUR
      expect(await t.reach.allow(old)).toMatchObject({ code: 'closed' })
      expect(await t.reach.allow({ ...old, at: t.time.now })).toMatchObject({ succeeded: true })
      expect(await can(t, 'sms', '2')).toBe(true)
    }
  })
  it('the same yes twice at once is kept once, and a stop beside them still wins', async () => {
    const t = app(), old = { ...yes, channel: 'sms' as const, at: NOON }
    expect(await Promise.all([t.reach.allow(old), t.reach.allow(old)])).toMatchObject([{ succeeded: true }, { succeeded: true }])
    expect(kinds(t)).toEqual(['agreed', 'confirmed'])
    const other = app()
    let second: unknown
    beforeSaving(other, async () => { await desk(other); second = await other.reach.allow({ ...old, personId: 'p_lee' }) })
    expect([await other.reach.allow(old), second]).toMatchObject([{ code: 'closed' }, { code: 'closed' }])
    expect(kinds(other)).toEqual(['stopped'])
  })
  it('an old confirmed yes sent again does not confirm the new one given after a stop', async () => {
    const t = app(), old = { ...yes, channel: 'sms' as const, at: NOON }
    await t.reach.allow(old)
    t.time.now += HOUR
    await desk(t)
    t.time.now += HOUR
    const fresh = { ...old, confirmed: false, at: t.time.now }
    expect(await t.reach.allow(fresh)).toMatchObject({ succeeded: true })
    expect(await t.reach.allow(old)).toMatchObject({ code: 'closed' })
    expect(await can(t, 'sms', '1')).toBe(false)
    // Also when an earlier version had saved it.
    t.sqlite.prepare(`INSERT INTO reach_consent (workspace_id, channel, address, record) SELECT workspace_id, channel, address, record FROM reach_consent WHERE seq = 2`).run()
    expect(kinds(t).at(-1)).toBe('confirmed')
    expect(await can(t, 'sms', '2')).toBe(false)
    expect(await t.reach.allow({ ...fresh, confirmed: true })).toMatchObject({ succeeded: true })
    expect(await can(t, 'sms', '3')).toBe(true)
  })
  it('an older yes that an earlier version saved after the stop does not count, and a new one still can', async () => {
    const t = app(), old = { ...yes, channel: 'sms' as const, at: NOON }
    await t.reach.allow(old)
    t.time.now += HOUR
    await desk(t)
    t.sqlite.prepare(`INSERT INTO reach_consent (workspace_id, channel, address, record) SELECT workspace_id, channel, address, record FROM reach_consent WHERE channel = 'sms' AND seq <= 2 ORDER BY seq`).run()
    expect(kinds(t)).toEqual(['agreed', 'confirmed', 'stopped', 'agreed', 'confirmed'])
    expect(await can(t, 'sms', '1')).toBe(false)
    expect(await t.reach.allow({ ...old, at: NOON + HOUR / 2 })).toMatchObject({ code: 'closed' })
    t.time.now += HOUR
    expect(await t.reach.allow({ ...old, at: t.time.now })).toMatchObject({ succeeded: true })
    expect(await can(t, 'sms', '2')).toBe(true)
  })
  it('the same YES twice at once is one YES, and holds nobody up', async () => {
    const t = app()
    await t.reach.allow({ ...yes, confirmed: false, channel: 'sms', at: NOON })
    const same = text(PHONE, 'YES', { at: NOON })
    beforeSaving(t, () => t.reach.receive(same))
    await t.reach.receive(same)
    expect(kinds(t)).toEqual(['agreed', 'confirmed'])
    expect(await t.held()).toEqual([])
    expect(await can(t, 'sms', '1')).toBe(true)
  })
  it('a YES that is sent again after a fault, when it had already confirmed, is still that YES', async () => {
    const t = app(), batch = t.d1.batch, same = text(PHONE, 'YES', { at: NOON })
    await t.reach.allow({ ...yes, confirmed: false, channel: 'sms', at: NOON })
    let saves = 0
    t.d1.batch = async (statements) => { if (++saves === 2) throw new Error('database is down'); return batch(statements) }
    await expect(t.reach.receive(same)).rejects.toThrow('database is down')
    expect(kinds(t)).toEqual(['agreed', 'confirmed'])
    expect((await t.reach.receive(same)).outcome).toBe('confirmed')
    expect(await t.held()).toEqual([])
    expect(kinds(t)).toEqual(['agreed', 'confirmed'])
  })
  it('a form whose clock runs ahead cannot make a yes that an earlier YES confirms', async () => {
    const t = app(), first = { ...yes, confirmed: false, channel: 'sms' as const, at: NOON }
    await t.reach.allow(first)
    t.time.now += 30_000
    await desk(t)
    t.time.now += 1_000
    const ahead = { ...first, at: t.time.now + 60_000 }
    expect(await t.reach.allow(ahead)).toMatchObject({ code: 'closed' })
    await t.reach.receive(text(PHONE, 'YES', { at: NOON }))
    expect(await can(t, 'sms', '1')).toBe(false)
    // Sent again a minute later, it is taken.
    t.time.now += 60_000
    expect(await t.reach.allow(ahead)).toMatchObject({ succeeded: true })
  })
  it('a yes that cannot be settled is refused aloud and nothing of it is kept', async () => {
    const t = app(), batch = t.d1.batch
    await t.reach.allow({ ...yes, confirmed: false, channel: 'sms', at: NOON })
    t.d1.batch = async (statements) => {
      t.sqlite.prepare(`INSERT INTO reach_consent (workspace_id, channel, address, record) SELECT workspace_id, channel, address, record FROM reach_consent WHERE seq = 1`).run()
      return batch(statements)
    }
    await expect(t.reach.allow({ ...yes, wording: 'Text me.', channel: 'sms', at: NOON })).rejects.toThrow('Nothing was kept')
    await expect(t.reach.receive(text(PHONE, 'YES', { at: NOON }))).rejects.toThrow('Nothing was kept')
    t.d1.batch = batch
    expect(new Set(kinds(t))).toEqual(new Set(['agreed']))
    expect(await t.held()).toEqual([])
  })
  it('a YES from the phone that comes late confirms nothing newer than itself', async () => {
    const t = app(), first = { ...yes, confirmed: false, channel: 'sms' as const, at: NOON }, again = async () => {
      await desk(t)
      t.time.now += HOUR
      expect(await t.reach.allow({ ...first, at: t.time.now })).toMatchObject({ succeeded: true })
    }
    await t.reach.allow(first)
    const late = text(PHONE, 'YES', { at: NOON })
    beforeSaving(t, again)
    await t.reach.receive(late)
    expect(kinds(t)).toEqual(['agreed', 'stopped', 'agreed'])
    // The same when it was only slow to arrive.
    await t.reach.receive(text(PHONE, 'YES', { at: NOON }))
    expect(await can(t, 'sms', '1')).toBe(false)
    await t.reach.receive(text(PHONE, 'YES', { at: t.time.now }))
    expect(kinds(t).at(-1)).toBe('confirmed')
  })
  it('a YES that a stop overtakes confirms nothing', async () => {
    const t = app()
    await t.reach.allow({ ...yes, confirmed: false, channel: 'sms', at: NOON })
    beforeSaving(t, () => desk(t))
    await t.reach.receive(text(PHONE, 'YES', { at: NOON }))
    expect(kinds(t)).toEqual(['agreed', 'stopped'])
    expect(await can(t, 'sms', '1')).toBe(false)
  })
  it('a stop that ends a yes given a moment before is told to the team and the line', async () => {
    const t = app(), told: string[] = []
    t.options.senders!.sms = { ...t.options.senders!.sms!, stop: async (address) => void told.push(address) }
    await desk(t)
    beforeSaving(t, async () => { t.time.now += HOUR; await t.reach.allow({ ...yes, channel: 'sms', at: t.time.now }) })
    await desk(t)
    expect(kinds(t).at(-1)).toBe('stopped')
    expect(t.notices.filter((notice) => notice.why === 'stopped')).toHaveLength(2)
    expect(told).toEqual([PHONE, PHONE])
  })
  it('a stop is saved and told however often others write at the same moment', async () => {
    const t = app(), batch = t.d1.batch
    await t.reach.allow({ ...yes, channel: 'sms', at: NOON })
    let others = 0
    t.d1.batch = async (statements) => {
      if (others++ < 20) t.sqlite.prepare(`INSERT INTO reach_consent (workspace_id, channel, address, record) SELECT workspace_id, channel, address, record FROM reach_consent WHERE seq = 1`).run()
      return batch(statements)
    }
    expect(await desk(t)).toBe(true)
    expect(others).toBeGreaterThan(20)
    expect(kinds(t).at(-1)).toBe('stopped')
    expect(t.notices.filter((notice) => notice.why === 'stopped')).toHaveLength(1)
  })
  it('unread words from a number hold up every channel that uses it', async () => {
    const t = app()
    for (const channel of ['sms', 'whatsapp'] as const) await t.reach.allow({ ...yes, channel, at: NOON - HOUR })
    await t.send(job('1', { channel: 'sms' }))
    t.time.now += HOUR
    await t.reach.receive(text(PHONE, 'Well, it is complicated', { at: t.time.now }))
    await t.ask(job('2', { channel: 'whatsapp' }))
    expect((await t.reach.current({ workspaceId: 'ws_a', record: { job: '2' }, by: 'u_ana' }))!.unread).toHaveLength(1)
  })
})

describe('the links that are taken out', () => {
  const lists = ['2025550142\n2025550187\n2025550119\n2025550133\n2025550121', '00418223\n00418967\n00419702\n00420411\n00421175\n00421902', '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', 'INV-20260101\nINV-20260102\nINV-20260103\nINV-20260104']
  it('lists of numbers stay as they were written', async () => {
    const t = app(), one = await t.send(job('1'))
    for (const list of lists) {
      await t.reach.receive(mail(one.id, `Still unpaid:\n${list}\nThanks`))
      expect((await t.held())[0]!.text).toBe(`Still unpaid:\n${list}\nThanks`)
      await t.reach.dismiss((await t.held())[0]!, 'u_ana')
    }
  })
  it('a link we know goes, also right after a list, wrapped, in capitals, or inside a link of a mail program', async () => {
    const t = app(), one = await t.send(job('1')), url = t.url(), token = url.split('/').at(-1)!, other = await t.send(job('2')), theirs = t.url().split('/').at(-1)!
    const forms = [`2025550142\n${token}`, `see ${url.slice(0, 50)}=\n${url.slice(50)}`, `${one.id.toUpperCase()}${token.slice(20)}`, `https://safe.example/?u=${btoa(url)}`, `forwarded: ${origin(theirs)}`]
    for (const form of forms) {
      await t.reach.receive(mail(one.id, `Hello there\n${form}`))
      const [item] = await t.held()
      expect(item!.text, form).toContain('[private link]')
      expect(item!.text, form).not.toContain(token.slice(30))
      expect(item!.text, form).not.toContain(theirs.slice(30))
      await t.reach.dismiss(item!, 'u_ana')
    }
    expect(other.id).not.toBe(one.id)
  })
  it('one typed on the page goes too', async () => {
    const t = app()
    await t.send(job('1'))
    await t.submit(t.url(), { 'ask-a': `It is at ${t.url()}` })
    expect(t.answers[0]!.received[0]!.text).toBe('It is at https://app.example/r/[private link]')
  })
  it('nothing is taken out for a request nobody has', () => {
    const token = `${'ab'.repeat(10)}${'x'.repeat(22)}`
    expect(linkIds(token)).toContain('ab'.repeat(10))
    expect([withoutLinks(token, []), withoutLinks(token, ['cd'.repeat(10)]), withoutLinks(token, ['ab'.repeat(10)])]).toEqual([token, token, '[private link]'])
  })
})
const origin = (token: string) => `https://app.example/r/${token}`

describe('files', () => {
  const file: Partial<NewReach> = { asks: [{ id: 'f', kind: 'file', label: 'Your 2025 return' }] }
  it('one that could not be kept is named for a person, beside the one that was', async () => {
    const t = app(), one = await t.send(file), got = await t.reach.receive(mail(one.id, '', { files: [{ name: 'page1.pdf', bytes: PDF }, { name: 'page2.doc', bytes: DOC }] }))
    expect(said(got.received)).toEqual([['filed', 'page1.pdf'], ['held', 'page2.doc: This kind of file cannot be used here.']])
    expect(t.notices).toMatchObject([{ why: 'held' }])
  })
  it('on the page nothing is held, because the person sees it at once', async () => {
    const t = app()
    await t.send(file)
    expect((await t.submit(t.url(), { 'ask-f': ['page2.doc', DOC] })).html).toContain('page2.doc')
    expect(await t.held()).toEqual([])
  })
  it('waits with words beside it that need a person', async () => {
    const t = app(), one = await t.send(file), got = await t.reach.receive(mail(one.id, 'This is the 2024 one, I still can’t find 2025.', { files: [{ name: 'return.pdf', bytes: PDF }] }))
    expect(said(got.received)).toEqual([['held', 'return.pdf'], ['held', 'This is the 2024 one, I still can’t find 2025.']])
    expect(t.answers).toEqual([])
    const next = app(), plain = await next.send(file)
    expect((await next.reach.receive(mail(plain.id, 'Here it is, thanks', { files: [{ name: 'return.pdf', bytes: PDF }] }))).outcome).toBe('filed')
  })
  it('a voice message answers only an ask that wants one', async () => {
    const get = async (asks: NewReach['asks']) => { const t = app(); return (await t.reach.receive(mail((await t.send({ asks })).id, '', { files: [VOICE] }))).received }
    expect(await get([{ id: 'f', kind: 'file', label: 'A photo of the plate' }])).toMatchObject([{ state: 'held', file: { type: 'audio/ogg' } }])
    expect(await get([{ id: 'f', kind: 'file', label: 'Tell us aloud', accept: ['audio/*'] }])).toMatchObject([{ state: 'filed' }])
  })
  it('a held one counts as unread words: it is shown above the next message, and nothing goes before', async () => {
    const t = app(), by = { workspaceId: 'ws_a', by: 'u_ana' }
    await t.agree()
    const one = await t.send(job('1', { channel: 'sms' }))
    t.time.now += HOUR
    await t.reach.receive(text(PHONE, '', { at: t.time.now, files: [VOICE] }))
    const two = await t.ask(job('2', { channel: 'sms' })), [item] = (await t.reach.current({ ...by, record: { job: '2' } }))!.unread!
    expect(item!.file!.name).toBe('voice.ogg')
    expect((await t.reach.approve(two, { contentHash: two.contentHash, by: 'u_ana' })).succeeded).toBe(false)
    expect(t.texts).toHaveLength(1)
    // Once someone has listened, it can be the answer to a question.
    expect(await t.reach.act(by, { do: 'file', id: one.id, item: item!.id })).toMatchObject({ succeeded: true })
    expect(t.answers).toMatchObject([{ received: [{ askId: 'a', file: { type: 'audio/ogg' } }] }])
  })
})

describe('an address that turns out to be wrong', () => {
  const other = (email: string) => ({ ...dana, addresses: { ...dana.addresses, email } })
  it('is not changed once a message went there', async () => {
    const t = app(), one = await t.send(job('1'))
    expect(await t.reach.revise(one, { person: other('dana@right.example') }, 'u_ana')).toMatchObject({ code: 'invalid', error: expect.stringContaining('close this request and ask again') })
    expect(await t.reach.revise(one, { channel: 'link', person: other('dana@right.example') }, 'u_ana')).toMatchObject({ code: 'invalid' })
    // Written another way it is the same one.
    expect((await t.reach.revise(one, { person: other('DANA@example.com'), title: 'The leak' }, 'u_ana')).succeeded).toBe(true)
  })
  it('can be put right when the message never arrived, and the first link then opens nothing', async () => {
    const t = app(), one = await t.send(job('1')), first = t.url()
    await t.reach.settle(one, { state: 'failed', reason: 'No such mailbox.' })
    await t.change(one, { person: other('dana@right.example'), title: 'Your test result', asks: [{ id: 'b', kind: 'text', label: 'Your date of birth' }] })
    const seen = await (await t.visit(first)).text()
    expect(seen).not.toMatch(/test result|date of birth/)
    expect((await t.submit(first, { 'ask-b': '4 May 1990' })).html).not.toMatch(/test result|date of birth/)
    expect(t.answers).toEqual([])
    expect(await (await t.visit(t.url())).text()).toContain('Your date of birth')
    // Whoever has that link can still end messages to their own address.
    expect(await (await t.visit(`${first}?stop=1`, { method: 'POST' })).text()).toContain('stopped')
  })
})

describe('every held reply has a place', () => {
  it('one after the end, one for an older request on the record, and one for no request', async () => {
    const t = app(), by = { workspaceId: 'ws_a', by: 'u_ana' }, ended = await t.send(job('1'))
    await t.reach.close(ended, 'u_ana')
    const older = await t.send(job('2', { separate: true })), newer = await t.send(job('2', { separate: true }))
    await t.reach.receive(mail(ended.id, 'It burst again'))
    await t.reach.receive(mail(older.id, 'It is complicated'))
    await t.reach.receive(text('rosa@else.example', 'New number for me', { channel: 'email', verified: true }))
    const held = await t.reach.held(by)
    expect(held.map(({ item, requests }) => [item.text, requests.map((request) => request.id)]).sort()).toEqual([['It burst again', [ended.id]], ['It is complicated', [older.id]], ['New number for me', []]])
    for (const { item } of held) expect(await t.reach.act(by, { do: 'dismiss', item: item.id }), item.text).toMatchObject({ succeeded: true })
    expect(await t.reach.held(by)).toEqual([])
    expect(await t.reach.item(by, held[0]!.item.id)).toMatchObject({ state: 'dismissed' })
    t.members.clear()
    expect(await t.reach.item({ ...by, by: 'u_ben' }, held.find(({ requests }) => requests.length)!.item.id)).toBeNull()
    expect(newer.state).toBe('sent')
  })
  it('what somebody may not open is left out, and a page of the list is still full', async () => {
    const t = app({ canFile: async (userId, request) => userId === 'u_ana' || request.record.job !== 'hr' }), hr = await t.send(job('hr')), leak = await t.send(job('leak'))
    for (let turn = 0; turn < 12; turn++) { t.time.now += 1_000; await t.reach.receive(mail(turn % 3 ? hr.id : leak.id, `Well, ${turn}`, { at: t.time.now })) }
    const ben = { workspaceId: 'ws_a', by: 'u_ben' }, first = await t.reach.held(ben, { limit: 2 })
    expect(first.map(({ item }) => item.text)).toEqual(['Well, 9', 'Well, 6'])
    expect((await t.reach.held(ben, { limit: 9, before: first.at(-1)!.item })).map(({ item }) => item.text)).toEqual(['Well, 3', 'Well, 0'])
  })
})

describe('a button never says it did what it did not', () => {
  const by = { workspaceId: 'ws_a', by: 'u_ana' }
  it('"no more messages", for a number that cannot be read', async () => {
    const t = app()
    const { received: [item] } = await t.reach.receive(text('2025550142', 'STOP'))
    expect(await t.reach.act(by, { do: 'dismiss', item: item!.id, stop: true })).toMatchObject({ succeeded: false, error: expect.stringContaining('Stop it by hand') })
    expect(await t.held()).toHaveLength(1)
    expect(await t.reach.act(by, { do: 'dismiss', item: item!.id })).toMatchObject({ succeeded: true })
  })
  it('other words for a reminder there is none of, or no change at all', async () => {
    const t = app(), one = await t.ask(job('1', { remind: null }))
    for (const nothing of [{ remind: 'Hello again {link}' }, {}]) expect(await t.reach.act(by, { do: 'change', id: one.id, ...nothing })).toMatchObject({ code: 'invalid' })
    expect((await t.state(one)).revision).toBe(one.revision)
  })
})

describe('small things', () => {
  it('"let me know" is not a stop, and "let me be" may be one', () => {
    const stop = (words: string) => readWords('sms', words, []).stop
    for (const words of ['Let me know if you need anything else', 'Please let us know what time', 'I took the wrong bus, there in 10']) expect(stop(words), words).toBeNull()
    for (const words of ['Just let me be', 'Leave me out of this', 'Sorry, wrong number', 'You have the wrong person']) expect(stop(words), words).toBe('possible')
  })
  it('a text says how to end them, whatever else it says', async () => {
    const t = app()
    await t.agree()
    const words = async (one: string) => (await t.ask(job('1', { channel: 'sms', words: one, separate: true }))).words
    expect(await words('Can you stop by Friday to sign?')).toContain('Reply STOP to end.')
    expect((await words('Can you come? Text STOP to end these.')).match(/stop/gi)).toHaveLength(1)
  })
  it('a stop in the subject of an email counts, and our own subject is not theirs', async () => {
    const t = app(), one = await t.send(job('1'))
    expect((await t.reach.receive(mail(one.id, 'Sent from my iPhone', { subject: 'STOP' }))).outcome).toBe('stopped')
    const two = app(), again = await two.send(question.asks ? { asks: question.asks } : {})
    expect((await two.reach.receive(mail(again.id, 'Married', { subject: `RE: ${two.mail[0]![0].subject}` }))).outcome).toBe('filed')
    const three = app(), last = await three.send(job('1'))
    await three.reach.receive(mail(last.id, 'It is the blue one', { subject: 'About the meter' }))
    expect((await three.held())[0]!.text).toBe('About the meter\nIt is the blue one')
  })
})
