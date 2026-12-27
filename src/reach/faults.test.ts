// Faults that reviewers reproduced against the first version, one group for each cause.
import { describe, expect, it } from 'vitest'
import { signObjectUrl } from '../object-store'
import { asksToStop, createLineSender, type InboundReach, type ReachAsk, type ReachChannel, type ReachLine, type ReachOutcome } from './index'
import { app, ask, dana, DAY, HOUR, NOON, PDF, PNG, question, text } from './test-app'

const PHONE = '+12025550142'
const status: ReachAsk = { id: 'status', kind: 'text', label: 'Single or married?' }
const mail = (requestId: string, words: string | undefined, more: Partial<InboundReach> = {}): InboundReach =>
  ({ ...text('dana@example.com', '', { channel: 'email', requestId, verified: true, ...more }), text: words })
const cannotReach = async (t: ReturnType<typeof app>, channel: ReachChannel = 'sms', person = dana) => {
  const drafted = await t.reach.draft({ ...ask, ...question, channel, person }, 'u_ana')
  return drafted.succeeded && drafted.value.blocked?.reason
}

describe('1. stop must stop', () => {
  it.each(['12025550142', 'whatsapp:+12025550142', 'tel:+1-202-555-0142', '0012025550142'])('from %s', async (from) => {
    const t = app()
    await t.agree()
    await t.send(question)
    expect((await t.reach.receive(text(from, 'STOP'))).outcome).toBe('stopped')
    t.time.now += 8 * DAY
    await t.reach.tick()
    expect(t.texts).toHaveLength(1)
  })

  it('is never claimed for a number that cannot be read; a person gets it', async () => {
    const t = app()
    expect((await t.reach.receive(text('(202) 555-0142', 'STOP'))).outcome).toBe('held')
    expect(await t.reach.held('ws_a')).toMatchObject([{ text: 'STOP' }])
  })

  it('from another mailbox, on the request’s own reply address, stops the request’s address too', async () => {
    const t = app(), request = await t.send()
    expect((await t.reach.receive(mail(request.id, 'STOP', { from: 'dana.home@example.net', verified: false }))).outcome).toBe('stopped')
    t.time.now += 8 * DAY
    await t.reach.tick()
    expect(t.mail).toHaveLength(1)
    expect(await cannotReach(t, 'email')).toContain('asked for no more messages')
  })

  it('is heard in the words people use, and above a signature or a quoted message', async () => {
    for (const words of ['CANCEL', 'END', 'QUIT', 'unsubscribe me from this list', 'Take me off your mailing list please', 'I want to unsubscribe', 'Cancelar', 'Quiero darme de baja']) expect(asksToStop(words), words).toBe(true)
    for (const words of ['Cancel the 3 pm visit', 'The lease will end in May', 'It will end Friday', 'My list is attached', 'I quit my job in May']) expect(asksToStop(words), words).toBe(false)
    for (const words of [
      'STOP\n\nSent from my iPhone', 'Stop\n\nDana', 'Stop\n\n-- \nDana Ruiz\nRuiz Bakery',
      'STOP\n\n________________________________\nFrom: Harbor Tax <ask@app.example>\nSent: Tuesday, January 12, 2027 9:00 AM\nTo: Dana\nSubject: Harbor Tax: Last year’s tax return',
      'Alto\n\nDe: Harbor Tax <ask@app.example>\nEnviado: martes, 12 de enero de 2027\nPara: Dana\nAsunto: Harbor Tax',
    ]) {
      const t = app(), request = await t.send({ asks: [status] })
      expect((await t.reach.receive(mail(request.id, words))).outcome, words).toBe('stopped')
      expect(t.answers, words).toHaveLength(0)
    }
  })

  it('counts however many yeses came before it', async () => {
    const t = app()
    for (let turn = 0; turn < 250; turn++) await t.reach.allow({ workspaceId: 'ws_a', personId: 'p_dana', channel: 'sms', address: PHONE, wording: `Text me. ${turn}`, source: 'form', confirmed: true })
    await t.send(question)
    await t.reach.receive(text(PHONE, 'STOP'))
    expect(await cannotReach(t)).toContain('asked for no more messages')
  })

  it.each([['+525512345678', '+5215512345678'], ['+541123456789', '+5491123456789'], ['+551187654321', '+5511987654321']])('from a phone saved as %s, whose texts arrive with one more digit', async (saved, from) => {
    const t = app(), person = { ...dana, addresses: { sms: saved } }
    await t.reach.allow({ workspaceId: 'ws_a', personId: 'p_dana', channel: 'sms', address: saved, wording: 'Text me.', source: 'form', confirmed: true })
    const request = await t.send({ ...question, person, asks: [{ id: 'when', kind: 'text', label: 'When?' }] })
    expect(t.texts[0]!.request.person.addresses.sms).toBe(saved)
    expect((await t.reach.receive(text(from, '9pm'))).outcome).toBe('filed')
    expect((await t.state(request)).state).toBe('done')
    expect((await t.reach.receive(text(from, 'No me escriban más'))).outcome).toBe('stopped')
    expect(await cannotReach(t, 'sms', person as typeof dana)).toContain('asked for no more messages')
  })

  it('reaches the app even when no request is open', async () => {
    const t = app()
    await t.agree()
    await t.send(question)
    await t.reach.receive(text(PHONE, 'Married'))
    await t.reach.receive(text(PHONE, 'STOP'))
    expect(t.notices.map((notice) => notice.why)).toContain('stopped')
  })
})

