// Faults that reviewers reproduced against the first version, one group for each cause.
import { describe, expect, it } from 'vitest'
import { signObjectUrl } from '../object-store'
import { asksToStop, createLineSender, createReach, isAutomaticMail, reachReport, type InboundReach, type ReachAsk, type ReachChannel, type ReachLine, type ReachOutcome } from './index'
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
    expect(await t.held()).toMatchObject([{ text: 'STOP' }])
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
    for (let turn = 0; turn < 250; turn++) await t.reach.allow({ workspaceId: 'ws_a', personId: 'p_dana', channel: 'sms', address: PHONE, wording: `Text me. ${turn}`, source: 'form', at: t.time.now, confirmed: true })
    await t.send(question)
    await t.reach.receive(text(PHONE, 'STOP'))
    expect(await cannotReach(t)).toContain('asked for no more messages')
  })

  it.each([['+525512345678', '+5215512345678'], ['+541123456789', '+5491123456789'], ['+551187654321', '+5511987654321']])('from a phone saved as %s, whose texts arrive with one more digit', async (saved, from) => {
    const t = app(), person = { ...dana, addresses: { sms: saved } }
    await t.reach.allow({ workspaceId: 'ws_a', personId: 'p_dana', channel: 'sms', address: saved, wording: 'Text me.', source: 'form', at: t.time.now, confirmed: true })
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

  it.each([['the approval and the first message', 0], ['the first message and a reminder', 1]])('saved between %s, with two workers about to send', async (_, already) => {
    const t = app(), other = createReach(t.options)
    await t.agree()
    await t.send(already ? question : { ...question, notBefore: NOON + HOUR })
    expect(t.texts).toHaveLength(already)
    t.time.now += already ? 3 * DAY : HOUR
    // Both have looked and found no stop. Before either claims the message, the stop is saved, and held before it closes the request.
    const batch = t.d1.batch.bind(t.d1)
    let looking = 2, stopping: Promise<boolean> | undefined, sent: Promise<unknown> | undefined, go: (() => void) | undefined
    const saved = new Promise<void>((resolve) => { go = resolve })
    t.d1.batch = async (statements) => {
      if (looking > 0) {
        if (--looking === 0) stopping = t.reach.stop({ workspaceId: 'ws_a', channel: 'sms', address: PHONE, source: 'desk' })
        await saved
      } else if (go) {
        const done = await batch(statements)
        go()
        go = undefined
        await sent
        return done
      }
      return batch(statements)
    }
    await (sent = Promise.all([t.reach.tick(), other.tick()]))
    expect(await stopping).toBe(true)
    expect(t.texts).toHaveLength(already)
  })

  it('is told to the phone line too, again when the line does not answer', async () => {
    const told: string[] = []
    const t = app({ senders: { sms: { send: async () => ({ state: 'sent', providerId: 'x' }), stop: async (address) => { told.push(address); if (told.length === 1) throw new Error('line is down') } } } })
    await t.agree()
    await t.send(question)
    await t.reach.receive(text(PHONE, 'STOP'))
    t.time.now += HOUR
    await t.reach.tick()
    expect(told).toEqual([PHONE, PHONE])
    expect(t.notices).toMatchObject([{ why: 'stopped', stop: { channel: 'sms', address: PHONE } }])
  })

  it('told again after a fault, names only what is still stopped, and asks no line twice', async () => {
    const told: string[] = [], down = new Set(['sms', 'app']), line = (name: string) => ({ send: async () => ({ state: 'sent' as const, providerId: 'x' }), stop: async () => { told.push(name); if (down.has(name)) throw new Error(`${name} is down`) } })
    const t = app({ senders: { sms: line('sms'), whatsapp: line('whatsapp') } }), notify = t.options.notify
    t.options.notify = async (notice) => { if (down.has('app')) throw new Error('chat is down'); return notify(notice) }
    const agree = async () => expect(await t.reach.allow({ workspaceId: 'ws_a', personId: 'p_dana', channel: 'sms', address: PHONE, wording: 'Text me.', source: 'form', at: t.time.now, confirmed: true })).toMatchObject({ succeeded: true })
    await agree()
    await t.reach.stop({ workspaceId: 'ws_a', channel: 'sms', address: PHONE, source: 'desk' })
    // One line that is down does not keep the stop from the next.
    expect(told).toEqual(['sms', 'whatsapp'])
    t.time.now += 5 * 60_000
    await t.reach.tick()
    expect(told).toEqual(['sms', 'whatsapp', 'sms'])
    await agree()
    down.clear()
    t.time.now += HOUR
    await t.reach.tick()
    expect(told).toEqual(['sms', 'whatsapp', 'sms'])
    expect(t.notices).toMatchObject([{ why: 'stopped', stop: { channel: 'whatsapp', address: PHONE, channels: ['whatsapp', 'imessage', 'call'] }, text: `${PHONE} asked for no more messages by WhatsApp, iMessage and phone.` }])
  })

  it('from an email address they have agreed to again is never told as a stop of their email', async () => {
    for (const again of [['email'], ['email', 'imessage']] as const) {
      let down = true
      const t = app(), notify = t.options.notify, address = 'dana@example.com'
      t.options.notify = async (notice) => { if (down) throw new Error('chat is down'); return notify(notice) }
      await t.reach.stop({ workspaceId: 'ws_a', channel: 'email', address, source: 'desk' })
      t.time.now += HOUR
      for (const channel of again) expect(await t.reach.allow({ workspaceId: 'ws_a', personId: 'p_dana', channel, address, wording: 'Write to me.', source: 'form', at: t.time.now })).toMatchObject({ succeeded: true })
      down = false
      expect((await t.reach.tick()).errors).toEqual([])
      t.time.now += DAY
      await t.reach.tick()
      expect(t.notices.map(({ stop, text }) => [stop!.channel, stop!.channels, text])).toEqual(again.length === 2 ? [] : [['imessage', ['imessage'], `${address} asked for no more messages by iMessage.`]])
    }
  })

  it('keeps what else they wrote for a person', async () => {
    const t = app(), request = await t.send({ asks: [status] })
    expect((await t.reach.receive(mail(request.id, 'Stop\n\nI already gave all of this to your office in March.'))).outcome).toBe('stopped')
    expect(await cannotReach(t, 'email')).toContain('asked for no more messages')
    expect((await t.held())[0]!.text).toContain('office in March')
  })

  it('cannot hide in the options of a choice', async () => {
    const t = app()
    expect(await t.reach.draft({ ...ask, asks: [{ id: 'visit', kind: 'choice', label: 'The visit?', options: ['Keep it', 'Cancel'] }] }, 'u_ana')).toMatchObject({ succeeded: false, error: expect.stringContaining('“Cancel”') })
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
    expect((await t.held()).map((item) => item.text)).toEqual(['Single, I made a mistake'])
  })

  it('nor does a correction while something else is still asked', async () => {
    const t = app()
    await t.send({ asks: [status, ask.asks[0]!] })
    const url = t.url()
    await t.submit(url, { 'ask-status': 'Married' }, 'form-1')
    await t.submit(url, { 'ask-status': 'Single, I made a mistake', note: 'see above' }, 'form-2')
    expect((await t.held()).map((item) => item.text)).toContain('Single, I made a mistake')
    // The same form sent again after the words in it changed.
    await t.submit(url, { 'ask-status': 'Widowed' }, 'form-2')
    expect((await t.held()).map((item) => item.text)).toContain('Widowed')
  })

  it.each([
    'On Tue, Jan 12, 2027 at 9:00 AM Harbor Tax <ask@app.example> wrote:\n> Single or married?\nMarried since June',
    '> Single or married?\n\nMarried since June\n\n> Anything else?\nMoved to Elm St',
    'See below\n\nOn Tue, Jan 12, 2027 Harbor Tax wrote:\n> Single or married?\nMarried since June',
  ])('words under or between quoted lines are kept whole for a person: %s', async (words) => {
    const t = app(), request = await t.send({ asks: [status] })
    expect((await t.reach.receive(mail(request.id, words))).outcome).toBe('held')
    expect((await t.held())[0]!.text).toContain('Married since June')
    expect(t.answers).toHaveLength(0)
  })

  it('an email with no readable words still reaches a person', async () => {
    const t = app(), request = await t.send({ asks: [status] })
    await t.reach.receive(mail(request.id, undefined))
    expect(await t.held()).toHaveLength(1)
  })

  it('a photo that comes after the request ended can still be filed, and the app gets it', async () => {
    const t = app()
    await t.agree()
    const request = await t.send({ ...question, asks: [{ id: 'id', kind: 'file', label: 'Photo of your ID' }] })
    await t.reach.receive(text(PHONE, '', { files: [{ name: '1.png', bytes: PNG }] }))
    await t.reach.receive(text(PHONE, '', { files: [{ name: '2.png', bytes: PNG }], at: NOON + HOUR + 2_000 }))
    const [late] = await t.held()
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
    const [held] = await t.held()
    expect(await t.reach.file(held!, 'u_ana', { askId: 'status' })).toMatchObject({ succeeded: true })
  })

  it('a reply after the end stays with its request, and what it quotes does not keep the private link', async () => {
    const t = app(), request = await t.send({ asks: [status] }), url = t.url()
    t.time.now += 15 * DAY
    await t.reach.tick()
    await t.reach.receive(mail(request.id, `See below\n> ${url}\nMarried`, { at: t.time.now }))
    const [item] = await t.held()
    expect(item).toMatchObject({ requestId: request.id, reason: 'It came after this request had ended.' })
    expect(item!.text).not.toContain(url.split('/').at(-1)!)
    expect(await t.reach.file(item!, 'u_ana', { text: 'Married' })).toMatchObject({ succeeded: true })
    expect(t.answers).toMatchObject([{ request: { complete: true }, received: [{ text: 'Married' }] }])
  })
})

