/** A reply cut off at its length limit, through the real Router turn and each model adapter over loopback HTTP. */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it } from 'vitest'
import { createRouterTurnProducer } from '../src/chat-routes/router-producer'
import { carryOnWhenCut } from '../src/runtime/carry-on'
import type { RouterTurnEvent, RouterTurnOptions, RouterTurnOutcome } from '../src/runtime/router-turn'
import { createTurnTrace } from '../src/turn-trace/index'

type Api = 'chat' | 'responses' | 'buffered'
/** One model call: the pieces it writes, then how it ends. `cut` ends it at the length limit. */
type Reply = { say?: string[]; think?: string; tool?: string; cut?: boolean; status?: number; hang?: boolean; afterMs?: number; noUsage?: boolean }
type Message = { type?: string; role?: string; content?: unknown }
type RequestBody = { messages?: Message[]; input?: Message[]; reasoning_effort?: string; reasoning?: { effort?: string }; tools?: unknown[]; tool_choice?: unknown }

const sse = (event: object) => `data: ${JSON.stringify(event)}\n\n`
const usage = { prompt_tokens: 100, completion_tokens: 20 }
const toolCalls = (id: string, args: string) => [{ index: 0, id, type: 'function', function: { name: 'read_file', arguments: args } }]

/** The frames one reply streams, and the frames that end it. */
function frames(api: Api, reply: Reply, id: string): { body: string[]; end: string } {
  const args = reply.cut ? '{"path":"pla' : '{}'
  if (api === 'responses') {
    const text = (reply.say ?? []).join('')
    return {
      body: [
        ...(reply.think ? [sse({ type: 'response.reasoning_summary_text.delta', item_id: 'rs', summary_index: 0, delta: reply.think })] : []),
        ...(reply.say ?? []).map(delta => sse({ type: 'response.output_text.delta', item_id: `msg_${id}`, output_index: 0, content_index: 0, delta })),
      ],
      end: sse({ type: reply.cut ? 'response.incomplete' : 'response.completed', response: {
        status: reply.cut ? 'incomplete' : 'completed', ...(reply.cut ? { incomplete_details: { reason: 'max_output_tokens' } } : {}),
        output: [...(text ? [{ id: `msg_${id}`, type: 'message', content: [{ type: 'output_text', text }] }] : []),
          ...(reply.tool ? [{ id: `fc_${id}`, type: 'function_call', call_id: id, name: reply.tool, arguments: args }] : [])],
        usage: { input_tokens: 100, output_tokens: 20 } } }),
    }
  }
  const finish_reason = reply.cut ? 'length' : reply.tool ? 'tool_calls' : 'stop'
  return {
    body: [
      ...(reply.think ? [sse({ choices: [{ index: 0, delta: { reasoning_content: reply.think } }] })] : []),
      ...(reply.say ?? []).map(content => sse({ choices: [{ index: 0, delta: { content } }] })),
    ],
    end: sse({ choices: [{ index: 0, delta: reply.tool ? { tool_calls: toolCalls(id, args) } : {}, finish_reason }], ...(reply.noUsage ? {} : { usage }) }) + 'data: [DONE]\n\n',
  }
}

/** Each model call answers with the next scripted reply; the last one repeats. */
async function chat(api: Api, script: Reply[], options: Partial<RouterTurnOptions> = {}, onEvent?: (event: RouterTurnEvent) => void,
  onRequest?: (count: number) => void) {
  const requests: RequestBody[] = []
  const ran: string[] = []
  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    const reply = script[Math.min(requests.length, script.length - 1)]!
    requests.push(JSON.parse(raw) as RequestBody)
    onRequest?.(requests.length)
    if (reply.afterMs) await new Promise(resolve => setTimeout(resolve, reply.afterMs))
    if (reply.status) { response.writeHead(reply.status).end('refused'); return }
    if (api === 'buffered') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: (reply.say ?? []).join('') || null },
        finish_reason: reply.cut ? 'length' : 'stop' }], usage }))
      return
    }
    const { body, end } = frames(api, reply, `call_${requests.length}`)
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const frame of body) response.write(frame)
    if (!reply.hang) response.end(end)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const trace = createTurnTrace({ executionId: 'carry-on-fixture' })
    let outcome: RouterTurnOutcome | undefined
    const producer = createRouterTurnProducer({ apiKey: 'local-no-spend', model: api === 'responses' ? 'gpt-6-luna' : 'local/model', trace,
      api: api === 'responses' ? 'responses' : 'chat', ...(api === 'buffered' ? { stream: false } : {}), reasoningEffort: 'high',
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, systemPrompt: 's', userMessage: 'What do six cabinets cost?',
      tools: [{ name: 'read_file', description: 'Read a file', inputSchema: { type: 'object' }, effect: 'lookup',
        run: async () => { ran.push('read_file'); return 'six cabinets' } }],
      ...(onEvent ? { onEvent } : {}), ...options, onOutcome: result => { outcome = result } })
    const shown: string[] = []
    for await (const event of producer.stream) if (event.type === 'text') shown.push(event.text)
    return { outcome: outcome!, requests, ran, shown, finalText: producer.finalText(), usage: producer.usage?.(),
      parts: (producer.assistantParts?.() ?? []).filter(part => part.type === 'text').map(part => part.text),
      spans: trace.finish().spans }
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
}

