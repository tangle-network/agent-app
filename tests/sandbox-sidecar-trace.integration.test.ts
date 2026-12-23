import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it, vi } from 'vitest'
import { traceSandboxPromptEvents } from '../src/sandbox/prompt-trace'
import { buildTurnTraceOtelSpans, createIntelligenceTurnTraceSink, createTurnTrace } from '../src/turn-trace/index'

it('projects sidecar startup spans from the HTTP event stream into the exported turn trace', async () => {
  const exports: unknown[] = []
  const server = createServer(async (request, response) => {
    if (request.method === 'POST') {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      exports.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
      return
    }
    // Sidecar offsets are relative to turn_received, independent of this process's clock.
    await new Promise(resolve => setTimeout(resolve, 80))
    response.writeHead(200, { 'content-type': 'application/x-ndjson' })
    response.end([
      { type: 'message.part.updated', data: { part: { type: 'text', text: 'Done.' } } },
      { type: 'result', data: { firstTextPhases: {
        phasesMs: { agent_run_start: 5, harness_spawn: 30, first_text: 50 },
        harnessWarm: false, model: 'served-model', spans: [
          { name: 'cli_initialize', startMs: 8, endMs: 27 },
          { name: 'cli_spawn', startMs: 27, endMs: 30 },
          { name: 'invalid', startMs: 30, endMs: 20 },
        ],
      } } },
    ].map(event => JSON.stringify(event)).join('\n'))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    const trace = createTurnTrace({ executionId: 'sidecar-integration' })
    async function* source() {
      const response = await fetch(baseUrl)
      for (const line of (await response.text()).split('\n')) yield JSON.parse(line)
    }
    const seen: unknown[] = []
    for await (const event of traceSandboxPromptEvents(source(), { trace })) seen.push(event)
    expect(seen).toHaveLength(2)
    const snapshot = trace.finish()
    const prompt = snapshot.spans.find(span => span.name === 'sandbox.prompt')!
    const startup = snapshot.spans.find(span => span.name === 'sidecar.cli_initialize')!
    expect(startup.parentSpanId).toBe(prompt.spanId)
    expect(startup.endMs - startup.startMs).toBe(19)
    expect(snapshot.spans.some(span => span.name === 'sidecar.invalid')).toBe(false)
    await createIntelligenceTurnTraceSink({ project: 'sidecar-integration', apiKey: 'test-key', baseUrl })(snapshot, {})
    expect(exports).toHaveLength(1)
    const serialized = JSON.stringify(exports[0])
    expect(serialized).toContain('sidecar.cli_initialize')
    expect(serialized).toContain('sidecar.cli_spawn')
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})

it('gives a box tool call the duration the box reported, though OpenCode sends the part only once it finished', async () => {
  // The box's clock, not this process's: only the difference may be used.
  const finished = { type: 'tool', id: 'part-1', callID: 'call-1', tool: 'bash', state: { status: 'completed', time: { start: 1_700_000_000_000, end: 1_700_000_000_250 } } }
  const server = createServer(async (_request, response) => {
    await new Promise(resolve => setTimeout(resolve, 300))
    response.writeHead(200, { 'content-type': 'application/x-ndjson' })
    response.end([
      { type: 'message.part.updated', data: { part: { type: 'text', text: 'Running it.' } } },
      { type: 'message.part.updated', data: { part: finished } },
      { type: 'message.part.updated', data: { part: { ...finished, id: 'part-2', callID: 'call-2', state: { status: 'error', time: { start: 5, end: 45 } } } } },
    ].map(event => JSON.stringify(event)).join('\n'))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const trace = createTurnTrace({ executionId: 'sidecar-tool-duration' })
    async function* source() {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
      for (const line of (await response.text()).split('\n')) yield JSON.parse(line)
    }
    for await (const _event of traceSandboxPromptEvents(source(), { trace })) { /* pass through */ }
    const snapshot = trace.finish()
    const tools = snapshot.spans.filter(span => span.name === 'tool.call')
    expect(tools.map(span => Math.round(span.endMs - span.startMs))).toEqual([250, 40])
    expect(tools.every(span => span.attrs.approx === undefined && span.attrs['gen_ai.tool.name'] === 'bash')).toBe(true)
    // The failed tool exports as an OTLP error; the finished one as OK.
    const exported = buildTurnTraceOtelSpans(snapshot).filter(span => span.name === 'tool.call')
    expect(exported.map(span => span.status?.code)).toEqual([1, 2])
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})

it('ends a tool the stream never closed at the last moment this side saw it, keeping the unclosed mark', async () => {
  // A tool call whose result never arrives: the span must end where this side last heard of the tool, not at the
  // stream's close, so the turn waterfall does not report a phantom long call. Explicit times, no sleeping.
  vi.useFakeTimers()
  try {
    vi.setSystemTime(1_000)
    const trace = createTurnTrace({ executionId: 'sidecar-tool-unclosed' })
    async function* source() {
      yield { type: 'tool_call', data: { id: 'call-1', name: 'bash' } }
      vi.setSystemTime(1_200)
      yield { type: 'message.part.updated', data: { part: { type: 'tool', id: 'call-1', tool: 'bash', state: { status: 'running' } } } }
      vi.setSystemTime(1_500)
      yield { type: 'message.part.updated', data: { part: { type: 'text', text: 'Still here.' } } }
    }
    for await (const _event of traceSandboxPromptEvents(source(), { trace })) { /* pass through */ }
    const snapshot = trace.finish()
    const prompt = snapshot.spans.find(span => span.name === 'sandbox.prompt')!
    const tool = snapshot.spans.find(span => span.name === 'tool.call')!
    expect(tool.attrs['tool.unclosed']).toBe(true)
    expect(tool.attrs['gen_ai.tool.name']).toBe('bash')
    // It ran to the running part this side saw, so it stops before the stream closed.
    expect(tool.endMs - tool.startMs).toBe(200)
    expect(prompt.endMs - tool.endMs).toBe(300)
  } finally {
    vi.useRealTimers()
  }
})

it('keeps a tool span that is still open when the trace finishes first', async () => {
  // A handed-off turn ends the trace while the box still holds the tool open. The span must survive, marked unfinished,
  // and end where this side last saw the tool rather than stretching to the trace's end.
  vi.useFakeTimers()
  try {
    vi.setSystemTime(1_000)
    const trace = createTurnTrace({ executionId: 'sidecar-tool-open-at-finish' })
    async function* source() {
      yield { type: 'tool_call', data: { id: 'call-1', name: 'bash' } }
    }
    const stream = traceSandboxPromptEvents(source(), { trace })
    await stream.next()
    // The stream is still open; the turn's trace ends now.
    vi.setSystemTime(61_000)
    const snapshot = trace.finish()
    const tool = snapshot.spans.find(span => span.name === 'tool.call')!
    expect(tool).toBeDefined()
    expect(tool.unfinished).toBe(true)
    expect(tool.attrs['gen_ai.tool.name']).toBe('bash')
    // The last moment this side saw the tool is its call, so no phantom 60 s stretch.
    expect(tool.endMs - tool.startMs).toBe(0)
    // The stream's later end is refused, so the finished snapshot does not move.
    await stream.return(undefined)
    expect(snapshot.spans.find(span => span.name === 'tool.call')!.endMs).toBe(tool.endMs)
  } finally {
    vi.useRealTimers()
  }
})