describe('3. not every reply is an answer', () => {
  it('a yes that answers a question is not swallowed as consent', async () => {
    const asked = { channel: 'sms' as const, asks: [{ id: 'cover', kind: 'choice' as const, label: 'Does it cover your crew?', options: ['Yes', 'No'] }] }
    const t = app({ consent: { sms: 'agreed' } })
    await t.reach.allow({ workspaceId: 'ws_a', personId: 'p_dana', channel: 'sms', address: PHONE, wording: 'Text me.', source: 'form', at: t.time.now })
    await t.send(asked)
    expect((await t.reach.receive(text(PHONE, 'Yes'))).outcome).toBe('filed')
    expect(t.answers[0]!.received).toMatchObject([{ askId: 'cover', text: 'Yes' }])
  })

  it('a yes that both confirms the phone and answers does both', async () => {
    const t = app()
    await t.agree()
    await t.send({ ...question, asks: [{ id: 'cover', kind: 'choice', label: 'Does it cover your crew?', options: ['Yes', 'No'] }] })
    await t.reach.allow({ workspaceId: 'ws_a', personId: 'p_lee', channel: 'sms', address: PHONE, wording: 'Text me.', source: 'form', at: t.time.now })
    expect((await t.reach.receive(text(PHONE, 'Yes'))).outcome).toBe('filed')
    expect(await cannotReach(t, 'sms', { ...dana, id: 'p_lee' })).toBeUndefined()
  })

  it('an automatic reply closes nothing and does not quiet the reminders', async () => {
    const t = app(), request = await t.send({ asks: [status], remind: { days: [3] } })
    await t.reach.receive(mail(request.id, 'I am out of the office until Monday.', { automatic: true }))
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

  it('a signature picture alone waits for a person, and a real photo in the message still answers', async () => {
    const t = app(), request = await t.send()
    await t.reach.receive(mail(request.id, '', { files: [{ name: 'image001.png', bytes: PNG, inline: true }] }))
    expect(t.answers).toHaveLength(0)
    expect((await t.held())[0]!.reason).toContain('signature')
    const photo = new Uint8Array(300_000)
    photo.set(PNG)
    expect((await t.reach.receive(mail(request.id, 'Here it is', { files: [{ name: 'IMG_1.png', bytes: photo, inline: true }] }))).outcome).toBe('filed')
  })

  it('knows a machine by its headers, and tells nobody about it', async () => {
    for (const headers of [{ 'Auto-Submitted': 'auto-replied' }, { 'X-Autoreply': 'yes' }, { 'Return-Path': '<>' }] as Record<string, string>[]) expect(isAutomaticMail(headers), JSON.stringify(headers)).toBe(true)
    for (const headers of [{ 'Auto-Submitted': 'no' }, { Precedence: 'list' }, {}] as Record<string, string>[]) expect(isAutomaticMail(headers), JSON.stringify(headers)).toBe(false)
    const t = app(), request = await t.send({ asks: [status] })
    expect((await t.reach.receive(mail(request.id, 'Out until Monday.', { automatic: true }))).outcome).toBe('automatic')
    expect(t.notices).toHaveLength(0)
    expect((await t.reach.get(request))!.received).toMatchObject([{ state: 'dismissed', text: 'Out until Monday.' }])
  })
})

describe('4. half an answer reaches the app', () => {
  const two = { asks: [status, ask.asks[0]!] }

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
    expect(await t.held()).toMatchObject([{ text: 'I do not have the W-2' }])
    t.time.now += 8 * DAY
    await t.reach.tick()
    expect(t.mail).toHaveLength(1)
  })

  it('“I don’t have this” on the page ends the wait and hands over the rest', async () => {
    const t = app()
    await t.send(two)
    const { html } = await t.submit(t.url(), { 'ask-status': 'Married', 'none-return': '1' })
    expect(html).toContain('knows you do not have the rest')
    expect(t.answers).toMatchObject([{ request: { complete: false } }])
    expect(t.answers[0]!.received).toMatchObject([{ askId: 'return', declined: true }, { askId: 'status', text: 'Married' }])
  })

  it('closing hands over what there is', async () => {
    const t = app(), request = await t.send(two)
    await t.submit(t.url(), { 'ask-status': 'Married' })
    expect(await t.reach.close(request, 'u_ben')).toMatchObject({ succeeded: true })
    expect(t.answers).toMatchObject([{ request: { id: request.id, complete: false }, received: [{ text: 'Married' }] }])
    expect((await t.state(request)).state).toBe('done')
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

  it('a dismissed item is gone from the list, and reminders go on', async () => {
    const t = app()
    await t.send({ remind: { days: [3] } })
    await t.submit(t.url(), { note: 'Which year?' })
    const [item] = await t.held()
    expect(await t.reach.dismiss(item!, 'u_ben')).toMatchObject({ succeeded: true })
    expect(await t.reach.dismiss(item!, 'u_ben')).toMatchObject({ succeeded: false, code: 'closed' })
    expect(await t.held()).toHaveLength(0)
    t.time.now += 3 * DAY
    await t.reach.tick()
    expect(t.mail).toHaveLength(2)
    await t.reach.receive(text('+15550001111', 'thanks'))
    const [stray] = await t.held()
    expect(await t.reach.dismiss(stray!, 'u_ben')).toMatchObject({ succeeded: true })
    expect(await t.held()).toHaveLength(0)
  })

  it('a notice that fails is tried again, then reported and left', async () => {
    let tries = 0
    const errors: string[] = [], t = app({ notify: async () => { tries++; throw new Error('chat is down') } })
    await t.send()
    await t.submit(t.url(), { note: 'Which year?' })
    for (let hour = 0; hour < 24 * 10; hour++) { t.time.now += HOUR; errors.push(...(await t.reach.tick()).errors) }
    expect(tries).toBe(6)
    expect(errors.at(-1)).toContain('given up')
  })

  it('what got stuck can be started again', async () => {
    let down = true
    const t = app({ onAnswer: async () => { if (down) throw new Error('drive is down') } }), request = await t.send()
    await t.submit(t.url(), { 'ask-return': ['a.pdf', PDF] })
    for (let day = 0; day < 9; day++) { t.time.now += DAY; await t.reach.tick() }
    down = false
    expect(await t.reach.takeOver(request, 'u_ben')).toMatchObject({ succeeded: true, value: { state: 'done', filer: 'u_ben' } })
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

  it('a report that comes before the sender returns is kept, by key and without a company', async () => {
    const t = app({ senders: { sms: { send: async ({ key, request }) => {
      expect(await t.reach.settle({ id: request.id }, { key, state: 'delivered' })).toMatchObject({ succeeded: true })
      return { state: 'sent', providerId: 'late' }
    } } } })
    await t.agree()
    expect((await t.send(question))).toMatchObject({ state: 'delivered', messages: [{ state: 'delivered', providerId: 'late' }] })
  })

  it('a person who does not say which of two messages failed is asked to', async () => {
    const t = app()
    await t.agree()
    const request = await t.send({ ...question, remind: { days: [3] } })
    t.time.now += 3 * DAY
    await t.reach.tick()
    expect(await t.reach.settle(request, { state: 'failed' }, 'u_ana')).toMatchObject({ succeeded: false, code: 'invalid' })
    expect(await t.reach.settle(request, { state: 'failed', key: `${request.id}-1` }, 'u_ana')).toMatchObject({ succeeded: true, value: { state: 'sent' } })
  })

  it('opening the page settles an unknown result, so reminders go on', async () => {
    const t = app({ senders: { email: { send: async ({ url, reminder }) => { urls.push(url); if (!reminder) throw new Error('socket closed'); return { state: 'sent', providerId: 'r' } } } } }), urls: string[] = []
    const request = await t.send({ remind: { days: [3] } })
    expect(request).toMatchObject({ state: 'uncertain', remindAt: null })
    await t.visit(urls[0]!)
    t.time.now += 3 * DAY
    await t.reach.tick()
    expect(urls).toHaveLength(2)
  })

  it('an approved template travels with its words and the link', async () => {
    const sent: unknown[] = [], receipt = { message: { id: 'hub_1', status: 'replied' } }
    const lines: ReachLine = { send: async (_line, input) => { sent.push(input); return receipt }, sentMessage: async () => receipt }
    const t = app({ senders: { whatsapp: createLineSender({ lines, lineId: 'line_1', member: async () => 'member_1' }) } })
    await t.agree('ws_a', 'p_dana', 'whatsapp')
    const template = { name: 'ask_v1', language: 'en', parameters: [{ name: 'link', value: '{link}' }] }, request = await t.send({ ...question, channel: 'whatsapp', words: 'We need one thing: {link}', template })
    expect(sent).toMatchObject([{ template: { name: 'ask_v1', parameters: [{ value: expect.stringContaining('https://app.example/r/') }] } }])
    t.sqlite.prepare(`UPDATE reach_request SET record = json_set(record, '$.template.name', 'other', '$.state', 'approved', '$.retryAt', 1), next_at = 1 WHERE id = ?`).run(request.id)
    await t.reach.tick()
    expect(sent).toHaveLength(1)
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
    expect((await t.state(draft)).links.length).toBeLessThan(34)
  })
})

describe('8. settings are checked at the start', () => {
  it('a time without its zero is read, and a bad one throws', async () => {
    const t = app({ quiet: { start: '21:00', end: '8:00' } })
    await t.agree()
    t.time.now = Date.UTC(2027, 0, 13, 8) // 03:00 in New York
    expect(await t.send(question)).toMatchObject({ state: 'approved', retryAt: Date.UTC(2027, 0, 13, 13) })
    for (const quiet of [{ start: '9pm', end: '08:00' }, { start: '21:00', end: '25:00' }, { start: '08:00', end: '8:00' }]) expect(() => app({ quiet })).toThrow('quiet')
  })
})

describe('9. reads stay right as data grows', () => {
  it('the newest held item comes first, however many are older', async () => {
    const t = app()
    for (let turn = 0; turn < 120; turn++) await t.reach.receive(text('+15550001111', `hello ${turn}`, { at: NOON + turn }))
    expect((await t.held())[0]!.text).toBe('hello 119')
  })

  it('goes through all of them in pages', async () => {
    const t = app(), seen: string[] = []
    for (let turn = 0; turn < 25; turn++) await t.reach.receive(text('+15550001111', `hello ${turn}`))
    for (let page = await t.held({ limit: 10 }); page.length; page = await t.held({ limit: 10, before: page.at(-1)! })) seen.push(...page.map((item) => item.id))
    expect(new Set(seen).size).toBe(25)
    for (let turn = 0; turn < 5; turn++) await t.ask({ record: { client: `c_${turn}` } })
    const [newest] = await t.reach.list({ workspaceId: 'ws_a', limit: 1 })
    expect(await t.reach.list({ workspaceId: 'ws_a', before: newest! })).toHaveLength(4)
  })

  it('finds one request’s steps and one record’s requests by key, however large the company', async () => {
    const t = app(), request = await t.send(), plans: string[] = [], prepare = t.d1.prepare.bind(t.d1)
    t.d1.prepare = (sql) => {
      if (/^SELECT/.test(sql)) plans.push((t.sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array(sql.split('?').length - 1).fill(1)) as { detail: string }[]).map((row) => row.detail).join('; '))
      return prepare(sql)
    }
    await t.reach.get(request)
    await t.reach.list({ workspaceId: 'ws_a', record: { client: 'c_12' } })
    await t.held()
    for (const plan of plans) expect(plan).toMatch(/SEARCH/)
    expect(plans.join('\n')).not.toMatch(/reach_event_workspace|reach_request_workspace/)
  })

  it('a report says when it left older steps out', async () => {
    const t = app()
    await t.send()
    const events = [...t.events].reverse()
    expect(reachReport(events)).toMatchObject({ partial: false, drafted: 1 })
    expect(reachReport(events, 2)).toMatchObject({ partial: true, drafted: 0 })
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

  it('goes with its request in one call, and a stop stays', async () => {
    const t = app(), request = await t.send()
    await t.submit(t.url(), { 'ask-return': ['a.pdf', PDF], note: 'for Dana' })
    await t.visit(`${t.url()}?stop=1`, { method: 'POST' })
    expect(t.files.size).toBe(1)
    expect(await t.reach.erase({ workspaceId: 'ws_b', id: request.id })).toMatchObject({ succeeded: false })
    expect(await t.reach.erase(request)).toMatchObject({ succeeded: true })
    expect(t.files.size).toBe(0)
    for (const table of ['reach_request', 'reach_record', 'reach_event', 'reach_received', 'reach_address']) expect(t.sqlite.prepare(`SELECT * FROM ${table}`).all(), table).toHaveLength(0)
    expect(await cannotReach(t, 'email')).toContain('asked for no more messages')
  })

  it('an email can carry only so much', async () => {
    const t = app({ maxBytes: 100 }), request = await t.send()
    const big = new Uint8Array(200)
    big.set(PDF)
    expect((await t.reach.receive(mail(request.id, '', { files: [{ name: 'a.pdf', bytes: big }] }))).refused).toMatchObject([{ name: 'a.pdf', reason: expect.stringContaining('too large') }])
    expect(t.files.size).toBe(0)
  })
})

describe('11. nothing is said to be saved, or answered, when it was not', () => {
  const broken: [string, Uint8Array] = ['return.pdf', new Uint8Array()]

  it.each(['expired', 'cancelled', 'answered'] as const)('a refused file on a request that is %s', async (state) => {
    const t = app(), request = await t.send(), url = t.url()
    if (state === 'answered') await t.submit(url, { 'ask-return': ['a.pdf', PDF] })
    if (state === 'cancelled') await t.reach.close(request, 'u_ana')
    if (state === 'expired') { t.time.now += 15 * DAY; await t.reach.tick() }
    const { html } = await t.submit(url, { 'ask-return': broken }, 'form-9')
    expect(html).not.toMatch(/Saved|look at what you just sent/)
    expect(html).toMatch(/did not arrive|Not saved/)
  })

  it('two different answers at the same moment are both shown to a person', async () => {
    const t = app(), other = createReach(t.options), request = await t.send({ asks: [status, ask.asks[0]!] })
    await Promise.all([t.reach.receive(mail(request.id, 'Married')), other.receive(mail(request.id, 'Single since May'))])
    const { received } = (await t.reach.get(request))!
    expect(received.map((item) => item.state).sort()).toEqual(['filed', 'held'])
    expect(received.find((item) => item.state === 'held')).toMatchObject({ askId: 'status', reason: 'This was already answered.' })
    expect(t.notices.map((notice) => notice.why)).toEqual(['held'])
  })

  it('a note counts as part of the answer only when it came with the last of it', async () => {
    const t = app()
    await t.send({ asks: [status, ask.asks[0]!] })
    const url = t.url()
    await t.submit(url, { 'ask-status': 'Married', note: 'since June' })
    expect(await t.held()).toMatchObject([{ text: 'since June', askId: null }])
  })
})

describe('12. erase leaves nothing but a stop', () => {
  it('a stop still waiting to be told is told', async () => {
    const told: string[] = []
    let down = true
    const t = app({ notify: async (notice) => { if (down) throw new Error('chat is down'); told.push(notice.why) } }), request = await t.send()
    await t.reach.receive(mail(request.id, 'STOP'))
    down = false
    await t.reach.erase(request)
    t.time.now += HOUR
    await t.reach.tick()
    expect(told).toEqual(['stopped'])
  })

  it('a file that arrives during it is not left behind, and an item that is dismissed meanwhile does not come back', async () => {
    const t = app(), request = await t.send(), objects = { ...t.options.objects, put: async (...given: Parameters<typeof t.options.objects.put>) => { await t.options.objects.put(...given); await t.reach.erase(request) } }
    const slow = createReach({ ...t.options, objects }), arriving = mail(request.id, '', { files: [{ name: 'a.pdf', bytes: PDF }] })
    await slow.receive(arriving).catch(() => null)
    expect(t.files.size).toBe(0)
    await t.reach.receive(text('+15550001111', 'hello'))
    const [item] = await t.held(), batch = t.d1.batch.bind(t.d1)
    t.d1.batch = async (statements) => { t.d1.batch = batch; await t.reach.erase(item!); return batch(statements) }
    expect(await t.reach.dismiss(item!, 'u_ana')).toMatchObject({ succeeded: false })
    expect(t.sqlite.prepare('SELECT * FROM reach_received').all()).toHaveLength(0)
  })

  it('two deliveries of one message at once keep one file, and it can be read', async () => {
    for (let turn = 0; turn < 5; turn++) {
      const t = app(), other = createReach(t.options), request = await t.send(), arriving = mail(request.id, '', { files: [{ name: 'a.pdf', bytes: PDF }] })
      const both = await Promise.all([t.reach.receive(arriving), other.receive(arriving), t.reach.receive(arriving)])
      expect(both.map((receipt) => receipt.outcome).sort()).toEqual(['duplicate', 'duplicate', 'filed'])
      expect(t.files.size).toBe(1)
      expect(await t.reach.read((await t.reach.get(request))!.received[0]!.file!)).toEqual(PDF)
    }
  })
})

describe('13. many at once', () => {
  it('a burst of photos loses none, and they stay in the order they were sent', async () => {
    const t = app()
    await t.agree()
    const request = await t.send({ ...question, asks: [{ id: 'photos', kind: 'file', label: 'Photos of the site' }, status] }), workers = [t.reach, createReach(t.options), createReach(t.options)]
    // Each worker is a little slow, as a database across a network is.
    const batch = t.d1.batch.bind(t.d1)
    t.d1.batch = async (statements) => { await new Promise((done) => setTimeout(done, 2)); return batch(statements) }
    const sent = await Promise.allSettled(Array.from({ length: 20 }, (_, index) => workers[index % 3]!.receive(text(PHONE, '', { at: NOON + HOUR + index, files: [{ name: `${index}.png`, bytes: PNG }] }))))
    expect(sent.filter((one) => one.status === 'rejected')).toHaveLength(0)
    expect((await t.reach.get(request))!.received.map((item) => item.file!.name)).toEqual(Array.from({ length: 20 }, (_, index) => `${index}.png`))
  }, 30_000)

  it('the files of one message have ids in their order', async () => {
    const t = app(), request = await t.send()
    await t.reach.receive(mail(request.id, '', { files: Array.from({ length: 12 }, (_, index) => ({ name: `${index}.pdf`, bytes: PDF })) }))
    const { received } = (await t.reach.get(request))!
    expect(received.map((item) => item.file!.name)).toEqual(Array.from({ length: 12 }, (_, index) => `${index}.pdf`))
    expect(received.map((item) => item.id)).toEqual(received.map((item) => item.id).sort())
  })

  it('a request has room for five hundred links and says so', async () => {
    const t = app(), request = await t.send()
    t.sqlite.prepare(`UPDATE reach_request SET record = json_set(record, '$.links', json(?))`).run(JSON.stringify(Array.from({ length: 499 }, (_, index) => `${index}`)))
    expect(await t.reach.link(request)).toMatchObject({ succeeded: true })
    expect(await t.reach.link(request)).toMatchObject({ succeeded: false, code: 'closed' })
  })
})

describe('14. numbers and lists', () => {
  it('times are of the first message, not of a reminder', async () => {
    const t = app()
    await t.agree()
    const request = await t.send({ ...question, remind: { days: [3] } })
    t.time.now += 3 * DAY
    await t.reach.tick()
    await t.reach.settle(request, { state: 'delivered', providerId: 't_2' })
    expect((await t.reach.report({ workspaceId: 'ws_a' })).times.deliver).toBeNull()
  })

  it('a message its sender delivers at once counts as sent, and once', async () => {
    const t = app()
    await t.agree()
    t.outcome.next = () => ({ state: 'delivered', providerId: 't_now' })
    await t.send(question)
    expect(await t.reach.report({ workspaceId: 'ws_a' })).toMatchObject({ drafted: 1, sent: 1, times: { deliver: { count: 1 } } })
    t.outcome.next = () => ({ state: 'sent', providerId: 't_later' })
    const later = await t.send({ ...question, record: { client: 'c_13' } })
    await t.reach.settle(later, { state: 'delivered', providerId: 't_later' })
    t.outcome.next = () => ({ state: 'failed', reason: 'unreachable' })
    await t.send({ ...question, record: { client: 'c_14' } })
    expect(await t.reach.report({ workspaceId: 'ws_a' })).toMatchObject({ drafted: 3, sent: 2 })
  })

  it('a message that left before the report begins is not sent again by its delivery', async () => {
    const t = app()
    await t.agree()
    const request = await t.send(question)
    t.time.now += HOUR
    await t.reach.settle(request, { state: 'delivered', providerId: 't_1' })
    expect(await t.reach.report({ workspaceId: 'ws_a', since: t.time.now })).toMatchObject({ drafted: 0, sent: 0 })
    expect(await t.reach.report({ workspaceId: 'ws_a' })).toMatchObject({ drafted: 1, sent: 1 })
  })

  it('a late delivery of the first message is not one of the change that failed', async () => {
    const t = app()
    await t.agree()
    const request = await t.send(question), since = t.time.now += HOUR
    t.outcome.next = () => ({ state: 'failed', reason: 'unreachable', providerId: 't_2' })
    await t.change(request, { words: 'Again: {link}' })
    t.time.now += HOUR
    await t.reach.settle(request, { state: 'delivered', providerId: 't_1' })
    const { events } = (await t.reach.get(request))!
    expect(events.filter((event) => event.type === 'sending' || event.type === 'delivered').map((event) => event.message)).toEqual([`${request.id}-1`, `${request.id}-2`, `${request.id}-1`])
    expect(await t.reach.report({ workspaceId: 'ws_a', since })).toMatchObject({ sent: 0, times: { deliver: null } })
    expect(await t.reach.report({ workspaceId: 'ws_a' })).toMatchObject({ sent: 1, times: { deliver: { count: 1, medianMs: 2 * HOUR } } })
  })

  it('a list by state reads its own index', async () => {
    const t = app()
    const [plan] = t.sqlite.prepare(`EXPLAIN QUERY PLAN SELECT * FROM reach_request WHERE workspace_id = ? AND state = ? ORDER BY created_at DESC, id DESC LIMIT ?`).all('ws_a', 'sent', 10) as { detail: string }[]
    expect(plan!.detail).toMatch(/SEARCH .*state=/)
  })

  it('a company id that could not be part of a file’s key is refused at the draft', async () => {
    for (const workspaceId of ['a/b', '..', '']) expect(await app().reach.draft({ ...ask, workspaceId }, 'u_ana'), workspaceId).toMatchObject({ succeeded: false, code: 'invalid' })
  })
})

describe('15. rules that only two workers can break', () => {
  it('one held item is filed once, even onto two requests', async () => {
    const t = app(), one = await t.send({ asks: [status] }), two = await t.send({ asks: [status] })
    await t.reach.receive(text('+15550001111', 'Married'))
    const [item] = await t.held(), done = await Promise.all([one, two].map((request) => t.reach.file(item!, 'u_ana', { requestId: request.id })))
    expect(done.filter((result) => result.succeeded)).toHaveLength(1)
    expect(t.answers).toHaveLength(1)
  })

  it('one notice is told by one worker', async () => {
    let told = 0
    const t = app({ notify: async () => { told++; if (told === 1) throw new Error('chat is down') } }), other = createReach(t.options)
    await t.send()
    await t.submit(t.url(), { note: 'Which year?' })
    t.time.now += HOUR
    await Promise.all([t.reach.tick(), other.tick()])
    expect(told).toBe(2)
  })

  it('a hand-over still running cannot call a later one done', async () => {
    const waiting: (() => void)[] = [], t = app({ onAnswer: () => new Promise<void>((done) => { waiting.push(done) }), waitUntil: () => {} }), request = await t.send()
    await t.submit(t.url(), { 'ask-return': ['a.pdf', PDF] })
    await t.reach.receive(mail(request.id, 'Also this', { files: [{ name: 'b.pdf', bytes: PDF }] }))
    for (const item of await t.held()) if (item.file) await t.reach.file(item, 'u_ana')
    while (waiting.length < 2) await new Promise((done) => setTimeout(done, 1))
    waiting[0]!()
    await new Promise((done) => setTimeout(done, 20))
    expect((await t.state(request)).state).toBe('answered')
    waiting[1]!()
    await new Promise((done) => setTimeout(done, 20))
    expect((await t.state(request)).state).toBe('done')
  })
})
