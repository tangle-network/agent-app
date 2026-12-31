// One request, many messages: changing what goes out never makes a second request, and a message that fails changes nothing.
import { describe, expect, it } from 'vitest'
import { createReach, type NewReach, type ReachAsk, type ReachRequest } from './index'
import { app, ask, dana, DAY, HOUR, NOON, PDF, question, text } from './test-app'

const PHONE = '+12025550142'
const status: ReachAsk = { id: 'status', kind: 'text', label: 'Single or married?' }, file = ask.asks[0]!
const two = { asks: [status, file] }
const lee = { ...dana, id: 'p_lee', name: 'Lee Park', addresses: { email: 'lee@example.com' } }
const draft = async (t: ReturnType<typeof app>, request: ReachRequest, changes: Partial<NewReach>) => {
  const made = await t.reach.revise(request, changes, 'u_ana')
  if (!made.succeeded) throw new Error(made.error)
  return made.value.request
}
const by = (t: ReturnType<typeof app>, request: ReachRequest) => t.reach.approve(request, { contentHash: request.change!.contentHash, by: 'u_ben' })

describe('a change to a request that is out', () => {
  it('waits on the same request for its own approval, and changes nothing until it goes', async () => {
    const t = app(), request = await t.send({ remind: { days: [3] } }), changed = await draft(t, request, { words: 'Again: {link}' })
    expect(changed).toMatchObject({ id: request.id, state: 'sent', words: request.words, contentHash: request.contentHash, change: { state: 'draft', words: 'Again: {link}', approval: null } })
    // The approval of the first words says nothing about these.
    expect(await t.reach.approve(request, { contentHash: request.contentHash, by: 'u_ana' })).toMatchObject({ succeeded: false, code: 'changed' })
    t.time.now += 3 * DAY
    await t.reach.tick()
    expect(t.mail.at(-1)![0].text).toContain('still needs')
    expect(await by(t, changed)).toMatchObject({ succeeded: true, value: { request: { id: request.id, state: 'sent', words: 'Again: {link}', change: null, filer: 'u_ben' } } })
    expect(t.mail).toHaveLength(3)
    expect(await t.reach.list({ workspaceId: 'ws_a' })).toHaveLength(1)
  })

  it('keeps every answer and every old link, which shows what is open now', async () => {
    const t = app(), request = await t.send(two), old = t.url()
    await t.submit(old, { 'ask-status': 'Married' })
    await t.change(request, { words: 'Still need the return: {link}', asks: [status, file, { id: 'note', kind: 'text', label: 'Any other income?' }] })
    for (const url of [old, t.url()]) {
      const html = await (await t.visit(url)).text()
      for (const field of ['ask-return', 'ask-note']) expect(html).toContain(field)
      expect(html).not.toContain('ask-status')
    }
    await t.submit(old, { 'ask-return': ['a.pdf', PDF], 'ask-note': 'None' })
    expect(t.answers).toHaveLength(1)
    expect(t.answers[0]!.received.map((item) => item.askId).sort()).toEqual(['note', 'return', 'status'])
  })

  it('has reminders that follow the newest message, and its own keys that a mail tag can carry', async () => {
    const t = app(), request = await t.send({ remind: { days: [3] } })
    t.time.now += 2 * DAY
    await t.change(request, { words: 'Again: {link}', remind: { days: [2], words: 'The second reminder: {link}' } })
    t.time.now += 2 * DAY
    await t.reach.tick()
    expect(t.mail).toHaveLength(3)
    expect(t.mail[2]![0].text).toContain('The second reminder')
    const keys = t.mail.map(([, options]) => options.idempotencyKey)
    expect(new Set(keys).size).toBe(3)
    for (const key of keys) expect(key).toMatch(/^[\w-]{1,256}$/)
  })

  it('that fails leaves everything as it was, says why, and another can still go', async () => {
    const t = app()
    await t.agree()
    const request = await t.send({ remind: { days: [3] } }), url = t.url()
    t.outcome.next = () => ({ state: 'failed', reason: 'no such number' })
    const failed = await t.change(request, { channel: 'sms', asks: [status, file] })
    expect(failed).toMatchObject({ state: 'sent', channel: 'email', asks: request.asks, words: request.words, contentHash: request.contentHash, change: { state: 'failed', channel: 'sms', reason: 'no such number' } })
    expect(t.notices).toMatchObject([{ why: 'failed', text: expect.stringContaining('no such number') }])
    expect(await (await t.visit(url)).text()).not.toContain('ask-status')
    t.time.now += 3 * DAY
    await t.reach.tick()
    expect(t.mail).toHaveLength(2)
    expect(await t.change(request, { channel: 'email', words: 'Again: {link}' })).toMatchObject({ channel: 'email', words: 'Again: {link}', change: null })
    await t.submit(url, { 'ask-return': ['a.pdf', PDF], 'ask-status': 'Married' })
    expect(t.answers).toHaveLength(1)
  })

  it('that bounces a day later gives the place back to the one before', async () => {
    const t = app()
    await t.agree()
    const request = await t.send({ remind: { days: [3, 6] } }), url = t.url()
    await t.change(request, { channel: 'sms' })
    t.time.now += DAY
    await t.reach.settle(request, { state: 'failed', providerId: 't_1', reason: 'gone' })
    expect(await t.state(request)).toMatchObject({ state: 'sent', channel: 'email', change: { state: 'failed', channel: 'sms' } })
    expect((await t.visit(url)).status).toBe(200)
    t.time.now = NOON + 3 * DAY
    await t.reach.tick()
    expect(t.mail).toHaveLength(2)
    // The provider was wrong: they open the link that only the lost message carried.
    await t.visit(t.texts[0]!.url)
    expect(await t.state(request)).toMatchObject({ state: 'opened', channel: 'sms', change: null })
  })

  it('that failed, asked for more, and came after the first ask was answered, hands over what there is', async () => {
    const t = app()
    await t.agree()
    const request = await t.send(), url = t.url()
    t.outcome.next = () => ({ state: 'uncertain' })
    await t.change(request, { channel: 'sms', asks: [file, status] })
    await t.submit(url, { 'ask-return': ['a.pdf', PDF] })
    expect(t.answers).toHaveLength(0)
    await t.reach.settle(request, { state: 'failed', providerId: undefined, key: t.texts[0]!.key }, 'u_ana')
    expect(t.answers).toMatchObject([{ request: { complete: true } }])
  })

  it('that nobody can be sure of sends no reminder until its own link is opened', async () => {
    const t = app()
    await t.agree()
    t.outcome.next = () => { throw new Error('socket closed') }
    const request = await t.send({ remind: { days: [3] } }), old = t.url()
    expect(await t.change(request, { channel: 'sms', remind: { days: [3] } })).toMatchObject({ state: 'uncertain', channel: 'sms' })
    await t.visit(old)
    expect((await t.state(request)).messages.at(-1)!.state).toBe('uncertain')
    await t.visit(t.texts[0]!.url)
    expect((await t.state(request)).messages.at(-1)!.state).toBe('delivered')
    t.outcome.next = () => ({ state: 'sent', providerId: 'late' })
    t.time.now += 3 * DAY
    await t.reach.tick()
    expect(t.texts).toHaveLength(2)
    expect(t.mail).toHaveLength(1)
  })

  it('is not sent when they answer first', async () => {
    const t = app()
    await t.agree()
    t.time.now = Date.UTC(2027, 0, 13, 4) // 23:00 in New York
    const request = await t.send(), url = t.url()
    expect(await t.change(request, { channel: 'sms' })).toMatchObject({ state: 'sent', change: { state: 'approved', reason: 'It is quiet hours for Dana Ruiz.' } })
    await t.submit(url, { 'ask-return': ['a.pdf', PDF] })
    t.time.now += DAY
    await t.reach.tick()
    expect(t.texts).toHaveLength(0)
    expect(await t.state(request)).toMatchObject({ state: 'done', change: null })
  })

  it('goes when it asked for one more thing, though they answered the first', async () => {
    const t = app(), request = await t.send()
    const waiting = await t.change(request, { asks: [file, status], notBefore: NOON + DAY })
    expect(waiting.change).toMatchObject({ state: 'approved' })
    await t.submit(t.url(), { 'ask-return': ['a.pdf', PDF] })
    expect((await t.state(request)).state).toBe('done')
    t.time.now += DAY
    await t.reach.tick()
    expect(await t.state(request)).toMatchObject({ state: 'sent', answered: ['return'] })
    await t.submit(t.url(), { 'ask-status': 'Married' })
    expect(t.answers.at(-1)!.received).toHaveLength(2)
  })

  it('takes the place of a first message that still waits', async () => {
    const t = app(), request = await t.send({ notBefore: NOON + DAY }), copied = await t.reach.link(request)
    await t.change(request, { words: 'Now: {link}' })
    t.time.now += 2 * DAY
    await t.reach.tick()
    expect(t.mail.map(([message]) => message.text.includes('Now:'))).toEqual([true])
    expect(copied.succeeded && (await t.visit(copied.value)).status).toBe(200)
  })

  it('can be dropped, and then the first goes on', async () => {
    const t = app(), request = await t.send({ remind: { days: [3] } })
    await t.change(request, { words: 'Again: {link}', notBefore: NOON + 10 * DAY })
    expect(await t.reach.act({ workspaceId: 'ws_a', by: 'u_ana' }, { do: 'drop', id: request.id })).toMatchObject({ succeeded: true })
    expect(await t.reach.drop(request, 'u_ana')).toMatchObject({ succeeded: false, code: 'closed' })
    t.time.now += 3 * DAY
    await t.reach.tick()
    expect(t.mail).toHaveLength(2)
    expect((await t.state(request)).change).toBeNull()
  })

  it('goes out once, whoever approves it and however many workers look', async () => {
    const t = app(), request = await t.send(), first = await draft(t, request, { words: 'One: {link}' }), second = await draft(t, request, { words: 'Two: {link}' })
    expect(await by(t, first)).toMatchObject({ succeeded: false, code: 'changed' })
    const other = createReach(t.options)
    await Promise.all([by(t, second), by(t, second), t.reach.tick(), other.tick()])
    expect(t.mail.map(([message]) => /(One|Two):/.exec(message.text)?.[1])).toEqual([undefined, 'Two'])
  })

  it('never says an old answer is about a new question', async () => {
    const t = app()
    await t.agree()
    const request = await t.send({ channel: 'sms', asks: [status] })
    expect(await t.reach.revise(request, { asks: [{ ...status, label: 'Were you married all year?' }] }, 'u_ana')).toMatchObject({ succeeded: false, code: 'invalid', error: expect.stringContaining('own id') })
    await t.change(request, { asks: [{ id: 'all_year', kind: 'text', label: 'All of last year, single or married?' }] })
    // It could answer either, so nobody guesses. A quote settles it.
    expect((await t.reach.receive(text(PHONE, 'Married', { at: t.time.now }))).outcome).toBe('held')
    expect((await t.reach.receive(text(PHONE, 'Married', { at: t.time.now, quotedId: 't_2' }))).outcome).toBe('filed')
  })
})

