import { describe, expect, it, vi } from 'vitest'
import { callSummaryText, followUpCall, summarizeCall, type CallFollowUpStore, type CallSummary, type EndedCall } from './index'

const turns = (script: string): EndedCall['turns'] => script.trim().split('\n').map((line) => ({
  speaker: line.startsWith('A:') ? 'agent' : 'person', text: line.slice(3),
}))

const call: EndedCall = {
  id: 'call-1', direction: 'outgoing', reached: true, purpose: 'the window order', personName: 'Dana Ruiz', durationMs: 184_000,
  turns: turns(`
A: Hi, I am an AI assistant calling for Birch Homes about the window order. How many windows are on it?
P: It's forty, no wait, forty-two.
A: And the total?
P: Eighteen thousand four hundred and fifty. Or one fifty more with the crane.
A: When can they be delivered?
P: Tuesday, January twelfth, like seven thirty. But I need the signed drawings back by Friday.
A: Who signs for them on site?
P: I'd have to ask Marcus. My direct line is 555-0142.
A: Thank you. Goodbye.
P: Bye.`),
}

const reply = {
  headline: '42 windows arrive Tuesday, January 12 at 7:30.', names: [],
  points: [{ text: 'The total is $18,450.', turn: 3, names: [] }, { text: 'The crane adds $150.', turn: 3 }],
  next: [
    { text: 'Send the signed drawings', who: 'us', due: 'by Friday', turn: 5, names: [] },
    { text: 'Ask Marcus who signs', who: 'them', turn: 7, names: ['Marcus'] },
  ],
  unanswered: [{ text: 'Who signs on site?', turn: 6, names: [] }],
}

function memoryStore(): CallFollowUpStore & { released: string[]; receipts: unknown[] } {
  const rows = new Map<string, { state: 'held' | 'free' | 'done'; summary?: CallSummary }>()
  const released: string[] = []
  const receipts: unknown[] = []
  return {
    released, receipts,
    async claim(id) {
      const row = rows.get(id) ?? { state: 'free' as const }
      if (row.state !== 'free') return { state: row.state === 'done' ? 'done' : 'busy' }
      rows.set(id, { ...row, state: 'held' })
      return { state: 'mine', ...(row.summary ? { summary: row.summary } : {}) }
    },
    async saveSummary(id, summary) { rows.set(id, { ...rows.get(id)!, summary }) },
    async finish(id, receipt) { rows.set(id, { ...rows.get(id)!, state: 'done' }); receipts.push(receipt) },
    async release(id, reason) { rows.set(id, { ...rows.get(id)!, state: 'free' }); released.push(reason) },
  }
}

