// What a person writes back. Only what is certain is filed or stopped; everything else is kept whole and shown to a person.
import { describe, expect, it } from 'vitest'
import type { InboundReach, NewReach, ReachAsk, ReachOptions } from './index'
import { app, dana, DAY, HOUR, NOON, PDF, PNG, question, text } from './test-app'

const PHONE = '+12025550142'
const status: ReachAsk = { id: 'status', kind: 'text', label: 'Single or married?' }
const cover: ReachAsk = { id: 'cover', kind: 'choice', label: 'Does it cover your crew?', options: ['Yes', 'No'] }

/** Sends one ask, gives back `words`, and says what became of it and whether the address can still be written to. */
async function reply(words: string, { channel = 'sms', asks = [status], options, ...more }: { asks?: ReachAsk[]; options?: Partial<ReachOptions> } & Partial<Omit<InboundReach, 'channel'>> & { channel?: 'sms' | 'email' } = {}) {
  const t = app(options)
  await t.agree()
  const request = await t.send({ channel, asks, remind: { days: [3] } }), sent = channel === 'email' ? t.mail[0]![0].text : t.texts[0]!.text
  const receipt = await t.reach.receive({ ...text(channel === 'email' ? 'dana@example.com' : PHONE, words.replaceAll('{sent}', sent.trim()).replaceAll('{>sent}', sent.trim().split('\n').map((line) => `> ${line}`).join('\n')), { channel, ...channel === 'email' && { requestId: request.id, verified: true } }), ...more })
  const received = (await t.reach.get(request))!.received.filter((item) => item.reason !== 'It confirmed their phone.'), before = t.mail.length + t.texts.length
  t.time.now += 4 * DAY
  await t.reach.tick()
  const reminded = t.mail.length + t.texts.length > before
  // A new request to the same address, approved while the reply waits.
  const next = await t.reach.draft({ ...question, channel, asks: [status], workspaceId: 'ws_a', from: 'Harbor Tax', title: 'More', person: dana, record: { client: 'c_99' } } as NewReach, 'u_ana')
  if (next.succeeded) await t.reach.approve(next.value.request, { contentHash: next.value.request.contentHash, by: 'u_ana' })
  return { t, request, receipt, received, reminded, silent: t.mail.length + t.texts.length === before }
}