const START = ['Six wall cabinets ', 'at $415.']
const WHOLE = 'Six wall cabinets at $415.00 each come to $2,490.00.'
/** The words the first part stopped at, which the model is shown and copies. */
const COPY = 'wall cabinets at $415.'

it.each(['chat', 'responses', 'buffered'] as const)('carries a cut reply on to its end, and counts both calls: %s', async api => {
  const turn = await chat(api, [{ think: 'Six times 415.', say: START, cut: true }, { say: [COPY, '00 each ', 'come to $2,490.00.'] }])
  expect(turn.finalText).toBe(WHOLE)
  // The person sees one reply, in the order it was written, and the transcript keeps it as one part.
  expect(turn.shown.join('')).toBe(WHOLE)
  expect(turn.parts).toEqual([WHOLE])
  expect(turn.outcome.failure).toBeUndefined()
  expect(turn.requests).toHaveLength(2)
  const [first, second] = turn.requests as [RequestBody, RequestBody]
  expect([first, second].map(request => request.reasoning_effort ?? request.reasoning?.effort)).toEqual(['high', 'none'])
  // The second request is the first plus the partial reply and the ask, so the prompt cache still serves the prefix.
  const said = (request: RequestBody) => request.messages ?? request.input ?? []
  expect(said(second).slice(0, -2)).toEqual(said(first))
  expect(said(second).at(-2)).toMatchObject({ role: 'assistant', content: START.join('') })
  // It is shown the words it stopped at, and starts by copying them, so the join can be found.
  expect(said(second).at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('\nwall cabinets at $415.\n') })
  expect(second.tools).toEqual(first.tools)
  expect(turn.outcome.usage).toMatchObject({ promptTokens: 200, completionTokens: 40, modelCalls: 2 })
  expect(turn.usage).toMatchObject({ inputTokens: 200, outputTokens: 40 })
  expect(turn.spans.filter(span => span.name === 'turn.carry_on')).toHaveLength(1)
})

it.each([
  ['the words it was shown, in pieces', ['wall cabinets', ' at $4', '15.00', ' each come to $2,490.00.'], WHOLE],
  ['the whole reply so far', [...START, '00 each come to $2,490.00.'], WHOLE],
  ['the words it was shown and nothing more, since the reply was whole', [COPY], START.join('')],
])('joins the rest when the model copies %s', async (_name, say, whole) => {
  const turn = await chat('chat', [{ say: START, cut: true }, { say }])
  expect(turn.finalText).toBe(whole)
  expect(turn.shown.join('')).toBe(whole)
  expect(turn.outcome.cut).toBeUndefined()
})

// DeepSeek V4.1 Flash skipped the start of the next line, and "$480" and "24." read as $48,024.
it.each([
  ['nothing', ['00 each come to $2,490.00.']],
  ['only a few characters', ['415.', '00 each come to $2,490.00.']],
  ['words from somewhere else', ['Six', ' doors come to $900.']],
  ['nothing and stops', []],
])('adds nothing and says the reply is cut when the model copies %s', async (_name, say) => {
  const turn = await chat('chat', [{ say: START, cut: true }, { say }])
  expect(turn.shown.join('')).toBe(START.join(''))
  expect(turn.finalText).toBe(START.join(''))
  expect(turn.outcome.cut).toBe(true)
  expect(turn.outcome.failure).toBeUndefined()
  expect(turn.outcome.usage.modelCalls).toBe(2)
})

it.each([
  ['the rest of a number', 'The budget is $1,000', 'budget is $1,000,000 a year.', 'The budget is $1,000,000 a year.'],
  ['the next cell of a table rule', '| Item | Cost |\n| --- |', 'Item | Cost |\n| --- | --- |\n| Door | $90 |', '| Item | Cost |\n| --- | --- |\n| Door | $90 |'],
  ['a different gap after the copied words', '1. Door - $90\n\n', 'Door - $90\n2. Sink - $40', '1. Door - $90\n\n2. Sink - $40'],
])('keeps %s', async (_name, start, rest, whole) => {
  expect((await chat('chat', [{ say: [start], cut: true }, { say: [rest] }])).finalText).toBe(whole)
})