describe('asking again', () => {
  it('for something they said they do not have opens it again', async () => {
    const t = app(), request = await t.send(), url = t.url()
    await t.submit(url, { 'none-return': '1' })
    expect((await t.state(request)).state).toBe('done')
    await t.change(request, { words: 'Your bank can print it: {link}' })
    expect((await t.visit(url)).status).toBe(200)
    expect((await t.submit(t.url(), { 'ask-return': ['a.pdf', PDF] })).html).toContain('Done, thank you')
    expect(t.answers.at(-1)).toMatchObject({ request: { id: request.id, complete: true } })
  })

  it('after it ran out asks only for the rest', async () => {
    const t = app(), request = await t.send({ ...two, separate: false })
    await t.submit(t.url(), { 'ask-status': 'Married' })
    t.time.now += 15 * DAY
    await t.reach.tick()
    expect(t.answers).toHaveLength(1)
    await t.change(request, { words: 'Still need it: {link}' })
    await t.submit(t.url(), { 'ask-return': ['a.pdf', PDF] })
    expect(t.answers.at(-1)!.request).toMatchObject({ id: request.id, complete: true })
    expect(t.answers.at(-1)!.received.map((item) => item.askId).sort()).toEqual(['return', 'status'])
  })

  it('and failing leaves the end as it was', async () => {
    const t = app()
    await t.agree()
    const request = await t.send(), url = t.url()
    t.time.now += 15 * DAY
    await t.reach.tick()
    t.outcome.next = () => ({ state: 'failed' })
    expect(await t.change(request, { channel: 'sms' })).toMatchObject({ state: 'expired', change: { state: 'failed' } })
    expect((await t.visit(url)).status).toBe(410)
  })

  it('for nothing new is refused, and so is another open request’s place', async () => {
    const t = app(), one = { ...ask, separate: false }, first = await t.send(one)
    await t.submit(t.url(), { 'ask-return': ['a.pdf', PDF] })
    expect(await t.reach.revise(first, { words: 'Again: {link}' }, 'u_ana')).toMatchObject({ succeeded: false, code: 'closed' })
    const second = await t.send(one)
    expect(second.id === first.id).toBe(false)
    expect(await t.reach.revise(first, { asks: [file, status] }, 'u_ana')).toMatchObject({ succeeded: false, code: 'changed' })
  })
})