describe('2. an answer is never thrown away', () => {
  it('a second open form does not say it was filed, and its words are kept', async () => {
    const t = app()
    await t.send({ asks: [status] })
    const url = t.url()
    expect((await t.submit(url, { 'ask-status': 'Married' }, 'form-1')).html).toContain('Done, thank you')
    const { html } = await t.submit(url, { 'ask-status': 'Single, I made a mistake' }, 'form-2')
    expect(html).not.toContain('Harbor Tax has it. You can close this page.')
    expect(html).toContain('Harbor Tax already has an answer')
    expect((await t.reach.held('ws_a')).map((item) => item.text)).toEqual(['Single, I made a mistake'])
  })

  it('nor does a correction while something else is still asked', async () => {
    const t = app()
    await t.send({ asks: [status, ask.asks[0]!] })
    const url = t.url()
    await t.submit(url, { 'ask-status': 'Married' }, 'form-1')
    await t.submit(url, { 'ask-status': 'Single, I made a mistake', note: 'see above' }, 'form-2')
    expect((await t.reach.held('ws_a')).map((item) => item.text)).toContain('Single, I made a mistake')
    // The same form sent again after the words in it changed.
    await t.submit(url, { 'ask-status': 'Widowed' }, 'form-2')
    expect((await t.reach.held('ws_a')).map((item) => item.text)).toContain('Widowed')
  })

  it.each([
    'On Tue, Jan 12, 2027 at 9:00 AM Harbor Tax <ask@app.example> wrote:\n> Single or married?\nMarried since June',
    '> Single or married?\n\nMarried since June\n\n> Anything else?\nMoved to Elm St',
    'See below\n\nOn Tue, Jan 12, 2027 Harbor Tax wrote:\n> Single or married?\nMarried since June',
  ])('words under or between quoted lines are kept whole for a person: %s', async (words) => {
    const t = app(), request = await t.send({ asks: [status] })
    expect((await t.reach.receive(mail(request.id, words))).outcome).toBe('held')
    expect((await t.reach.held('ws_a'))[0]!.text).toContain('Married since June')
    expect(t.answers).toHaveLength(0)
  })

  it('an email with no readable words still reaches a person', async () => {
    const t = app(), request = await t.send({ asks: [status] })
    await t.reach.receive(mail(request.id, undefined))
    expect(await t.reach.held('ws_a')).toHaveLength(1)
  })

  it('a photo that comes after the request ended can still be filed, and the app gets it', async () => {
    const t = app()
    await t.agree()
    const request = await t.send({ ...question, asks: [{ id: 'id', kind: 'file', label: 'Photo of your ID' }] })
    await t.reach.receive(text(PHONE, '', { files: [{ name: '1.png', bytes: PNG }] }))
    await t.reach.receive(text(PHONE, '', { files: [{ name: '2.png', bytes: PNG }], at: NOON + HOUR + 2_000 }))
    const [late] = await t.reach.held('ws_a')
    expect(late).toMatchObject({ requestId: request.id, file: { name: '2.png' } })
    expect(await t.reach.file(late!, 'u_ana')).toMatchObject({ succeeded: true })
    expect(t.answers.at(-1)!.received.map((item) => item.file!.name)).toEqual(['1.png', '2.png'])
    expect((await t.state(request)).state).toBe('done')
  })

  it('a person can file a voice note on a written question', async () => {
    const t = app()
    await t.agree()
    await t.send(question)
    const note = new Uint8Array([...new TextEncoder().encode('OggS'), ...new Uint8Array(40)])
    await t.reach.receive(text(PHONE, '', { files: [{ name: 'note.ogg', bytes: note }] }))
    const [held] = await t.reach.held('ws_a')
    expect(await t.reach.file(held!, 'u_ana', { askId: 'status' })).toMatchObject({ succeeded: true })
  })
})