describe('a stop', () => {
  it.each(['STOP', 'Stop.', 'Stop please', 'S T O P', 'ＳＴＯＰ', 'Unsubscribe', 'Please stop texting me', 'No me escriban más', 'ALTO'])('that is certain stops by itself: %s', async (words) => {
    const { receipt, silent, received } = await reply(words)
    expect(receipt.outcome).toBe('stopped')
    expect(silent).toBe(true)
    // It is on the record as it came, and nobody has to do anything.
    expect(received).toMatchObject([{ text: words, state: 'dismissed' }])
  })

  it.each([
    'Hey there, would you please quit writing to this number, thx', 'I would rather you did not contact me any further', 'This number has to come off whatever list', 'You have the wrong number', 'Married. And no more of these texts',
    'Ya estuvo, no quiero que me manden nada', 'Favor de no llamar', 'arrêtez de m’écrire', 'not interested', 'this is spam', 'Lose my number', 'unsuscribe', 'Married, stop asking',
  ])('that is only possible holds the reply and every message to that address: %s', async (words) => {
    const { t, receipt, received, silent } = await reply(words)
    expect(receipt.outcome).toBe('held')
    expect(received).toMatchObject([{ text: words, state: 'held', mayStop: true, pauses: [{ channel: 'sms', address: PHONE }] }])
    expect(silent).toBe(true)
    expect(t.notices.filter((notice) => notice.why === 'held')).toHaveLength(1)
  })

  it.each(['STPO', '退订', 'stahp', 'Tama na po', 'Đừng nhắn tin cho tôi nữa', 'sick of these', 'Hartelijk bedankt maar laat maar', '3 times I have told yall'])('in words no list knows cannot be missed, because nothing goes there while anything is unread: %s', async (words) => {
    const { t, request, received, silent } = await reply(words)
    expect(received).toMatchObject([{ text: words, state: 'held' }])
    expect(silent).toBe(true)
    expect(t.answers).toHaveLength(0)
    // Erased unread, it counts as the stop it may have been.
    await t.reach.erase(request)
    t.time.now += DAY
    await t.reach.tick()
    expect(t.texts).toHaveLength(1)
  })

  it('that was possible is settled with one call: it was a stop, it was not, or it was the answer', async () => {
    for (const settle of ['stop', 'dismiss', 'file'] as const) {
      const { t, request, received: [item], silent } = await reply('Married. The bus stop is ours too')
      expect(silent).toBe(true)
      const by = { workspaceId: 'ws_a', by: 'u_ana' }, sent = () => t.texts.length
      expect(await t.reach.act(by, settle === 'file' ? { do: 'file', id: request.id, item: item!.id, askId: 'status', text: 'Married' } : { do: 'dismiss', id: request.id, item: item!.id, stop: settle === 'stop' })).toMatchObject({ succeeded: true })
      const before = sent()
      t.time.now += 2 * HOUR
      await t.reach.tick()
      // What was approved meanwhile goes out by itself, unless they were stopped.
      expect(sent() - before, settle).toBe(settle === 'stop' ? 0 : 1)
      if (settle === 'stop') expect((await t.state(request)).state).toBe('stopped')
      if (settle === 'file') expect(t.answers[0]!.received).toMatchObject([{ text: 'Married', whole: 'Married. The bus stop is ours too' }])
    }
  })

  it('that was possible still counts when its request is erased first', async () => {
    const { t, request } = await reply('Enough of this')
    await t.reach.erase(request)
    t.time.now += DAY
    await t.reach.tick()
    expect(t.texts).toHaveLength(1)
  })

  it('that comes from a second mailbox holds the address the request wrote to, too', async () => {
    const { silent, received } = await reply('kindly cease', { channel: 'email', from: 'dana.home@example.net', verified: false })
    expect(silent).toBe(true)
    expect(received[0]!.pauses).toEqual([{ channel: 'email', address: 'dana.home@example.net' }, { channel: 'email', address: 'dana@example.com' }])
  })

  it('that is possible while a worker is about to send is seen by it', async () => {
    const t = app()
    await t.agree()
    await t.send({ ...question, remind: { days: [3] } })
    t.time.now += 3 * DAY
    const batch = t.d1.batch.bind(t.d1)
    let late = false
    t.d1.batch = async (statements) => {
      if (!late) { late = true; await t.reach.receive(text(PHONE, 'enough already', { at: t.time.now })) }
      return batch(statements)
    }
    await t.reach.tick()
    expect(late).toBe(true)
    expect(t.texts).toHaveLength(1)
  })

  it('that belongs to no request is seen by a worker about to send, too', async () => {
    const t = app(), batch = t.d1.batch.bind(t.d1)
    await t.agree()
    const draft = await t.ask(question)
    let late = false
    t.d1.batch = async (statements) => {
      if (!late && t.sqlite.prepare("SELECT 1 FROM reach_request WHERE state = 'approved'").get()) { late = true; await t.reach.receive(text(PHONE, 'enough already', { at: NOON - 2 * DAY })) }
      return batch(statements)
    }
    await t.reach.approve(draft, { contentHash: draft.contentHash, by: 'u_ana' })
    expect(late).toBe(true)
    expect(await t.reach.held('ws_a')).toMatchObject([{ requestId: null }])
    expect(t.texts).toHaveLength(0)
  })

  it('beside a word that may be the answer keeps the word for a person', async () => {
    for (const words of ['Quit', 'Cancel', 'Baja']) {
      const { receipt, received } = await reply(words)
      expect(receipt.outcome).toBe('stopped')
      expect(received, words).toMatchObject([{ text: words, state: 'held' }])
    }
  })

  it('in a note on the page counts as one anywhere else', async () => {
    const t = app()
    await t.send({ asks: [status], remind: { days: [3] } })
    await t.submit(t.url(), { note: 'Please leave me alone' })
    expect(await t.reach.held('ws_a')).toMatchObject([{ mayStop: true, pauses: [{ channel: 'email', address: 'dana@example.com' }] }])
  })
})

