// What every adopting app would otherwise write again: one open request for one thing, what is current, and sealing.
import { describe, expect, it } from 'vitest'
import { decryptBytes, deriveKey, encryptBytes } from '../crypto'
import { createReach, createReachTool } from './index'
import { app, ask, dana, DAY, NOON, PDF, question } from './test-app'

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

describe('sealing', () => {
  const seal = async () => {
    const key = await deriveKey('a long secret', { salt: 'reach', iterations: 1 })
    return { encrypt: (bytes: ArrayBuffer) => encryptBytes(bytes, key), decrypt: (bytes: ArrayBuffer) => decryptBytes(bytes, key) }
  }
  const kept = (t: ReturnType<typeof app>) => ['reach_request', 'reach_record', 'reach_event', 'reach_consent', 'reach_received', 'reach_notice'].flatMap((table) => t.sqlite.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[])

  it('keeps nothing a person wrote, or that names them, in the open', async () => {
    const seen: Uint8Array[] = [], t = app({ seal: await seal(), scan: async (_file, bytes) => { seen.push(bytes); return 'clean' }, notify: async () => { throw new Error('chat is down') } })
    await t.reach.allow({ workspaceId: 'ws_a', personId: 'p_dana', channel: 'sms', address: '+12025550142', wording: 'You may text me.', source: 'intake form' })
    const request = await t.send(one)
    await t.submit(t.url(), { 'ask-return': ['Dana 2025.pdf', PDF], note: 'My husband moved out' })
    await t.reach.receive({ externalId: 'x', workspaceId: 'ws_a', channel: 'email', from: 'dana@example.com', at: NOON, text: 'STOP', verified: true })
    const rows = kept(t), said = JSON.stringify(rows.map(({ address: _, ...row }) => row)), everything = `${said} ${[...t.files.values()].map((bytes) => new TextDecoder().decode(bytes)).join(' ')}`
    for (const secret of ['Dana', 'Ruiz', 'dana@', '2025550142', 'husband', 'tax return', 'text me', 'intake form', 'last year', request.contentHash]) expect(everything, secret).not.toContain(secret)
    // The address alone can be read, because a reply has to find its request.
    expect(rows.some((row) => row.address === 'dana@example.com')).toBe(true)
    const [item] = t.answers[0]!.received
    expect(await t.reach.read(item!.file!)).toEqual(PDF)
    expect(seen).toEqual([PDF])
    expect((await t.reach.get(request))!.received).toMatchObject([{ file: { name: 'Dana 2025.pdf' } }, { text: 'My husband moved out' }])
  })

  it('does not start half done', async () => {
    const whole = await seal()
    expect(() => app({ seal: { encrypt: whole.encrypt } as typeof whole })).toThrow('seal')
    for (const broken of [{ encrypt: async (bytes: ArrayBuffer) => bytes, decrypt: async (bytes: ArrayBuffer) => bytes }, { ...whole, decrypt: async () => new ArrayBuffer(3) }]) {
      const t = app({ seal: broken })
      await expect(t.reach.draft(one, 'u_ana')).rejects.toThrow('seal')
      expect(kept(t)).toHaveLength(0)
    }
  })

  it('reads what was kept before it was turned on, and says so when it is turned off', async () => {
    const t = app(), old = await t.send(one), sealed = createReach({ ...t.options, seal: await seal() })
    expect((await sealed.get(old))!.request.person.name).toBe('Dana Ruiz')
    await sealed.close(old, 'u_ana')
    await expect(t.reach.get(old)).rejects.toThrow('sealed')
  })
})