describe('3. not every reply is an answer', () => {
  it('a yes that answers a question is not swallowed as consent', async () => {
    const asked = { channel: 'sms' as const, asks: [{ id: 'cover', kind: 'choice' as const, label: 'Does it cover your crew?', options: ['Yes', 'No'] }] }
    const t = app({ consent: { sms: 'agreed' } })
    await t.reach.allow({ workspaceId: 'ws_a', personId: 'p_dana', channel: 'sms', address: PHONE, wording: 'Text me.', source: 'form' })
    await t.send(asked)
    expect((await t.reach.receive(text(PHONE, 'Yes'))).outcome).toBe('filed')
    expect(t.answers[0]!.received).toMatchObject([{ askId: 'cover', text: 'Yes' }])
  })

  it('a yes that both confirms the phone and answers does both', async () => {
    const t = app()
    await t.agree()
    await t.send({ ...question, asks: [{ id: 'cover', kind: 'choice', label: 'Does it cover your crew?', options: ['Yes', 'No'] }] })
    await t.reach.allow({ workspaceId: 'ws_a', personId: 'p_lee', channel: 'sms', address: PHONE, wording: 'Text me.', source: 'form' })
    expect((await t.reach.receive(text(PHONE, 'Yes'))).outcome).toBe('filed')
    expect(await cannotReach(t, 'sms', { ...dana, id: 'p_lee' })).toBeUndefined()
  })

  it('an automatic reply closes nothing and does not quiet the reminders', async () => {
    const t = app(), request = await t.send({ asks: [status], remind: { days: [3] } })
    await t.reach.receive(mail(request.id, 'I am out of the office until Monday.', { automatic: true } as Partial<InboundReach>))
    expect(t.answers).toHaveLength(0)
    t.time.now += 4 * DAY
    await t.reach.tick()
    expect(t.mail).toHaveLength(2)
  })

  it('a signature picture does not answer for a file', async () => {
    const t = app(), request = await t.send(), logo = { name: 'image001.png', bytes: PNG, inline: true }
    await t.reach.receive(mail(request.id, 'I will send it tonight', { files: [logo] }))
    expect(t.answers).toHaveLength(0)
    expect((await t.submit(t.url(), { 'ask-return': ['a.pdf', PDF] })).html).toContain('Done, thank you')
  })
})

describe('4. half an answer reaches the app', () => {
  const two = { asks: [status, ask.asks[0]!] }

  it('a changed request asks only for the rest, and the app gets both', async () => {
    const t = app(), request = await t.send(two)
    await t.submit(t.url(), { 'ask-status': 'Married' })
    const next = await t.reach.revise(request, { words: 'Still need the return: {link}' }, 'u_ana')
    if (!next.succeeded) throw new Error(next.error)
    await t.reach.approve(next.value.request, { contentHash: next.value.request.contentHash, by: 'u_ana' })
    const form = await (await t.visit(t.url())).text()
    expect(form).toContain('ask-return')
    expect(form).not.toContain('ask-status')
    await t.submit(t.url(), { 'ask-return': ['a.pdf', PDF] })
    expect(t.answers).toHaveLength(1)
    expect(t.answers[0]!.received.map((item) => item.askId).sort()).toEqual(['return', 'status'])
  })

  it('what came in before the request ran out is handed over', async () => {
    const t = app(), request = await t.send(two)
    await t.submit(t.url(), { 'ask-status': 'Married' })
    t.time.now += 15 * DAY
    await t.reach.tick()
    expect(t.answers).toMatchObject([{ request: { id: request.id, complete: false }, received: [{ text: 'Married' }] }])
    expect(t.notices.map((notice) => notice.why)).toContain('incomplete')
  })

  it('“I do not have it” beside a file reaches a person, and stops the reminders', async () => {
    const t = app()
    await t.send(two)
    await t.submit(t.url(), { 'ask-return': ['a.pdf', PDF], note: 'I do not have the W-2' })
    expect(await t.reach.held('ws_a')).toMatchObject([{ text: 'I do not have the W-2' }])
    t.time.now += 8 * DAY
    await t.reach.tick()
    expect(t.mail).toHaveLength(1)
  })
})