describe('an answer', () => {
  it.each([['Married'], ['married since June 2019'], ['Single'], ['12 Elm St, Apt 4', 'Where do you live?'], ['3/4/2019', 'When did you marry?'], ['$4,200', 'How much was the rent?'], ['2 kids. Dana', 'How many kids do you have?'], ['Since March 2019', 'When did you move?'], ['I rent', 'Do you own or rent?']])('in plain words is filed: %s', async (words, label = status.label) => {
    const { t, received } = await reply(words, { asks: [{ ...status, label }] })
    expect(received).toMatchObject([{ askId: 'status', text: words, state: 'filed' }])
    expect(t.answers).toHaveLength(1)
  })

  it.each([['Y', 'Yes'], ['Sure', 'Yes'], ['nope', 'No'], ['2', 'No'], ['No, thanks', 'No']])('to a yes or no is understood: %s', async (words, option) => {
    expect((await reply(words, { asks: [cover] })).received).toMatchObject([{ askId: 'cover', text: option, state: 'filed' }])
  })

  it.each(['Yes?', '¿No?', 'yes and no', '1 or 2'])('to a yes or no that is not sure is for a person: %s', async (words) => {
    expect((await reply(words, { asks: [cover] })).received).toMatchObject([{ text: words, state: 'held' }])
  })

  it('that also confirms the phone does both, once, however often it is delivered', async () => {
    const t = app(), yes = text(PHONE, 'Sure')
    await t.agree()
    await t.send({ ...question, asks: [cover] })
    await t.reach.allow({ workspaceId: 'ws_a', personId: 'p_lee', channel: 'sms', address: PHONE, wording: 'Text me.', source: 'form' })
    expect((await t.reach.receive(yes)).outcome).toBe('filed')
    expect((await t.reach.receive(yes)).outcome).toBe('duplicate')
    await t.reach.allow({ workspaceId: 'ws_a', personId: 'p_dana', channel: 'sms', address: PHONE, wording: 'Text me.', source: 'form 2' })
    const again = text(PHONE, 'Yes')
    expect((await t.reach.receive(again)).outcome).toBe('confirmed')
    expect((await t.reach.receive(again)).outcome).toBe('duplicate')
    expect(await t.reach.held('ws_a')).toHaveLength(0)
  })

  it.each([['Married to the sea', status.label], ['Single file please', status.label], ['Married 😂', status.label], ['Single and married', status.label], ['Rent is late', 'Do you own or rent?'], ['Both, own and rent', 'Do you own or rent?'], ['Hasta mañana', '¿Mañana o tarde?'], ['Elm St is closed', 'Where do you live?']])('that names what was offered but says something else is held: %s', async (words, label) => {
    expect((await reply(words, { asks: [{ ...status, label }] })).received).toMatchObject([{ text: words, state: 'held' }])
  })

  it('is not filed over a stop written under the signature', async () => {
    for (const asks of [[cover], [status]]) {
      const { received, silent } = await reply(`${asks[0] === cover ? 'Yes' : 'Married'}\n\n-- \nDana Ruiz\nPlease do not email this address again`, { channel: 'email', asks })
      expect(received).toMatchObject([{ state: 'held', mayStop: true }])
      expect(silent).toBe(true)
    }
  })

  it.each(['2025年以后请不要联系我', '是2024年吗？', 'Пишите 1 раз', 'Cheers to 2027!', 'Call me at 5', 'My brother did in 2019', 'Order 2019 shipped', '2 secs', 'in 2 days', '2019 🙃', 'Already told you in 2024'])('with a number in it is not for that alone an answer: %s', async (words) => {
    for (const label of [status.label, 'Which year did you move?']) expect((await reply(words, { asks: [{ ...status, label }] })).received).toMatchObject([{ text: words, state: 'held' }])
    expect((await reply('2019')).received).toMatchObject([{ state: 'held' }])
  })

  it.each([
    'Who is this?', 'which year do you mean', 'ok', 'Thanks!', 'I’ll send it tonight', 'Let me check with my wife', 'not sure', 'Yes', '👍', 'Liked “We need: Your filing status.”', 'Reacted 👍 to “We need”', 'Le encantó “hola”',
    'I’m driving, I’ll get back to you', 'Auto-reply: I am away until Monday', 'Fuera de la oficina', 'Fwd: from my bank, balance 400', 'estoy manejando', 'Замужем', 'Thank you!! Have a great weekend', 'Missed voice call', 'Married or single', 'Not married', 'Casada desde junio',
    'Your message could not be delivered. Error 2106', 'Call me at 5', 'Is it 2024', 'Dana is in hospital, this is her brother',
  ])('is not what this is, so a person looks and no reminder goes: %s', async (words) => {
    const { t, received, reminded } = await reply(words)
    expect(received).toMatchObject([{ text: words, state: 'held' }])
    expect(t.answers).toHaveLength(0)
    expect(reminded).toBe(false)
  })
})