describe('someone else', () => {
  it('is another request, and the first one says truthfully that it was closed', async () => {
    const t = app(), request = await t.send(two), url = t.url()
    await t.submit(url, { 'ask-status': 'Married' })
    expect(await t.reach.revise(request, { person: lee }, 'u_ana')).toMatchObject({ succeeded: false, code: 'invalid', error: expect.stringContaining('someone else') })
    await t.reach.close(request, 'u_ana')
    expect(t.answers).toMatchObject([{ request: { person: { id: 'p_dana' }, complete: false } }])
    const next = await t.send({ ...two, person: lee })
    expect((await t.reach.get(next))!.received).toHaveLength(0)
    const html = await (await t.visit(url)).text()
    expect(html).toContain('is closed')
    expect(html).not.toMatch(/replaced|Lee|newest message/)
  })

  it('can still be put on a draft nobody has seen', async () => {
    const t = app(), request = await t.ask()
    expect(await draft(t, request, { person: lee })).toMatchObject({ id: request.id, person: { id: 'p_lee' }, change: null })
  })
})

describe('a stop belongs to the address the message went to', () => {
  const from = (request: ReachRequest, words: string, more = {}) => ({ ...text('dana@example.com', words, { channel: 'email', requestId: request.id, verified: true }), ...more })

  it('so stopping an old message leaves the newer address alone, and the old one is never written again', async () => {
    for (const sender of ['dana@example.com', 'dana.home@example.net']) {
      const t = app()
      await t.agree()
      const request = await t.send()
      await t.change(request, { channel: 'sms' })
      expect((await t.reach.receive(from(request, 'STOP', { from: sender }))).outcome).toBe('stopped')
      expect(await t.state(request)).toMatchObject({ state: 'sent', channel: 'sms' })
      const back = await draft(t, request, { channel: 'email', words: 'Again: {link}' })
      expect(await by(t, back), sender).toMatchObject({ succeeded: false, code: 'blocked', error: expect.stringContaining('no more messages') })
      expect((await t.reach.draft(ask, 'u_ana')), sender).toMatchObject({ value: { blocked: { instead: ['sms', 'link'] } } })
    }
  })

  it('and the quoted message alone says which one', async () => {
    const t = app(), request = await t.send()
    expect((await t.reach.receive(from(request, 'STOP', { from: 'dana.home@example.net', requestId: undefined, quotedId: 'm_1' }))).outcome).toBe('stopped')
    expect(await t.state(request)).toMatchObject({ state: 'stopped' })
  })

  it('and closes every open request there, however many', async () => {
    const t = app(), requests: ReachRequest[] = []
    for (let turn = 0; turn < 230; turn++) requests.push(await t.send())
    await t.reach.stop({ workspaceId: 'ws_a', channel: 'email', address: 'dana@example.com', source: 'desk' })
    expect(await t.reach.list({ workspaceId: 'ws_a', state: 'stopped', limit: 500 })).toHaveLength(230)
  }, 60_000)

  it('and a change waiting to go there does not go', async () => {
    const t = app(), request = await t.send()
    await t.change(request, { words: 'Again: {link}', notBefore: NOON + DAY })
    await t.reach.receive(from(request, 'STOP'))
    t.time.now += DAY
    await t.reach.tick()
    expect(t.mail).toHaveLength(1)
    expect(await t.state(request)).toMatchObject({ state: 'stopped', change: { state: 'failed' } })
  })
})

describe('a reply finds its request by every address it used', () => {
  it('after the channel changed', async () => {
    const t = app()
    await t.agree()
    const request = await t.send({ ...question })
    await t.change(request, { channel: 'email' })
    expect(await t.reach.receive(text(PHONE, 'Married', { at: t.time.now + HOUR }))).toMatchObject({ outcome: 'filed', request: { id: request.id } })
  })
})