describe('5. a person is told about everything that waits for them', () => {
  const whys = (t: ReturnType<typeof app>) => t.notices.map((notice) => notice.why)

  it('a question, a failure, an unknown result and a request nobody answered', async () => {
    const t = app()
    await t.agree()
    await t.send()
    await t.submit(t.url(), { note: 'Which year?' })
    expect(whys(t)).toEqual(['held'])
    t.outcome.next = () => ({ state: 'failed', reason: 'no such number' })
    await t.send(question)
    t.outcome.next = () => { throw new Error('socket closed') }
    await t.send({ ...question, record: { client: 'c_13' } })
    expect(whys(t)).toEqual(['held', 'failed', 'uncertain'])
    t.time.now += 15 * DAY
    await t.reach.tick()
    expect(whys(t)).toContain('expired')
  })

  it('an onAnswer that keeps throwing stops being tried, and someone hears of it', async () => {
    let calls = 0
    const t = app({ onAnswer: async () => { calls++; throw new Error('drive is down') } }), request = await t.send()
    await t.submit(t.url(), { 'ask-return': ['a.pdf', PDF] })
    for (let day = 0; day < 40; day++) { t.time.now += DAY; await t.reach.tick() }
    expect(calls).toBeLessThan(8)
    expect(whys(t)).toEqual(['stuck'])
    expect((await t.state(request)).state).toBe('answered')
  })
})

describe('6. each message has its own outcome', () => {
  it('a late failure of one does not undo another', async () => {
    const t = app()
    await t.agree()
    const request = await t.send({ ...question, remind: { days: [3] } })
    t.time.now += 3 * DAY
    await t.reach.tick()
    await t.reach.settle(request, { state: 'delivered', providerId: 't_2' })
    await t.reach.settle(request, { state: 'failed', reason: 'expired at the carrier', providerId: 't_1' })
    expect((await t.state(request)).state).toBe('delivered')
    expect((await t.reach.receive(text(PHONE, 'Married', { at: t.time.now }))).outcome).toBe('filed')
  })

  it('news of a message nobody knows changes nothing', async () => {
    const t = app()
    await t.agree()
    const request = await t.send({ ...question, remind: { days: [3] } })
    await t.reach.settle(request, { state: 'failed', reason: 'gone', providerId: 'someone_elses' })
    expect((await t.state(request)).state).toBe('sent')
  })

  it('a reminder that fails later is noticed', async () => {
    let check: ReachOutcome = { state: 'delivered' }
    const t = app({ senders: { sms: { send: async ({ key }) => ({ state: 'sent', providerId: key }), check: async () => check } } })
    await t.agree()
    await t.send({ ...question, remind: { days: [3] } })
    t.time.now += HOUR
    await t.reach.tick()
    t.time.now = NOON + 3 * DAY
    await t.reach.tick()
    check = { state: 'failed', reason: 'The phone is off.' }
    for (let turn = 0; turn < 3; turn++) { t.time.now += HOUR; await t.reach.tick() }
    expect(t.notices.map((notice) => notice.why)).toEqual(['failed'])
  })

  it.each([
    ['dropped', null, 'failed'], ['dropped', 'reply_unconfirmed_no_retry', 'uncertain'], ['uncertain', null, 'uncertain'], ['replying', null, 'sent'], ['replied', null, 'sent'],
  ])('a phone line that says %s (%s) means %s', async (said, errorCode, state) => {
    const receipt = { message: { id: 'hub_1', status: said, errorCode } }, lines = { send: async () => receipt, sentMessage: async () => receipt } as ReachLine
    const t = app({ senders: { sms: createLineSender({ lines, lineId: 'line_1', member: async () => 'member_1' }) } })
    await t.agree()
    expect((await t.send(question)).state).toBe(state)
  })
})