describe('after a call', () => {
  it('writes the result, the facts and who does what by when', async () => {
    const summary = await summarizeCall({ call, complete: async () => `\`\`\`json\n${JSON.stringify(reply)}\n\`\`\`` })
    expect(callSummaryText(summary, { call, link: 'https://app.example.com/calls/1' })).toBe(`Call with Dana Ruiz, 3 min
42 windows arrive Tuesday, January 12 at 7:30.

- The total is $18,450.
- The crane adds $150.

Next
- You: Send the signed drawings (by Friday)
- Dana Ruiz: Ask Marcus who signs

Not answered
- Who signs on site?

https://app.example.com/calls/1`)
  })

  it('drops whatever the turns do not say', async () => {
    const kept = [
      { text: 'Dana\'s direct line is 555-0142.', turn: 7, names: ['Dana'] },
      { text: 'Drawings are needed before Tuesday.', turn: 5 },
    ]
    const dropped = [
      { text: 'The order is 24 windows.', turn: 1 },
      { text: 'The total is $450.', turn: 3 },
      { text: 'The crane adds $50.', turn: 3 },
      { text: 'Delivery is Wednesday.', turn: 5 },
      { text: 'Delivery is February 12.', turn: 5 },
      { text: 'The line is 555-0143.', turn: 7 },
      { text: 'The windows come from Northgate Glass.', turn: 1 },
      { text: 'Priya will sign.', turn: 7, names: ['Priya'] },
      { text: 'Pay at birch-pay.example.', turn: 7 },
      { text: 'There are 42 windows.', turn: 9 },
      { text: 'Bring gloves.', turn: 10 },
      { text: 'Bring gloves.', turn: '1' },
    ]
    const summary = await summarizeCall({ call, complete: async () => JSON.stringify({
      headline: 'Dana Ruiz agreed to 50 windows.', points: [...kept, ...dropped],
      next: [{ text: 'Send the drawings', who: 'us', due: 'by Monday', turn: 5 }], unanswered: [],
    }) })
    expect(summary).toEqual({
      headline: 'Spoke with Dana Ruiz: the window order.',
      points: kept.map(({ text, turn }) => ({ text, turn })),
      next: [{ text: 'Send the drawings', who: 'us', turn: 5 }],
      unanswered: [],
    })
  })

  it('quotes the person when the model fails twice, and asks no model when nobody answered', async () => {
    const complete = vi.fn().mockRejectedValueOnce(new Error('model down')).mockResolvedValue('{"headline": 3}')
    const summary = await summarizeCall({ call, complete })
    expect(complete).toHaveBeenCalledTimes(2)
    expect(summary.partial).toBe(true)
    expect(summary.headline).toContain('could not be summarized')
    expect(summary.points).toContainEqual({ text: '"It\'s forty, no wait, forty-two."', turn: 1 })
    expect(summary.points.every(({ text, turn }) => call.turns[turn]?.speaker === 'person' && text === `"${call.turns[turn].text}"`)).toBe(true)

    complete.mockClear()
    const missed = { ...call, reached: false, outcome: 'Voicemail', turns: turns('A: Please call us back.') }
    expect(callSummaryText(await summarizeCall({ call: missed, complete }), { call: missed })).toBe('Voicemail. Called Dana Ruiz: the window order.')
    expect(complete).not.toHaveBeenCalled()
  })

  it('stays within every limit without cutting an item, and counts what it left out', async () => {
    const summary = await summarizeCall({ call, complete: async () => JSON.stringify(reply) })
    const link = 'https://app.example.com/calls/1'
    const whole = callSummaryText(summary, { call, link })
    const items = whole.split('\n').filter((line) => line.startsWith('- '))
    for (let limit = 1; limit <= whole.length; limit += 1) {
      const text = callSummaryText(summary, { call, link, limit })
      expect(text.length).toBeLessThanOrEqual(limit)
      const shown = text.split('\n').filter((line) => line.startsWith('- '))
      expect(items).toEqual(expect.arrayContaining(shown))
      if (limit < 140) continue
      expect(text.endsWith(link)).toBe(true)
      expect(Number(/^(\d+) more not shown$/m.exec(text)?.[1] ?? 0)).toBe(items.length - shown.length)
    }
    expect(callSummaryText(summary, { call, link, limit: 230 })).toContain('You: Send the signed drawings')
  })

  it('sends once when webhooks overlap, and repeats the same message after a failed send', async () => {
    const store = memoryStore()
    const complete = vi.fn(async () => JSON.stringify(reply))
    const deliver = vi.fn(async (_message: { text: string; idempotencyKey: string }) => ({ messageId: 'm-1' }))
    deliver.mockRejectedValueOnce(new Error('carrier timeout'))
    const input = { call, store, complete, deliver }

    expect((await Promise.all([followUpCall(input), followUpCall(input)])).map(({ state }) => state).sort()).toEqual(['busy', 'failed'])
    expect(store.released).toEqual(['carrier timeout'])
    expect((await Promise.all([followUpCall(input), followUpCall(input)])).map(({ state }) => state).sort()).toEqual(['busy', 'sent'])
    expect((await followUpCall(input)).state).toBe('done')

    expect(deliver).toHaveBeenCalledTimes(2)
    expect(deliver.mock.calls[1]![0]).toEqual(deliver.mock.calls[0]![0])
    expect(complete).toHaveBeenCalledTimes(1)
    expect(store.receipts).toEqual([{ messageId: 'm-1' }])
  })

  it('never offers a sent message again because recording it failed', async () => {
    const store = memoryStore()
    store.finish = async () => { throw new Error('database down') }
    const deliver = vi.fn(async () => 'm-1')
    const input = { call, store, complete: async () => JSON.stringify(reply), deliver }
    await expect(followUpCall(input)).rejects.toThrow('database down')
    expect((await followUpCall(input)).state).toBe('busy')
    expect(deliver).toHaveBeenCalledTimes(1)
  })
})
