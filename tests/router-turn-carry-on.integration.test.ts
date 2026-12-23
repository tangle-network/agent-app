/** A reply cut off at its length limit, through the real Router turn and each model adapter over loopback HTTP. */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it } from 'vitest'
import { createRouterTurnProducer } from '../src/chat-routes/router-producer'
import type { RouterTurnEvent, RouterTurnOptions, RouterTurnOutcome } from '../src/runtime/router-turn'
import { createTurnTrace } from '../src/turn-trace/index'

type Api = 'chat' | 'responses' | 'buffered'
/** One model call: the pieces it writes, then how it ends. `cut` ends it at the length limit. */
type Reply = { say?: string[]; think?: string; tool?: string; cut?: boolean; status?: number; hang?: boolean }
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
    end: sse({ choices: [{ index: 0, delta: reply.tool ? { tool_calls: toolCalls(id, args) } : {}, finish_reason }], usage }) + 'data: [DONE]\n\n',
  }
}

/** Each model call answers with the next scripted reply; the last one repeats. */
async function chat(api: Api, script: Reply[], options: Partial<RouterTurnOptions> = {}, onEvent?: (event: RouterTurnEvent) => void) {
  const requests: RequestBody[] = []
  const ran: string[] = []
  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    const reply = script[Math.min(requests.length, script.length - 1)]!
    requests.push(JSON.parse(raw) as RequestBody)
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

it.each(['chat', 'responses', 'buffered'] as const)('carries a cut reply on to its end, and counts both calls: %s', async api => {
  const turn = await chat(api, [{ think: 'Six times 415.', say: START, cut: true }, { say: ['00 each ', 'come to $2,490.00.'] }])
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
  expect(said(second).at(-1)).toMatchObject({ role: 'user' })
  expect(second.tools).toEqual(first.tools)
  expect(turn.outcome.usage).toMatchObject({ promptTokens: 200, completionTokens: 40, modelCalls: 2 })
  expect(turn.usage).toMatchObject({ inputTokens: 200, outputTokens: 40 })
  expect(turn.spans.filter(span => span.name === 'turn.carry_on')).toHaveLength(1)
})