describe('7. a link lives as long as its request', () => {
  it('through twenty newer ones, and a notice that keeps failing', async () => {
    const t = app({ notify: async () => { throw new Error('chat is down') } }), draft = await t.ask({ channel: 'link', remind: { days: [1] } })
    const approved = await t.reach.approve(draft, { contentHash: draft.contentHash, by: 'u_ana' })
    if (!approved.succeeded) throw new Error(approved.error)
    for (let turn = 0; turn < 25; turn++) await t.reach.link(draft)
    t.time.now += DAY
    for (let minute = 0; minute < 191; minute++) { t.time.now += 60_000; await t.reach.tick() }
    expect((await t.visit(approved.value.url!)).status).toBe(200)
    expect((await t.state(draft)).links.length).toBeLessThan(28)
  })

  it('and until the message that replaces it has gone', async () => {
    const t = app()
    await t.agree()
    t.time.now = Date.UTC(2027, 0, 13, 4) // 23:00 in New York
    const old = await t.send(), url = t.url()
    const next = await t.reach.revise(old, { channel: 'sms' }, 'u_ana')
    if (!next.succeeded) throw new Error(next.error)
    await t.reach.approve(next.value.request, { contentHash: next.value.request.contentHash, by: 'u_ana' })
    expect((await t.visit(url)).status).toBe(200)
    t.time.now += 10 * HOUR
    await t.reach.tick()
    expect(t.texts).toHaveLength(1)
    expect((await t.visit(url)).status).toBe(410)
  })

  it('only one replacement wins', async () => {
    const t = app(), old = await t.send(), drafts = []
    for (const words of ['One: {link}', 'Two: {link}']) {
      const next = await t.reach.revise(old, { words }, 'u_ana')
      if (next.succeeded) drafts.push(next.value.request)
    }
    const done = await Promise.all(drafts.map((next) => t.reach.approve(next, { contentHash: next.contentHash, by: 'u_ana' })))
    expect(done.filter((result) => result.succeeded)).toHaveLength(1)
    expect(t.mail).toHaveLength(2)
  })

  it('a request someone may already have opened is not handed to another person', async () => {
    const t = app(), request = await t.send({ notBefore: NOON + DAY, asks: [status, ask.asks[0]!] }), made = await t.reach.link(request)
    if (!made.succeeded) throw new Error(made.error)
    await t.submit(made.value, { 'ask-status': 'Married' })
    const lee = { ...dana, id: 'p_lee', name: 'Lee Park', addresses: { email: 'lee@example.com' } }
    const next = await t.reach.revise(request, { person: lee }, 'u_ana')
    if (!next.succeeded) throw new Error(next.error)
    expect(next.value.request.id === request.id).toBe(false)
    expect((await t.reach.get(next.value.request))!.received).toHaveLength(0)
  })
})

describe('8. settings are checked at the start', () => {
  it('a time without its zero is read, and a bad one throws', async () => {
    const t = app({ quiet: { start: '21:00', end: '8:00' } })
    await t.agree()
    t.time.now = Date.UTC(2027, 0, 13, 8) // 03:00 in New York
    expect(await t.send(question)).toMatchObject({ state: 'approved', nextAt: Date.UTC(2027, 0, 13, 13) })
    for (const quiet of [{ start: '9pm', end: '08:00' }, { start: '21:00', end: '25:00' }, { start: '08:00', end: '8:00' }]) expect(() => app({ quiet })).toThrow('quiet')
  })
})

describe('9. reads stay right as data grows', () => {
  it('the newest held item is there after 600 older ones', async () => {
    const t = app()
    for (let turn = 0; turn < 600; turn++) await t.reach.receive(text('+15550001111', `hello ${turn}`, { at: NOON + turn }))
    expect((await t.reach.held('ws_a'))[0]!.text).toBe('hello 599')
  })
})

describe('10. personal data', () => {
  it('is in no event and no number', async () => {
    const t = app()
    await t.send(question).catch(() => null)
    await t.agree()
    t.outcome.next = () => ({ state: 'failed', reason: 'Dana Ruiz at +12025550142 is unknown' })
    await t.send(question)
    t.time.now = Date.UTC(2027, 0, 13, 4)
    await t.send(question)
    const said = JSON.stringify([t.events, await t.reach.report({ workspaceId: 'ws_a' })])
    for (const secret of ['Dana', 'Ruiz', '2025550142', 'example.com']) expect(said).not.toContain(secret)
  })

  it('a file name cannot make a key nobody can sign, and a blocked file is not kept', async () => {
    const t = app()
    await t.send()
    await t.submit(t.url(), { 'ask-return': ['2025 return..pdf', PDF] })
    for (const key of t.files.keys()) expect(await signObjectUrl({ key, exp: 2_000_000_000, secret: 'a secret of enough length for the signer' })).toBeTruthy()
    const unsafe = app({ scan: async () => 'blocked' })
    await unsafe.send()
    await unsafe.submit(unsafe.url(), { 'ask-return': ['a.pdf', PDF] })
    expect(unsafe.files.size).toBe(0)
  })
})
