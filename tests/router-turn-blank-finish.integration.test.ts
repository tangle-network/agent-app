/** A model that stops after a tool without answering, through the real Router turn and chat producer over loopback HTTP. */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it } from 'vitest'
import { createRouterTurnProducer } from '../src/chat-routes/router-producer'
import type { RouterTurnOptions, RouterTurnOutcome } from '../src/runtime/router-turn'
import { createTurnTrace } from '../src/turn-trace/index'

type Reply = { text?: string; tool?: 'read_file' | 'save_note' }
type RequestBody = { tool_choice?: unknown; tools?: unknown[] }

/** Each model call answers with the next scripted reply; the last one repeats. */
async function chat(script: Reply[], options: Partial<RouterTurnOptions> = {}, onRequest?: (count: number) => void) {
  const requests: RequestBody[] = []
  const ran: string[] = []
  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    const reply = script[Math.min(requests.length, script.length - 1)]!
    requests.push(JSON.parse(raw) as RequestBody)
    onRequest?.(requests.length)
    const message = { ...(reply.text ? { content: reply.text } : {}),
      ...(reply.tool ? { tool_calls: [{ index: 0, id: `call-${requests.length}`, type: 'function', function: { name: reply.tool, arguments: '{}' } }] } : {}) }
    const finish_reason = reply.tool ? 'tool_calls' : 'stop'
    const usage = { prompt_tokens: 10, completion_tokens: 2 }
    if (options.stream === false) {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ model: 'local/model', choices: [{ index: 0, message: { role: 'assistant', content: null, ...message }, finish_reason }], usage }))
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(`data: ${JSON.stringify({ model: 'local/model', choices: [{ index: 0, delta: message, finish_reason }], usage })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const tool = (name: string) => ({ name, description: name, inputSchema: { type: 'object' },
    run: async () => { ran.push(name); return { ok: true, pages: 3 } } })
  try {
    const trace = createTurnTrace({ executionId: 'blank-finish-fixture' })
    let outcome: RouterTurnOutcome | undefined
    const producer = createRouterTurnProducer({ apiKey: 'local-no-spend', model: 'local/model', api: 'chat', trace,
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, systemPrompt: 's', userMessage: 'How many pages is the file?',
      tools: [{ ...tool('read_file'), effect: 'lookup' }, tool('save_note')], ...options, onOutcome: result => { outcome = result } })
    const errors: unknown[] = []
    for await (const event of producer.stream) if (event.type === 'error') errors.push(event.data.code)
    return { outcome: outcome!, errors, requests, ran, finalText: producer.finalText(),
      parts: (producer.assistantParts?.() ?? []).map(part => part.type === 'tool' ? 'tool' : `${String(part.type)}: ${String(part.text)}`),
      askedAgain: trace.finish().spans.filter(span => span.attrs['tangle.turn.answer_call'] === 'blank_finish').length }
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
}

const NARRATION = 'Let me check the file.'

it.each([
  ['streamed, after narration', { text: NARRATION }, {}],
  ['streamed, with no word at all', {}, {}],
  ['buffered, after narration', { text: NARRATION }, { stream: false }],
] as const)('writes the answer from what the tool returned when the model stops short: %s', async (_name, opening, options) => {
  const turn = await chat([{ ...opening, tool: 'read_file' }, {}, { text: 'It has three pages.' }], options)
  expect(turn.outcome.failure).toBeUndefined()
  expect(turn.errors).toEqual([])
  expect(turn.finalText).toBe('It has three pages.')
  expect(turn.parts).toEqual([...('text' in opening ? [`reasoning: ${NARRATION}`] : []), 'tool', 'text: It has three pages.'])
  // One read, and the added call may only write.
  expect(turn.ran).toEqual(['read_file'])
  expect(turn.requests.map(request => request.tool_choice)).toEqual([undefined, undefined, 'none'])
  expect(turn.outcome.usage.modelCalls).toBe(3)
  expect(turn.askedAgain).toBe(1)
})

it('reports a turn that never answered as failed, and keeps the narration visible', async () => {
  const turn = await chat([{ text: NARRATION, tool: 'read_file' }, {}])
  expect(turn.outcome).toMatchObject({ text: NARRATION, failure: { code: 'model_empty' } })
  expect(turn.errors).toEqual(['model_empty'])
  expect(turn.ran).toEqual(['read_file'])
  expect(turn.askedAgain).toBe(1)
})

it('never runs an action again, even when the model asks for it in place of the answer', async () => {
  const turn = await chat([{ tool: 'save_note' }, {}, { tool: 'save_note' }, { text: 'Saved your note.' }])
  expect(turn.ran).toEqual(['save_note'])
  expect(turn.outcome.failure).toBeUndefined()
  expect(turn.finalText).toBe('Saved your note.')
  expect(turn.outcome.toolCalls).toHaveLength(1)
})

it('leaves an answer written before an action alone', async () => {
  const turn = await chat([{ text: 'Here is your memo.', tool: 'save_note' }, {}])
  expect(turn.outcome.failure).toBeUndefined()
  expect(turn.finalText).toBe('Here is your memo.')
  expect(turn.requests).toHaveLength(2)
})

it('sends no further call when the caller turned repeats off, and still reports the missing answer', async () => {
  const turn = await chat([{ text: NARRATION, tool: 'read_file' }, {}], { repeat: false })
  expect(turn.requests).toHaveLength(2)
  expect(turn.outcome.failure?.code).toBe('model_empty')
})

it('sends no further call once the turn is cancelled', async () => {
  const stop = new AbortController()
  const turn = await chat([{ text: NARRATION, tool: 'read_file' }, {}], { signal: stop.signal },
    count => { if (count === 2) stop.abort(new Error('The member left')) })
  expect(turn.outcome.failure?.code).toBe('turn_aborted')
  expect(turn.requests).toHaveLength(2)
})