describe('one address for the buttons of the card', () => {
  const by = (who = 'u_ana', workspaceId = 'ws_a') => ({ workspaceId, by: who })

  it('changes the words, approves, copies a link, files, takes over and stops', async () => {
    const t = app(), draft = await t.ask(one), act = (action: object, who?: string) => t.reach.act(by(who), action)
    expect(await act({ do: 'change', id: draft.id, words: 'Hello Dana. {link}', remind: 'Still open. {link}' })).toMatchObject({ succeeded: true })
    const changed = (await t.state(draft)), days = draft.remind!.days
    expect(changed).toMatchObject({ words: 'Hello Dana. {link}', remind: { words: 'Still open. {link}', days }, person: { name: 'Dana Ruiz' } })
    expect(await act({ do: 'approve', id: draft.id, contentHash: draft.contentHash })).toMatchObject({ succeeded: false, code: 'changed' })
    expect(await act({ do: 'approve', id: draft.id, contentHash: changed.contentHash })).toMatchObject({ succeeded: true })
    expect(t.mail).toHaveLength(1)
    const link = await act({ do: 'link', id: draft.id })
    expect(link.succeeded && (await t.visit(link.value.url!)).status).toBe(200)
    await t.reach.receive({ externalId: 'x', workspaceId: 'ws_a', channel: 'email', from: 'dana@example.com', at: NOON, text: 'Is a photo fine?', requestId: draft.id, verified: true })
    const [item] = await t.reach.held('ws_a')
    expect(await act({ do: 'dismiss', id: draft.id, item: item!.id })).toMatchObject({ succeeded: true })
    expect(await act({ do: 'close', id: draft.id })).toMatchObject({ succeeded: true })
    expect((await t.state(draft)).state).toBe('cancelled')
  })

  it('asks by another channel, for what cannot go on the first', async () => {
    const t = app(), draft = await t.ask({ ...one, channel: 'sms' })
    expect(await t.reach.act(by(), { do: 'change', id: draft.id, channel: 'email' })).toMatchObject({ succeeded: true })
    expect(await t.state(draft)).toMatchObject({ state: 'draft', channel: 'email' })
  })

  it('does nothing for a stranger, for something else, or beyond the words', async () => {
    const t = app(), mine = await t.ask(one), other = await t.send({ record: { client: 'c_99' } })
    await t.reach.receive({ externalId: 'x', workspaceId: 'ws_a', channel: 'email', from: 'dana@example.com', at: NOON, text: 'Is a photo fine?', requestId: other.id, verified: true })
    const [item] = await t.reach.held('ws_a')
    expect(await t.reach.act(by('u_out'), { do: 'close', id: mine.id })).toMatchObject({ code: 'blocked' })
    expect(await t.reach.act(by('u_ana', 'ws_b'), { do: 'close', id: mine.id })).toMatchObject({ code: 'not_found' })
    // Access was checked for `mine`, so nothing of another request can be reached through it.
    expect(await t.reach.act(by(), { do: 'dismiss', id: mine.id, item: item!.id })).toMatchObject({ code: 'not_found' })
    await t.reach.act(by(), { do: 'change', id: mine.id, words: 'Hi. {link}', person: lee, record: { client: 'c_99' }, expiresAt: 1 })
    expect(await t.state(mine)).toMatchObject({ person: { id: 'p_dana' }, record: ask.record, words: 'Hi. {link}' })
    for (const junk of [null, 'close', {}, { do: 'erase', id: mine.id }, { do: 'close', id: 7 }, { do: 'change', id: mine.id, words: 7 }]) expect(await t.reach.act(by(), junk), JSON.stringify(junk)).toMatchObject({ succeeded: false })
    expect((await t.state(mine)).state).toBe('draft')
  })

  it('does not change words that belong to a template', async () => {
    const t = app()
    await t.agree()
    const draft = await t.ask({ ...one, ...question, words: 'Married? Reply STOP to end.', template: { name: 'ask_v1' } })
    expect(await t.reach.act(by(), { do: 'change', id: draft.id, words: 'Single?' })).toMatchObject({ succeeded: false, code: 'invalid' })
    expect(await t.reach.revise(draft, { words: 'Single? Reply STOP to end.', template: { name: 'ask_v2' } }, 'u_ana')).toMatchObject({ succeeded: true })
  })
})

describe('the assistant’s tool, when the app has settled everything but the words', () => {
  it('takes only words, under the app’s own name, and finds the open request', async () => {
    const t = app(), context = { userId: 'u_ana', workspaceId: 'ws_a', threadId: 'th_1' }, { workspaceId: _, words: __, ...rest } = one
    const tool = createReachTool({ reach: t.reach, name: 'ask_client', description: 'Ask the client of this return for last year’s return.', fixed: async ({ threadId }) => threadId === 'th_1' ? rest : null })
    expect(tool.name).toBe('ask_client')
    expect(Object.keys((tool.parameters as { properties: object }).properties)).toEqual(['words'])
    // What else the model sends is not used.
    expect(await tool.execute({ words: 'Hi Dana. {link}', title: 'Your bank password' } as never, context)).toMatchObject({ state: 'draft', words: 'Hi Dana. {link}' })
    expect(await t.reach.current({ workspaceId: 'ws_a', record: ask.record })).toMatchObject({ request: { title: ask.title } })
    expect(await tool.execute({ words: 'Other words' }, context)).toMatchObject({ state: 'draft', words: 'Hi Dana. {link}', next: expect.stringContaining('already') })
    await expect(tool.execute({}, { ...context, threadId: null })).rejects.toThrow('Nobody')
  })
})