it('never changes an amount, wherever the reply is cut and however the model goes on', async () => {
  const whole = 'Bid 1: $228.62 for 9 days.\n2. Wall cabinets - $480\n24. Outlets, $1,000,000 in all, or $22,862.40 less $415.415 per unit.'
  const amounts = (text: string) => text.match(/\$[\d,.]*\d/g) ?? []
  const changed: string[] = []
  let finished = 0
  for (let at = 1; at < whole.length; at++) {
    const before = whole.slice(0, at)
    const word = before.search(/\S*$/)
    const line = before.lastIndexOf('\n') + 1
    for (const from of [0, line, word, Math.max(0, at - 3), at, Math.min(whole.length, at + 1)]) {
      const parts = (text: string, finishReason: string) => async function* () {
        for (const piece of text.match(/[^]{1,4}/g) ?? []) yield { type: 'text' as const, text: piece }
        yield { type: 'usage' as const, usage: { promptTokens: 1, completionTokens: 1 }, finishReason }
      }
      let cut = false
      let shown = ''
      for await (const event of carryOnWhenCut(parts(before, 'length'), () => parts(whole.slice(from), 'stop'),
        { endsAt: Date.now() + 10_000, signal: undefined, trace: undefined, ended: ended => { cut = ended } })([])) if (event.type === 'text') shown += event.text
      if (shown === whole) finished++
      // Left cut, it is exactly what the person already had, and the app is told.
      else if (!(cut && shown === before)) changed.push(`${at} from ${from}: ${amounts(shown)}`)
    }
  }
  expect(changed).toEqual([])
  expect(finished).toBeGreaterThan(whole.length)
})

it('shows the first part as it arrives, before asking for the rest', async () => {
  let seen = ''
  const seenAtRequest: string[] = []
  await chat('chat', [{ say: START, cut: true }, { say: [COPY, '00 each.'] }], {},
    event => { if (event.type === 'text') seen += event.delta }, () => { seenAtRequest.push(seen) })
  expect(seenAtRequest).toEqual(['', START.join('')])
})

it.each(['chat', 'responses'] as const)('leaves a tool call that was cut off alone: %s', async api => {
  const turn = await chat(api, [{ say: ['Let me check the plan.'], tool: 'read_file', cut: true }, { say: ['Six cabinets.'] }])
  expect(turn.spans.filter(span => span.name === 'turn.carry_on')).toHaveLength(0)
  expect(turn.requests).toHaveLength(2)
  expect((turn.requests[1]!.messages ?? turn.requests[1]!.input)!.at(-1)!.role).not.toBe('user')
  expect(turn.finalText).toBe('Six cabinets.')
})

it('carries on an answer that may only be written, still with no tool to run', async () => {
  const turn = await chat('chat', [{ tool: 'read_file' }, {}, { say: START, cut: true }, { say: [COPY, '00 each come to $2,490.00.'] }])
  expect(turn.finalText).toBe(WHOLE)
  expect(turn.requests.map(request => request.tool_choice)).toEqual([undefined, undefined, 'none', 'none'])
  expect(turn.ran).toEqual(['read_file'])
})

it('asks at most twice, and not again once the model adds nothing', async () => {
  const long = await chat('chat', [{ say: ['One. '], cut: true }, { say: ['One. Two. '], cut: true }, { say: ['Two. Three. '], cut: true }, { say: ['Four.'] }])
  expect(long.finalText).toBe('One. Two. Three.')
  expect(long.outcome.cut).toBe(true)
  expect(long.requests).toHaveLength(3)
  expect(long.outcome.usage.modelCalls).toBe(3)
  const stuck = await chat('chat', [{ say: START, cut: true }, { think: 'Hm.', cut: true }])
  expect(stuck.finalText).toBe(START.join(''))
  expect(stuck.requests).toHaveLength(2)
})

it.each([400, 500])('keeps the cut reply when the request for the rest is answered %i', async status => {
  const turn = await chat('chat', [{ say: START, cut: true }, { status }])
  expect(turn.outcome.failure).toBeUndefined()
  expect(turn.finalText).toBe(START.join(''))
  expect(turn.requests).toHaveLength(2)
})

it('ends at the turn budget with everything written by then', async () => {
  const turn = await chat('chat', [{ say: START, cut: true }, { say: [COPY, '00 each '], hang: true }], { budgetMs: 500 })
  expect(turn.outcome.failure).toBeUndefined()
  expect(turn.finalText).toBe('Six wall cabinets at $415.00 each')
  expect(turn.requests).toHaveLength(2)
})

it('asks for nothing more once the budget is spent', async () => {
  expect((await chat('chat', [{ say: START, cut: true, afterMs: 300 }], { budgetMs: 100 })).requests).toHaveLength(1)
})

it('stops when the person cancels, and keeps what was written', async () => {
  const stop = new AbortController()
  const turn = await chat('chat', [{ say: START, cut: true }, { hang: true }], { signal: stop.signal }, undefined,
    count => { if (count === 2) stop.abort(new Error('The member left')) })
  expect(turn.outcome.failure?.code).toBe('turn_aborted')
  expect(turn.outcome.text).toBe(START.join(''))
  expect(turn.requests).toHaveLength(2)
})

it.each([{ repeat: false }, { carryOn: false }])('sends no further call when the caller turned it off: %j', async options => {
  const turn = await chat('chat', [{ say: START, cut: true }, { say: [COPY, '00 each.'] }], options)
  expect(turn.finalText).toBe(START.join(''))
  expect(turn.requests).toHaveLength(1)
})
