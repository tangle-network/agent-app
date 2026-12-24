import { describe, expect, it, vi } from 'vitest'

import { createSandboxChatProducer } from '../../src/chat-routes/index'
import { buildInteractionRequest } from '../test-utils/interaction-request'

const FAILED = 'That answer stopped before it finished. Please send your question again.'
/** Events as the client receives them: JSON drops the withheld original kept under a Symbol key for the server. */
const onWire = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

function partUpdated(part: Record<string, unknown>, delta?: string): Record<string, unknown> {
  return { type: 'message.part.updated', data: { part, ...(delta !== undefined ? { delta } : {}) } }
}

async function* feed(events: Array<Record<string, unknown>>): AsyncGenerator<unknown> {
  for (const event of events) yield event
}

async function* throwingFeed(events: Array<Record<string, unknown>>, error: Error): AsyncGenerator<unknown> {
  for (const event of events) yield event
  throw error
}

function interaction(id: string, kind: string): Record<string, unknown> {
  return {
    type: 'interaction',
    data: { request: buildInteractionRequest({ id, kind, title: 'Need input', answerSpec: { fields: [] } }) },
  }
}

function effectiveBackend(
  provider: string,
  model: string,
  source: 'request' | 'environment' | 'profile',
): Record<string, unknown> {
  return { type: 'session.updated', data: { effectiveBackend: { provider, model, source } } }
}

async function drain(stream: AsyncGenerator<{ type: string }, void, unknown>) {
  const out: Array<Record<string, unknown>> = []
  for await (const event of stream) out.push(event as Record<string, unknown>)
  return out
}