describe('an email', () => {
  const heads = [
    'On Tue, Jan 12, 2027 at 12:00 PM Books Agent <\nask@app.example> wrote:\n\n{>sent}', '    On Tuesday, January 12, 2027, 12:00 PM, Harbor Tax <ask@app.example> wrote:\n \n {sent}', '> On Jan 12, 2027, at 12:00, Harbor Tax <ask@app.example> wrote:\n> \n{>sent}',
    '________________________________\nFrom: Harbor Tax <ask@app.example>\nSent: Tuesday, January 12, 2027 12:00 PM\nTo: Dana <dana@example.com>\nSubject: Harbor Tax\n\n{sent}', '-----Mensaje original-----\nDe: Harbor Tax\nEnviado: martes\nPara: Dana\nAsunto: Harbor Tax\n\n{sent}',
    'Am Di., 12. Jan. 2027 um 12:00 Uhr schrieb Harbor Tax <ask@app.example>:\n\n{>sent}',
  ]
  it.each(heads)('above an unchanged quote is the answer, and the whole of it is kept: %s', async (head) => {
    const { received } = await reply(`Married\n\nDana\n\n${head}`, { channel: 'email' })
    expect(received).toMatchObject([{ askId: 'status', state: 'filed', text: 'Married\n\nDana' }])
    expect(received[0]!.whole).toContain('Harbor Tax')
  })

  it.each(heads)('with words anywhere in or under the quote is for a person, whole: %s', async (head) => {
    for (const words of [`See below\n\n${head}\nMarried since June`, `${head}\n\nMarried since June`, `Here it is\n\n${head.replace(/\{>?sent\}/, 'From: the bank\nMarried since June')}`]) {
      const { t, received } = await reply(words, { channel: 'email' })
      expect(received).toMatchObject([{ state: 'held', text: expect.stringContaining('Married since June') }])
      expect(t.answers).toHaveLength(0)
    }
  })

  it.each(heads)('with a stop typed inside the quote is not missed: %s', async (head) => {
    expect((await reply(`${head}\nplease take me off this`, { channel: 'email' })).silent).toBe(true)
  })

  it('never keeps the private link, however a mail program rewrote it', async () => {
    const t = app(), request = await t.send({ asks: [status] }), url = t.url(), token = url.split('/').at(-1)!, secret = token.slice(20)
    const forms = [
      `https://nam02.safelinks.protection.outlook.com/?url=${encodeURIComponent(url)}&data=05`, `https://nam02.safelinks.protection.outlook.com/?url=${encodeURIComponent(url).toLowerCase().replace(token.toLowerCase(), token)}`, `https://urldefense.com/v3/__${url}__;!!abc$`,
      `https://urldefense.proofpoint.com/v2/url?u=${url.replaceAll('-', '-2D').replaceAll('_', '-5F').replaceAll(':', '-3A').replaceAll('/', '_')}&d=x`, `https://eu.protection.sophos.com?d=app.example&u=${btoa(url)}&i=1`,
      encodeURIComponent(encodeURIComponent(url)), `<${url}>`, `${url.slice(0, -30)}=\n${url.slice(-30)}`, `${url}?stop=1`,
    ]
    for (const [index, form] of forms.entries()) {
      await t.reach.receive({ ...text('dana@example.com', `Is this it ${form}\nMarried?`, { channel: 'email', requestId: request.id, verified: true }), at: NOON + index })
      const kept = JSON.stringify(t.sqlite.prepare('SELECT * FROM reach_received').all())
      for (const part of [secret, secret.slice(0, 12), secret.slice(-12), btoa(url).slice(20, 60)]) expect(kept, form).not.toContain(part)
      expect((await t.reach.held('ws_a'))[0]!.text).toMatch(/Married\?$/)
    }
  })

  it('as long as a book is kept to its last word', async () => {
    const { t, received } = await reply(`${'word '.repeat(60_000)}the end`, { channel: 'email' })
    const file = received.find((item) => item.file)!.file!
    expect(new TextDecoder().decode((await t.reach.read(file))!)).toMatch(/the end$/)
    expect(received.some((item) => item.state === 'filed')).toBe(false)
  })
})