describe('createSandboxChatProducer', () => {
  it('maps text deltas, snapshots, reasoning, and result finalText into the client vocabulary', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'reasoning', id: 'r1', text: 'thinking' }, 'thinking'),
        partUpdated({ type: 'text', id: 'x1', text: 'Hel' }, 'Hel'),
        // Snapshot-only update (no delta): suffix must be derived, not re-appended.
        partUpdated({ type: 'text', id: 'x1', text: 'Hello' }),
        { type: 'result', data: { finalText: 'Hello' } },
      ]),
      model: 'anthropic/claude',
    })
    const events = await drain(producer.stream)

    expect(events).toEqual([
      { type: 'reasoning', text: 'thinking', partId: 'reasoning:r1' },
      { type: 'text', text: 'Hel' },
      { type: 'text', text: 'lo' },
    ])
    expect(producer.finalText()).toBe('Hello')
    expect(producer.model).toBe('anthropic/claude')
    expect(producer.assistantParts?.()).toEqual([
      expect.objectContaining({ type: 'reasoning', text: 'thinking' }),
      expect.objectContaining({ type: 'text', text: 'Hello' }),
    ])
  })

  it('captures a matching effective backend without emitting a divergence notice', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        effectiveBackend('openai', 'gpt-5', 'request'),
        { type: 'result', data: { finalText: 'done' } },
      ]),
      model: 'gpt-5',
    })

    const events = await drain(producer.stream)

    expect(producer.model).toBe('gpt-5')
    expect(producer.modelAttribution?.()).toEqual({
      requestedModel: 'gpt-5',
      servedModel: 'gpt-5',
      servedProvider: 'openai',
      servedSource: 'request',
      echoReceived: true,
    })
    expect(events.filter((event) => event.type === 'notice')).toEqual([])
    expect(producer.assistantParts?.().filter((part) => part.type === 'notice')).toEqual([])
  })

  it('mirrors a substituted effective model and emits exactly one durable warning for an explicit request', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        effectiveBackend('openrouter', 'anthropic/claude-sonnet-4', 'profile'),
        effectiveBackend('openrouter', 'anthropic/claude-sonnet-4', 'profile'),
        { type: 'result', data: { finalText: 'done' } },
      ]),
      model: 'openai/gpt-5',
    })

    const events = await drain(producer.stream)

    expect(producer.model).toBe('anthropic/claude-sonnet-4')
    expect(producer.modelAttribution?.()).toEqual({
      requestedModel: 'openai/gpt-5',
      servedModel: 'anthropic/claude-sonnet-4',
      servedProvider: 'openrouter',
      servedSource: 'profile',
      echoReceived: true,
    })
    const notices = events.filter((event) => event.type === 'notice')
    expect(notices).toEqual([
      expect.objectContaining({
        noticeKind: 'warning',
        text: expect.stringContaining('Requested openai/gpt-5'),
      }),
    ])
    expect(String(notices[0]?.text)).toContain('anthropic/claude-sonnet-4')
    expect(producer.assistantParts?.().filter((part) => part.type === 'notice')).toEqual([
      expect.objectContaining({
        type: 'notice',
        noticeKind: 'warning',
        text: expect.stringContaining('anthropic/claude-sonnet-4'),
      }),
    ])
  })

  it('captures a profile-selected effective model without warning when no model was explicitly requested', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        effectiveBackend('anthropic', 'claude-opus-4', 'profile'),
        { type: 'result', data: { finalText: 'done' } },
      ]),
    })

    const events = await drain(producer.stream)

    expect(producer.model).toBe('claude-opus-4')
    expect(producer.modelAttribution?.()).toEqual({
      servedModel: 'claude-opus-4',
      servedProvider: 'anthropic',
      servedSource: 'profile',
      echoReceived: true,
    })
    expect(events.filter((event) => event.type === 'notice')).toEqual([])
    expect(producer.assistantParts?.().filter((part) => part.type === 'notice')).toEqual([])
  })

  it('keeps legacy model attribution unchanged when no effective backend echo arrives', async () => {
    const producer = createSandboxChatProducer({
      events: feed([{ type: 'result', data: { finalText: 'done' } }]),
      model: 'anthropic/claude',
    })

    expect(await drain(producer.stream)).toEqual([])
    expect(producer.model).toBe('anthropic/claude')
    expect(producer.modelAttribution?.()).toEqual({
      requestedModel: 'anthropic/claude',
      echoReceived: false,
    })
  })

  it('composes shell failover with downstream substitution while preserving both notices and the attempt trail', async () => {
    const producer = createSandboxChatProducer({
      model: 'dead-model',
      fallbackModels: ['shell-fallback'],
      openEvents: ({ model }) => model === 'dead-model'
        ? feed([{
            type: 'error',
            data: {
              code: 'provider_inference_unavailable',
              message: 'provider inference is unavailable',
            },
          }])
        : feed([
            effectiveBackend('downstream', 'downstream-substitute', 'environment'),
            partUpdated({ type: 'text', id: 't1', text: 'ok' }, 'ok'),
            { type: 'result', data: { finalText: 'ok' } },
          ]),
      log: () => {},
    })

    const events = await drain(producer.stream)

    expect(producer.model).toBe('downstream-substitute')
    expect(producer.modelAttribution?.()).toEqual({
      requestedModel: 'dead-model',
      servedModel: 'downstream-substitute',
      servedProvider: 'downstream',
      servedSource: 'environment',
      echoReceived: true,
    })
    expect(producer.modelFailover?.()).toMatchObject({
      model: 'shell-fallback',
      usedFallback: true,
      attempts: [
        expect.objectContaining({ model: 'dead-model', ok: false }),
        { model: 'shell-fallback', ok: true },
      ],
    })
    const notices = events.filter((event) => event.type === 'notice')
    expect(notices).toHaveLength(2)
    expect(notices.some((notice) => String(notice.text).includes('shell-fallback'))).toBe(true)
    expect(notices.some((notice) => String(notice.text).includes('downstream-substitute'))).toBe(true)
    expect(producer.assistantParts?.().filter((part) => part.type === 'notice')).toHaveLength(2)
  })

  it('ignores malformed effective-backend echoes', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        { type: 'status', data: { effectiveBackend: 'gpt-5' } },
        { type: 'status', data: { effectiveBackend: [] } },
        { type: 'status', data: { effectiveBackend: { provider: 7, model: false, source: 'unknown' } } },
        { type: 'result', data: { finalText: 'done' } },
      ]),
      model: 'legacy-model',
    })

    await drain(producer.stream)
    expect(producer.model).toBe('legacy-model')
    expect(producer.modelAttribution?.()).toEqual({
      requestedModel: 'legacy-model',
      echoReceived: false,
    })
    expect(producer.assistantParts?.().filter((part) => part.type === 'notice')).toEqual([])
  })

  it('announces a tool once and settles it once, with the persisted tool part tracking state', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'running', input: { q: 'x' } } }),
        partUpdated({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'running', input: { q: 'x' } } }),
        partUpdated({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'completed', input: { q: 'x' }, output: '3 hits' } }),
        { type: 'result', data: { finalText: 'done' } },
      ]),
    })
    const events = await drain(producer.stream)

    expect(events).toEqual([
      { type: 'tool_call', call: { toolCallId: 'call-1', toolName: 'search', args: { q: 'x' } } },
      {
        type: 'tool_result',
        toolCallId: 'call-1',
        toolName: 'search',
        outcome: { ok: true, result: '3 hits' },
      },
    ])
    const parts = producer.assistantParts?.() ?? []
    expect(parts[0]).toMatchObject({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'completed', output: '3 hits' } })
  })

  it('reports a nonzero shell exit as failed while retaining stdout, stderr, and exit code', async () => {
    const output = {
      stdout: '',
      stderr: 'ls: cannot access /home/agent/code/bdr-agent: No such file or directory\n',
      exitCode: 2,
    }
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({
          type: 'tool',
          id: 'call-bash',
          tool: 'bash',
          state: {
            status: 'completed',
            input: { command: 'ls -la /home/agent/code/bdr-agent' },
            output,
          },
        }),
      ]),
    })

    expect(await drain(producer.stream)).toEqual([
      { type: 'tool_call', call: { toolCallId: 'call-bash', toolName: 'bash', args: { command: 'ls -la /home/agent/code/bdr-agent' } } },
      {
        type: 'tool_result',
        toolCallId: 'call-bash',
        toolName: 'bash',
        outcome: { ok: false, result: output, message: output.stderr },
      },
    ])
    expect(producer.assistantParts?.()).toEqual([
      expect.objectContaining({
        type: 'tool',
        id: 'call-bash',
        tool: 'bash',
        state: { status: 'error', input: { command: 'ls -la /home/agent/code/bdr-agent' }, output, error: output.stderr },
      }),
    ])
  })

  it('re-announces a tool once when its input arrives after the pending frame', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'pending' } }),
        partUpdated({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'running', input: { q: 'x' } } }),
        partUpdated({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'running', input: { q: 'x' } } }),
        partUpdated({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'completed', input: { q: 'x' }, output: '3 hits' } }),
      ]),
    })

    expect(await drain(producer.stream)).toEqual([
      { type: 'tool_call', call: { toolCallId: 'call-1', toolName: 'search', args: {} } },
      { type: 'tool_call', call: { toolCallId: 'call-1', toolName: 'search', args: { q: 'x' } } },
      {
        type: 'tool_result',
        toolCallId: 'call-1',
        toolName: 'search',
        outcome: { ok: true, result: '3 hits' },
      },
    ])
  })

  it('re-announces populated input before the result when it first arrives on completion', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'pending' } }),
        partUpdated({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'completed', input: { q: 'x' }, output: '3 hits' } }),
      ]),
    })

    expect(await drain(producer.stream)).toEqual([
      { type: 'tool_call', call: { toolCallId: 'call-1', toolName: 'search', args: {} } },
      { type: 'tool_call', call: { toolCallId: 'call-1', toolName: 'search', args: { q: 'x' } } },
      {
        type: 'tool_result',
        toolCallId: 'call-1',
        toolName: 'search',
        outcome: { ok: true, result: '3 hits' },
      },
    ])
  })

  it('does not re-announce empty input or updates after settlement', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'pending' } }),
        partUpdated({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'running', input: {} } }),
        partUpdated({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'completed', input: {}, output: 'done' } }),
        // A populated update after tool_result must not reopen the settled row.
        partUpdated({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'completed', input: { late: true }, output: 'done' } }),
      ]),
    })

    expect(await drain(producer.stream)).toEqual([
      { type: 'tool_call', call: { toolCallId: 'call-1', toolName: 'search', args: {} } },
      {
        type: 'tool_result',
        toolCallId: 'call-1',
        toolName: 'search',
        outcome: { ok: true, result: 'done' },
      },
    ])
  })

  it('re-announces each tool in a parallel batch when its input arrives', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'tool', id: 'call-1', tool: 'read', state: { status: 'pending' } }),
        partUpdated({ type: 'tool', id: 'call-2', tool: 'glob', state: { status: 'pending' } }),
        partUpdated({ type: 'tool', id: 'call-1', tool: 'read', state: { status: 'running', input: { path: 'a.ts' } } }),
        partUpdated({ type: 'tool', id: 'call-2', tool: 'glob', state: { status: 'running', input: { pattern: '*.ts' } } }),
        partUpdated({ type: 'tool', id: 'call-1', tool: 'read', state: { status: 'completed', input: { path: 'a.ts' }, output: 'a' } }),
        partUpdated({ type: 'tool', id: 'call-2', tool: 'glob', state: { status: 'completed', input: { pattern: '*.ts' }, output: ['a.ts'] } }),
      ]),
    })

    expect(await drain(producer.stream)).toEqual([
      { type: 'tool_call', call: { toolCallId: 'call-1', toolName: 'read', args: {} } },
      { type: 'tool_call', call: { toolCallId: 'call-2', toolName: 'glob', args: {} } },
      { type: 'tool_call', call: { toolCallId: 'call-1', toolName: 'read', args: { path: 'a.ts' } } },
      { type: 'tool_call', call: { toolCallId: 'call-2', toolName: 'glob', args: { pattern: '*.ts' } } },
      {
        type: 'tool_result',
        toolCallId: 'call-1',
        toolName: 'read',
        outcome: { ok: true, result: 'a' },
      },
      {
        type: 'tool_result',
        toolCallId: 'call-2',
        toolName: 'glob',
        outcome: { ok: true, result: ['a.ts'] },
      },
    ])
  })

  it('terminalizes a tool left running when the stream ends abnormally', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'tool', id: 'call-1', tool: 'search', state: { status: 'running', input: { q: 'x' } } }),
        // Stream ends here — no tool_result, no result event.
      ]),
    })
    await drain(producer.stream)

    const parts = producer.assistantParts?.() ?? []
    expect(parts[0]).toMatchObject({
      type: 'tool',
      id: 'call-1',
      state: { status: 'error', metadata: { terminalized: true } },
    })
    expect(parts.some((p) => (p.state as Record<string, unknown> | undefined)?.status === 'running')).toBe(false)
  })

  it('marks each model step the agent begins, numbered by the steps it finished', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'step-start', id: 's0' }),
        partUpdated({ type: 'text', id: 'x1', text: 'Reading.' }, 'Reading.'),
        partUpdated({ type: 'step-finish', id: 'f0', tokens: { input: 3, output: 2 } }),
        partUpdated({ type: 'step-start', id: 's1' }),
        partUpdated({ type: 'text', id: 'x2', text: ' Done.' }, ' Done.'),
      ]),
    })
    const events = (await drain(producer.stream)).filter((event) => event.type !== 'usage')
    expect(events.map((event) => event.type)).toEqual(['session.run.step', 'text', 'session.run.step', 'text'])
    expect(events.filter((event) => event.type === 'session.run.step').map((event) => event.data)).toEqual([{ step: 0 }, { step: 1 }])
  })

  it('keeps the legacy result.data.usage override as a fallback', async () => {
    const producer = createSandboxChatProducer({
      events: feed([{ type: 'result', data: { usage: { inputTokens: 9, outputTokens: 4 } } }]),
    })

    expect(await drain(producer.stream)).toEqual([])
    expect(producer.usage?.()).toEqual({ inputTokens: 9, outputTokens: 4 })
  })

  it('persists file/image parts from the stream into the transcript projection', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'text', id: 't1', text: 'see the chart' }, 'see the chart'),
        partUpdated({ type: 'file', id: 'f1', filename: 'out.csv', mediaType: 'text/csv', path: 'outputs/out.csv' }),
        partUpdated({ type: 'image', filename: 'plot.png', mediaType: 'image/png', url: 'data:image/png;base64,AA' }),
        { type: 'result', data: { finalText: 'see the chart' } },
      ]),
    })
    await drain(producer.stream)

    expect(producer.assistantParts?.()).toEqual([
      expect.objectContaining({ type: 'text', text: 'see the chart' }),
      { type: 'file', id: 'f1', filename: 'out.csv', mediaType: 'text/csv', path: 'outputs/out.csv' },
      { type: 'image', filename: 'plot.png', mediaType: 'image/png', url: 'data:image/png;base64,AA' },
    ])
  })

  it('forwards renderable asks and auto-declines non-renderable ones', async () => {
    const declineInteraction = vi.fn(async () => {})
    const producer = createSandboxChatProducer({
      events: feed([interaction('q-1', 'question'), interaction('p-1', 'permission')]),
      declineInteraction,
      log: () => {},
    })
    const events = await drain(producer.stream)

    expect(events).toEqual([
      interaction('q-1', 'question'),
      {
        type: 'notice',
        id: 'auto-declined-p-1',
        noticeKind: 'auto-declined',
        text: 'The agent requested permission approval — auto-declined by policy.',
      },
    ])
    expect(declineInteraction).toHaveBeenCalledTimes(1)
    expect(declineInteraction).toHaveBeenCalledWith('p-1')
    expect(producer.assistantParts?.()).toEqual([
      expect.objectContaining({
        type: 'interaction',
        id: 'q-1',
        status: 'answered',
      }),
      {
        type: 'notice',
        id: 'auto-declined-p-1',
        noticeKind: 'auto-declined',
        text: 'The agent requested permission approval — auto-declined by policy.',
      },
    ])
  })

  it('declines an ask by its content, with the product’s notice', async () => {
    const declineInteraction = vi.fn(async () => {})
    const approve = {
      type: 'interaction',
      data: { request: buildInteractionRequest({ id: 'q-2', kind: 'question', title: 'Approve the pending request?', answerSpec: { fields: [] } }) },
    }
    const producer = createSandboxChatProducer({
      events: feed([interaction('q-1', 'question'), approve]),
      isRenderableInteraction: (kind, request) => kind === 'question' && !/approve/i.test(request.title),
      declinedNotice: (request) => `Skipped "${request.title}": the approval dock decides it.`,
      declineInteraction,
      log: () => {},
    })
    const events = await drain(producer.stream)
    expect(events).toEqual([
      interaction('q-1', 'question'),
      { type: 'notice', id: 'auto-declined-q-2', noticeKind: 'auto-declined', text: 'Skipped "Approve the pending request?": the approval dock decides it.' },
    ])
    expect(declineInteraction).toHaveBeenCalledWith('q-2')
  })

  it('persists and emits the failed auto-decline notice when decline throws', async () => {
    const producer = createSandboxChatProducer({
      events: feed([interaction('p-2', 'permission')]),
      declineInteraction: async () => { throw new Error('broker down') },
      log: () => {},
    })

    const notice = {
      type: 'notice',
      id: 'auto-declined-p-2',
      noticeKind: 'auto-declined',
      text: 'The agent requested permission approval; declining it failed — it will expire on its own.',
    }
    expect(await drain(producer.stream)).toEqual([notice])
    expect(producer.assistantParts?.()).toEqual([notice])
  })

  it('persists and emits the failed auto-decline notice when no decline callback is wired', async () => {
    const producer = createSandboxChatProducer({
      events: feed([interaction('p-3', 'permission')]),
      log: () => {},
    })

    const notice = {
      type: 'notice',
      id: 'auto-declined-p-3',
      noticeKind: 'auto-declined',
      text: 'The agent requested permission approval; declining it failed — it will expire on its own.',
    }
    expect(await drain(producer.stream)).toEqual([notice])
    expect(producer.assistantParts?.()).toEqual([notice])
  })

  it('gates plan asks through isRenderableInteraction while still forwarding questions', async () => {
    const declineInteraction = vi.fn(async () => {})
    const producer = createSandboxChatProducer({
      events: feed([interaction('plan-1', 'plan'), interaction('q-2', 'question')]),
      isRenderableInteraction: (kind) => kind === 'question',
      declineInteraction,
    })

    const events = await drain(producer.stream)
    expect(events).toEqual([
      expect.objectContaining({
        type: 'notice',
        id: 'auto-declined-plan-1',
        noticeKind: 'auto-declined',
      }),
      interaction('q-2', 'question'),
    ])
    expect(declineInteraction).toHaveBeenCalledTimes(1)
    expect(declineInteraction).toHaveBeenCalledWith('plan-1')
  })

  it('persists an explicit cancel outcome without inferring it from disappearance', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        {
          type: 'interaction',
          data: { request: buildInteractionRequest({ id: 'q-1', title: 'Need input', answerSpec: { fields: [] } }) },
        },
        { type: 'interaction.cancel', data: { id: 'q-1', reason: 'timeout' } },
      ]),
    })
    await drain(producer.stream)
    expect(producer.assistantParts?.()).toEqual([expect.objectContaining({
      type: 'interaction',
      id: 'q-1',
      status: 'expired',
      cancelReason: 'timeout',
    })])
  })

  it('forwards and persists live durable plan submissions without a session id', async () => {
    const producer = createSandboxChatProducer({
      events: feed([{
        type: 'plan.submitted',
        data: {
          plan: {
            id: 'plan-1',
            revision: 1,
            body: '1. Research\n2. Execute',
            submittedAt: '2026-07-21T00:00:00.000Z',
          },
        },
      }]),
    })

    expect(await drain(producer.stream)).toEqual([{
      type: 'plan.submitted',
      data: {
        plan: {
          id: 'plan-1',
          revision: 1,
          body: '1. Research\n2. Execute',
          submittedAt: '2026-07-21T00:00:00.000Z',
        },
      },
    }])
    expect(producer.assistantParts?.()).toEqual([{
      type: 'plan',
      planId: 'plan-1',
      revision: 1,
      body: '1. Research\n2. Execute',
      submittedAt: '2026-07-21T00:00:00.000Z',
      status: 'pending',
    }])
  })

  it('promotes a file part exactly once across duplicate stream events and drops the raw url-bearing part', async () => {
    // Real `promoteAgentFilePart` contract: `{ type, path, name, size, mediaType }` —
    // no `id`, no `filename`. `name`/`size` must survive persistence (the #418
    // regression: normalization used to strip both, leaving blank attachment
    // chips and an `undefined` download filename).
    const promoteFilePart = vi.fn(async (raw: Record<string, unknown>) => ({
      succeeded: true as const,
      part: { type: 'file', path: `vault/${raw.filename}`, name: raw.filename, size: 512, mediaType: 'text/csv' },
      key: `attachment:vault/${raw.filename}`,
    }))
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'file', id: 'f1', filename: 'out.csv', url: 'data:text/csv;base64,AA' }),
        // Duplicate re-emission of the same part (same id) — must fold onto
        // the first promotion, not trigger a second one.
        partUpdated({ type: 'file', id: 'f1', filename: 'out.csv', url: 'data:text/csv;base64,AA' }),
      ]),
      promoteFilePart,
    })
    await drain(producer.stream)

    expect(promoteFilePart).toHaveBeenCalledOnce()
    expect(producer.assistantParts?.()).toEqual([
      { type: 'file', path: 'vault/out.csv', name: 'out.csv', size: 512, mediaType: 'text/csv' },
    ])
  })

  it('falls back to persisting the raw file part when promotion reports failure', async () => {
    const promoteFilePart = vi.fn(async () => ({ succeeded: false as const, reason: 'too large' }))
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'file', id: 'f1', filename: 'out.csv', url: 'data:text/csv;base64,AA' }),
      ]),
      promoteFilePart,
    })
    const events = await drain(producer.stream)

    expect(events).toEqual([])
    expect(promoteFilePart).toHaveBeenCalledOnce()
    expect(producer.assistantParts?.()).toEqual([
      { type: 'file', id: 'f1', filename: 'out.csv', url: 'data:text/csv;base64,AA' },
    ])
  })

  it('falls back to the raw file part and keeps draining when the promotion callback throws', async () => {
    const log = vi.fn()
    const promoteFilePart = vi.fn(async () => {
      throw new Error('vault write failed')
    })
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'file', id: 'f1', filename: 'out.csv', url: 'data:text/csv;base64,AA' }),
        partUpdated({ type: 'text', id: 't1', text: 'still here' }, 'still here'),
      ]),
      promoteFilePart,
      log,
    })
    const events = await drain(producer.stream)

    expect(promoteFilePart).toHaveBeenCalledOnce()
    expect(log).toHaveBeenCalledWith(
      '[chat-routes] file part promotion threw',
      expect.objectContaining({ key: 'id:f1', error: 'vault write failed' }),
    )
    expect(events).toEqual([{ type: 'text', text: 'still here' }])
    expect(producer.assistantParts?.()).toEqual([
      { type: 'file', id: 'f1', filename: 'out.csv', url: 'data:text/csv;base64,AA' },
      expect.objectContaining({ type: 'text', text: 'still here' }),
    ])
  })

  it('falls back to the raw file part and keeps draining when the promotion callback throws SYNCHRONOUSLY (not via a rejected promise)', async () => {
    // A non-async callback whose body throws before ever returning a promise —
    // `promote(part)` itself throws, so a bare `.catch` on its return value has
    // nothing to attach to. The producer must wrap the call so this still
    // resolves through the same `{succeeded:false}` path as a rejected promise.
    const log = vi.fn()
    const promoteFilePart = vi.fn((): Promise<never> => {
      throw new Error('sync boom')
    })
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'file', id: 'f1', filename: 'out.csv', url: 'data:text/csv;base64,AA' }),
        partUpdated({ type: 'text', id: 't1', text: 'still here' }, 'still here'),
      ]),
      promoteFilePart,
      log,
    })
    const events = await drain(producer.stream)

    expect(promoteFilePart).toHaveBeenCalledOnce()
    expect(log).toHaveBeenCalledWith(
      '[chat-routes] file part promotion threw',
      expect.objectContaining({ key: 'id:f1', error: 'sync boom' }),
    )
    // The raw part persists (the fallback path) and the stream keeps draining
    // past the synchronous throw instead of the whole generator dying.
    expect(events).toEqual([{ type: 'text', text: 'still here' }])
    expect(producer.assistantParts?.()).toEqual([
      { type: 'file', id: 'f1', filename: 'out.csv', url: 'data:text/csv;base64,AA' },
      expect.objectContaining({ type: 'text', text: 'still here' }),
    ])
  })

  it('invokes promotion (un-memoized) for a file part with neither id nor url', async () => {
    // gtm never skips promotion outright — a part with no id/url still gets
    // routed through the callback, which fails "carries no url" on its own;
    // there is simply nothing to key a memo on, so each occurrence is its own
    // un-memoized attempt.
    const promoteFilePart = vi.fn(async () => ({ succeeded: true as const, part: { type: 'file' } }))
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'file', filename: 'mystery.bin' }),
      ]),
      promoteFilePart,
    })
    await drain(producer.stream)

    expect(promoteFilePart).toHaveBeenCalledOnce()
    expect(producer.assistantParts?.()).toEqual([
      { type: 'file' },
    ])
  })

  it('invokes promotion again (not memoized) on a second keyless occurrence', async () => {
    const promoteFilePart = vi.fn(async () => ({ succeeded: false as const, reason: 'no url' }))
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'file', filename: 'mystery.bin' }),
        partUpdated({ type: 'file', filename: 'mystery.bin' }),
      ]),
      promoteFilePart,
    })
    await drain(producer.stream)

    expect(promoteFilePart).toHaveBeenCalledTimes(2)
  })

  it('persists both promoted parts on the success path for two keyless occurrences, keyed per their own outcome.key (no memo collapse)', async () => {
    let call = 0
    const promoteFilePart = vi.fn(async () => {
      call += 1
      return {
        succeeded: true as const,
        part: { type: 'file', name: `mystery-${call}.bin`, path: `vault/mystery-${call}.bin` },
        key: `attachment:vault/mystery-${call}.bin`,
      }
    })
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'file', filename: 'mystery.bin' }),
        partUpdated({ type: 'file', filename: 'mystery.bin' }),
      ]),
      promoteFilePart,
    })
    await drain(producer.stream)

    expect(promoteFilePart).toHaveBeenCalledTimes(2)
    // Each keyless occurrence is its own un-memoized attempt, so both
    // promoted parts land in the transcript under their own `getPartKey`
    // (here, the outcome's own `key`) rather than one collapsing onto the
    // other's memo entry.
    expect(producer.assistantParts?.()).toEqual([
      { type: 'file', name: 'mystery-1.bin', path: 'vault/mystery-1.bin' },
      { type: 'file', name: 'mystery-2.bin', path: 'vault/mystery-2.bin' },
    ])
  })

  it('persists the substituted part (e.g. a warning notice) on failure, never the raw url-bearing part', async () => {
    const noticePart = { type: 'notice', kind: 'warning', id: 'file-1', text: 'Could not attach out.csv: too large' }
    const promoteFilePart = vi.fn(async () => ({
      succeeded: false as const,
      reason: 'too large',
      part: noticePart,
    }))
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'file', id: 'f1', filename: 'out.csv', url: 'data:text/csv;base64,AA' }),
      ]),
      promoteFilePart,
    })
    await drain(producer.stream)

    expect(promoteFilePart).toHaveBeenCalledOnce()
    expect(producer.assistantParts?.()).toEqual([noticePart])
    // The raw url-bearing part must be absent — it never reaches the transcript.
    const persisted = producer.assistantParts?.() ?? []
    expect(persisted.some((p) => 'url' in p)).toBe(false)
  })

  it('notices and forwards an allowed warning as the sentence written for its code, and drops any other', async () => {
    const harnessWarning = { type: 'warning', data: { code: 'OPENCODE_ERROR',
      message: "opencode execution failed: Model tried to call unavailable tool 'save_fact'. Available tools: bash, edit." } }
    const fileDenied = { type: 'warning', data: { code: 'FILE_DENIED', message: 'Outside workspace /srv/secrets' } }
    const refusal = { type: 'warning', data: { code: 'PAYMENT_REQUIRED', message: 'The account has no balance for this request.' } }
    const producer = createSandboxChatProducer({ events: feed([harnessWarning, fileDenied, refusal]), log: () => {} })
    const sentence = 'The agent was refused access to a file.'
    const denied = { type: 'notice', id: 'warning-1', noticeKind: 'warning', text: sentence }

    expect(onWire(await drain(producer.stream))).toEqual([denied, { type: 'warning', data: { code: 'FILE_DENIED', message: sentence } }])
    expect(producer.assistantParts?.()).toEqual([denied])
  })

  it('keeps visible output before a raw error, appends the plain sentence, and forwards the error without its reason', async () => {
    const rawError = { type: 'error', data: { message: 'upstream reset', retryable: false } }
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'text', id: 't1', text: 'Partial answer' }, 'Partial answer'),
        rawError,
      ]),
      log: () => {},
    })

    const events = await drain(producer.stream)
    expect(onWire(events)).toEqual([
      { type: 'text', text: 'Partial answer' },
      { type: 'text', text: `\n\n---\n${FAILED}` },
      { type: 'error', data: { message: FAILED, retryable: false } },
    ])
    expect(producer.finalText()).toBe(`Partial answer\n\n---\n${FAILED}`)
    expect(producer.assistantParts?.()).toEqual([{ type: 'text', text: `Partial answer\n\n---\n${FAILED}` }])
  })

  it.each(['raw', 'throw'] as const)('errorNotice persists a %s terminal error as an error notice part, never as answer text', async (source) => {
    const answer = 'Partial answer'
    const partial = [partUpdated({ type: 'text', id: 'partial', text: answer }, answer)]
    const rawError = { type: 'error', data: { error: 'model rejected' } }
    const producer = createSandboxChatProducer({
      errorNotice: true,
      events: source === 'raw'
        ? feed([...partial, rawError])
        : throwingFeed(partial, new Error('disconnected')),
    })

    const events = await drain(producer.stream)

    expect(events.filter((event) => event.type === 'text')).toEqual([{ type: 'text', text: answer }])
    const notices = events.filter((event) => event.type === 'notice')
    expect(notices).toEqual([
      expect.objectContaining({ type: 'notice', id: 'error-1', noticeKind: 'error' }),
    ])
    const noticeText = (notices[0] as { text: string }).text
    expect(noticeText).toBe(FAILED)
    expect(events.at(-1)).toMatchObject({ type: 'error' })
    expect(producer.finalText()).toBe(answer)
    // The persisted notice carries a typed reason the operator reports.
    const code = source === 'raw' ? 'sandbox.stream_error' : 'sandbox.stream_failed'
    expect(notices[0]).toMatchObject({ code })
    expect(producer.assistantParts?.()).toEqual([
      expect.objectContaining({ type: 'text', text: answer }),
      { type: 'notice', id: 'error-1', noticeKind: 'error', text: noticeText, code, retryable: true },
    ])
    // The live notice and the error event say the same: this failure offers Try again.
    expect(notices[0]).toMatchObject({ retryable: true })
    expect(events.at(-1)).toMatchObject({ data: { retryable: true } })
  })

  it.each([
    ['a model policy refusal', { code: 'MODEL_REFUSED', message: 'The selected model is outside the allowed models.' }, false],
    ['a funding refusal', { code: 'insufficient_credits', message: 'Payment required' }, false],
    ['a box that says a retry cannot help', { code: 'AGENT_EXECUTION_FAILED', message: 'invalid request', retryable: false }, false],
    ['a runtime failure', { code: 'AGENT_EXECUTION_FAILED', message: 'opencode exited' }, true],
  ])('errorNotice stamps %s with whether it offers Try again, stored, live and on the error event', async (_kind, data, retryable) => {
    const producer = createSandboxChatProducer({ errorNotice: true, events: feed([{ type: 'error', data }]), log: () => {} })
    const events = await drain(producer.stream)
    expect(events.find((event) => event.type === 'notice')).toMatchObject({ noticeKind: 'error', retryable })
    expect(events.at(-1)).toMatchObject({ type: 'error', data: { retryable } })
    expect(producer.assistantParts?.()).toEqual([expect.objectContaining({ type: 'notice', noticeKind: 'error', retryable })])
  })

  it('errorNotice keeps the code a sandbox error event names', async () => {
    const producer = createSandboxChatProducer({
      errorNotice: true,
      events: feed([{ type: 'error', data: { code: 'SECRET_PROFILE_PREPARATION_FAILED', message: 'Secret profile preparation failed' } }]),
    })
    await drain(producer.stream)
    expect(producer.assistantParts?.()).toEqual([
      expect.objectContaining({ type: 'notice', noticeKind: 'error', code: 'SECRET_PROFILE_PREPARATION_FAILED',
        text: FAILED }),
    ])
  })

  it.each(['raw', 'throw'] as const)('keeps partial answers and structured %s errors without diagnostic text', async (source) => {
    const answer = 'Partial answer. The sandbox agent returned an error before producing a visible answer.\n\nError: quoted example'
    const partial = [partUpdated({ type: 'text', id: 'partial', text: answer }, answer)]
    const rawError = { type: 'error', data: { code: 'provider_quota_exhausted', message: 'provider quota exhausted' } }
    const producer = createSandboxChatProducer({
      includeErrorText: false,
      events: source === 'raw'
        ? feed([...partial, rawError])
        : throwingFeed(partial, new Error('disconnected')),
    })

    const events = await drain(producer.stream)

    expect(events.filter((event) => event.type === 'text')).toEqual([{ type: 'text', text: answer }])
    expect(events.at(-1)).toMatchObject({ type: 'error' })
    expect(producer.finalText()).toBe(answer)
    expect(producer.assistantParts?.().filter((part) => part.type === 'text')).toEqual([
      expect.objectContaining({ text: answer }),
    ])
  })

  it('emits the normalized provider quota code after every configured model fails', async () => {
    const opened: string[] = []
    const quotaMessage =
      'opencode execution failed: No provider served model "claude-fable-5" (provider_quota_exhausted)... (exit code 1)'
    const producer = createSandboxChatProducer({
      model: 'claude-fable-5',
      fallbackModels: ['glm-5.3'],
      openEvents: ({ model }) => {
        opened.push(model)
        return feed([{ type: 'error', data: { message: quotaMessage } }])
      },
      log: () => {},
    })

    const events = await drain(producer.stream)
    const structuredError = events.at(-1) as {
      type: string
      data: { code: string }
    }

    expect(opened).toEqual(['claude-fable-5', 'glm-5.3'])
    expect(structuredError).toMatchObject({
      type: 'error',
      data: { code: 'provider_quota_exhausted' },
    })
  })

  it('settles a dangling tool live and in persistence when a raw error arrives', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'tool', id: 'call-2', tool: 'search', state: { status: 'running', input: { q: 'x' } } }),
        { type: 'error', data: { message: 'stream failed' } },
      ]),
    })

    const events = await drain(producer.stream)
    expect(onWire(events)).toEqual([
      { type: 'tool_call', call: { toolCallId: 'call-2', toolName: 'search', args: { q: 'x' } } },
      expect.objectContaining({ type: 'text' }),
      {
        type: 'tool_result',
        toolCallId: 'call-2',
        toolName: 'search',
        outcome: {
          ok: false,
          message: 'Tool did not report a terminal result before the assistant turn completed.',
        },
      },
      { type: 'error', data: { message: FAILED, retryable: true } },
    ])
    expect(producer.assistantParts?.()).toEqual([
      expect.objectContaining({
        type: 'tool',
        id: 'call-2',
        state: {
          status: 'error',
          input: { q: 'x' },
          error: 'Tool did not report a terminal result before the assistant turn completed.',
          metadata: {
            terminalized: true,
            terminalReason: 'missing-tool-terminal',
          },
        },
      }),
      expect.objectContaining({ type: 'text' }),
    ])
  })

  it('terminalizes each dangling tool only once when error is followed by done', async () => {
    const producer = createSandboxChatProducer({
      events: feed([
        partUpdated({ type: 'tool', id: 'call-3', tool: 'search', state: { status: 'running', input: {} } }),
        { type: 'error', data: { message: 'failed' } },
        { type: 'done', data: {} },
      ]),
    })

    const events = await drain(producer.stream)
    expect(events.filter((event) => event.type === 'tool_result')).toHaveLength(1)
    expect(events.at(-1)).toEqual({ type: 'done', data: {} })
  })

  it('catches a severed stream, persists partial content, and emits a structured failure normally', async () => {
    const logged: Array<{ message: string; meta?: Record<string, unknown> }> = []
    const streamError = Object.assign(new Error('socket severed'), {
      streamMessage: 'sandbox stream disconnected',
      diagnostics: { sessionId: 's-1', lastEventId: 'evt-9' },
    })
    const producer = createSandboxChatProducer({
      events: throwingFeed([
        partUpdated({ type: 'text', id: 't1', text: 'Partial' }, 'Partial'),
        partUpdated({ type: 'tool', id: 'call-4', tool: 'fetch', state: { status: 'running', input: {} } }),
      ], streamError),
      log: (message, meta) => { logged.push({ message, meta }) },
    })

    const events = await drain(producer.stream)
    const structuredError = events.at(-1) as { type: string; data: Record<string, unknown> }
    expect(events.filter((event) => event.type === 'tool_result')).toEqual([
      expect.objectContaining({
        toolCallId: 'call-4',
        outcome: expect.objectContaining({ ok: false }),
      }),
    ])
    expect(structuredError.type).toBe('error')
    // The person reads the plain sentence; the support details stay in the server log, logged once with the session.
    expect(onWire(structuredError.data)).toEqual({ message: FAILED, code: 'sandbox.stream_failed', retryable: true })
    expect(logged.map((entry) => entry.message)).toEqual(['[chat-routes] turn failure withheld from the person'])
    expect(logged[0]?.meta).toMatchObject({ failureClass: 'runtime_failure', sessionId: 's-1', error: 'sandbox stream disconnected' })
    const failureNote = String(logged[0]?.meta?.failureNote)
    expect(failureNote).toContain('sandbox stream disconnected')
    expect(failureNote).toContain('"lastEventId":"evt-9"')
    expect(producer.finalText()).toBe(`Partial\n\n---\n${FAILED}`)
    expect(producer.assistantParts?.()).toEqual([
      expect.objectContaining({ type: 'text', text: `Partial\n\n---\n${FAILED}` }),
      expect.objectContaining({
        type: 'tool',
        id: 'call-4',
        state: expect.objectContaining({ status: 'error', metadata: expect.objectContaining({ terminalized: true }) }),
      }),
    ])
  })

  it('finalizes pending interactions as expired on error and answered on clean completion', async () => {
    const failed = createSandboxChatProducer({
      events: feed([interaction('q-expired', 'question'), { type: 'error', data: { message: 'failed' } }]),
    })
    await drain(failed.stream)
    expect(failed.assistantParts?.()).toContainEqual(expect.objectContaining({
      type: 'interaction',
      id: 'q-expired',
      status: 'expired',
    }))

    const clean = createSandboxChatProducer({
      events: feed([interaction('q-answered', 'question'), { type: 'done', data: {} }]),
    })
    await drain(clean.stream)
    expect(clean.assistantParts?.()).toContainEqual(expect.objectContaining({
      type: 'interaction',
      id: 'q-answered',
      status: 'answered',
    }))
  })

  it('still drops malformed interactions while forwarding valid cancel events', async () => {
    const log = vi.fn()
    const producer = createSandboxChatProducer({
      events: feed([
        { type: 'interaction', data: {} },
        { type: 'interaction.cancel', data: { id: 'q-1', reason: 'timeout' } },
      ]),
      log,
    })

    expect(await drain(producer.stream)).toEqual([
      { type: 'interaction.cancel', data: { id: 'q-1', reason: 'timeout' } },
    ])
    expect(log).toHaveBeenCalledOnce()
  })
})