describe('pictures in an email', () => {
  const picture = (size: number) => { const bytes = new Uint8Array(size); bytes.set(PNG); return bytes }
  const wanted: ReachAsk = { id: 'photo', kind: 'file', label: 'A photo of the certificate' }
  it('that the mail program marked as part of the message are never an answer by themselves, unless they are too large for a logo', async () => {
    for (const [size, state] of [[200, 'dismissed'], [60_000, 'held'], [400_000, 'filed']] as const) {
      const { received } = await reply('Dana Ruiz, Ruiz Bakery', { channel: 'email', asks: [wanted], files: [{ name: 'image001.png', bytes: picture(size), inline: true }] })
      expect(received.find((item) => item.file), String(size)).toMatchObject({ state, file: { name: 'image001.png' } })
    }
  })
})

describe('a reply that could be about two requests', () => {
  it('pauses the reminders of both until a person says which', async () => {
    const t = app()
    await t.agree()
    for (const client of ['c_1', 'c_2']) await t.send({ ...question, record: { client }, remind: { days: [3, 6] } })
    const { received: [item] } = await t.reach.receive(text(PHONE, 'Married'))
    t.time.now = NOON + 3 * DAY
    await t.reach.tick()
    expect(t.texts).toHaveLength(2)
    await t.reach.dismiss(item!, 'u_ana')
    t.time.now = NOON + 6 * DAY
    await t.reach.tick()
    expect(t.texts).toHaveLength(4)
  })
})

describe('an app’s own reader', () => {
  const reads = (understand: ReachOptions['understand']) => ({ options: { understand } })
  it('may turn a held reply into the answer or into a stop', async () => {
    const seen: string[] = [], answer = await reply('Married since June', reads(async ({ text }) => { seen.push(text); return null }))
    expect(answer.received[0]!.state).toBe('filed')
    const filed = await reply('ok so that would be married?', reads(async ({ request, text }) => { seen.push(text); return { askId: request.asks[0]!.id, text: 'Married' } }))
    expect(filed.received).toMatchObject([{ state: 'filed', text: 'Married', whole: 'ok so that would be married?', by: 'app' }])
    expect(filed.t.notices).toHaveLength(0)
    expect(seen).toEqual(['ok so that would be married?'])
    const stopped = await reply('I have had it with you people?', reads(async () => 'stop'))
    expect(stopped.silent).toBe(true)
    expect((await stopped.t.state(stopped.request)).state).toBe('stopped')
  })

  it('never clears a pause, never overrules a certain stop, and holds things as they were when it fails or makes something up', async () => {
    const married = { askId: 'status', text: 'Married' }
    const paused = await reply('Married, stop asking', reads(async () => married))
    expect([paused.silent, paused.received[0]!.state]).toEqual([true, 'held'])
    const stop = await reply('STOP', reads(async () => married))
    expect([stop.receipt.outcome, stop.silent, stop.t.answers.length]).toEqual(['stopped', true, 0])
    for (const understand of [async () => { throw new Error('model is down') }, async () => ({ askId: 'nope', text: 'x' }), async () => ({ askId: 'cover', text: 'Perhaps' })]) {
      const held = await reply('hmm?', { asks: [cover], ...reads(understand) })
      expect(held.received).toMatchObject([{ state: 'held' }])
      expect(held.t.notices.map((notice) => notice.why)).toContain('held')
    }
  })

  it('is not asked about a stranger', async () => {
    let asked = 0
    await reply('Is it ok?', { channel: 'email', verified: false, ...reads(async () => { asked++; return 'stop' }) })
    expect(asked).toBe(0)
  })
})

it('a file beside an unclear message is still filed', async () => {
  const { received } = await reply('Is this the right one?', { asks: [{ id: 'return', kind: 'file', label: 'Your return' }], channel: 'email', files: [{ name: 'a.pdf', bytes: PDF }] })
  expect(received.map((item) => item.state).sort()).toEqual(['filed', 'held'])
})
