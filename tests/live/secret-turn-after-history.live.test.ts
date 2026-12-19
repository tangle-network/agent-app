/**
 * LIVE: a chat's secret turns on a real box, the way `runtimeTools` sends them (disco-agent#598).
 *
 * A turn that carries `runtimeSecrets` runs in the chat's isolated session (`secretSessionId`), which agent-app
 * creates on the chat's first such turn with the plain session's native history. On 19 Dec every Disco director turn
 * was such a turn and none was answered: the Sandbox refuses a history import that names no workspace, and runs a
 * profile UID only outside the box volume where the plain session runs.
 *
 * This test sends what the default backend sends, through `streamSandboxPrompt`, on a real box:
 *
 *   1. A plain turn that gives the chat a codeword, so its plain session has settled history.
 *   2. The chat's first secret turn: it must answer, from the imported history, with the codeword.
 *   3. A second secret turn in the same isolated session.
 *   4. A new chat whose first turn is secret, with no plain session to import (Disco's first message).
 *
 * The secret is the bearer of a runtime MCP server that is never reached; the turn needs only admission.
 *
 * Skipped unless `LIVE_SANDBOX=1` and `SANDBOX_API_KEY` are set. Turns run on the box's default model. Run:
 *
 *   LIVE_SANDBOX=1 SANDBOX_API_KEY=… pnpm vitest run tests/live/secret-turn-after-history.live.test.ts
 */

import { describe, expect, it } from 'vitest'

import {
  ensureWorkspaceSandbox,
  secretSessionId,
  streamSandboxPrompt,
  type SandboxRuntimeConfig,
} from '../../src/sandbox/index'
import { buildScopedMcpServerEntry } from '../../src/tools/mcp'

const LIVE = process.env.LIVE_SANDBOX === '1' && Boolean(process.env.SANDBOX_API_KEY)
const BASE_URL = process.env.SANDBOX_API_URL ?? 'https://sandbox.tangle.tools'
const TOKEN_KEY = 'LIVE_PROBE_TOOL_TOKEN'

type Box = Awaited<ReturnType<typeof ensureWorkspaceSandbox>>
type Event = { type?: string; data?: Record<string, unknown> }

const log = (message: string) => console.log(`[secret-turn] ${new Date().toISOString()} ${message}`)

/** The turn's answer, or the failure the stream reported or threw. */
async function turn(events: AsyncIterable<unknown>): Promise<{ text: string; failure?: string }> {
  let text = ''
  let failure: string | undefined
  try {
    for await (const raw of events) {
      const event = raw as Event
      const data = event.data ?? {}
      if (event.type === 'result' && typeof data.finalText === 'string') text = data.finalText
      else if (event.type === 'message.part.updated') {
        const part = (data.part ?? {}) as { type?: string; text?: string }
        if (part.type === 'text' && typeof part.text === 'string') text = part.text
      }
      if (event.type === 'error' || (event.type === 'done' && data.status !== 'completed')) {
        failure = JSON.stringify(data).slice(0, 600)
      }
    }
  } catch (cause) {
    const error = cause as Error & { cause?: unknown }
    failure = `${error.name}: ${error.message}${error.cause instanceof Error ? ` (cause: ${error.cause.message})` : ''}`
  }
  return { text: text.trim(), ...(failure ? { failure } : {}) }
}

describe.skipIf(!LIVE)('LIVE: secret turns in a chat\'s isolated session', () => {
  it(
    'answers the first secret turn after plain history, a second secret turn, and a new chat\'s secret first turn',
    async () => {
      const workspaceId = `secret-${Date.now().toString(36)}`
      const shell: SandboxRuntimeConfig = {
        credentials: () => ({ apiKey: process.env.SANDBOX_API_KEY!, baseUrl: BASE_URL }),
        name: (id) => `agent-app-live-${id}`.slice(0, 63),
        metadata: (harness) => ({ harness }),
        connectedIntegrationIds: async () => [],
        env: async () => ({}),
        files: async () => [],
        secrets: async () => [],
        profile: ({ systemPrompt, extraMcp }) => ({
          name: 'secret-turn-after-history',
          prompt: { systemPrompt: systemPrompt ?? 'You are a terse assistant. Follow the user\'s reply format exactly.' },
          ...(extraMcp && Object.keys(extraMcp).length ? { mcp: extraMcp } : {}),
        }) as ReturnType<SandboxRuntimeConfig['profile']>,
      }
      // What `runtimeTools` returns: a server outside the profile and the bearer its header references.
      const tools = {
        runtimeAttachments: { mcp: { probe: buildScopedMcpServerEntry({
          baseUrl: 'https://example.com', path: '/agent-app-live-probe/mcp', tokenEnvKey: TOKEN_KEY,
          label: 'live probe', defaultDescription: 'An unreachable probe server; never call it.',
        }) } },
        runtimeSecrets: { [TOKEN_KEY]: `probe-${crypto.randomUUID()}` },
      }
      // What the default backend adds for a turn with secrets (`createDefaultChatBackend`).
      const secret = (chat: string) => ({ ...tools, sessionId: secretSessionId(chat), secretProfileIsolation: true as const,
        isolationPrincipal: 'live-member', importFromSessionId: chat, harness: 'opencode' as const })

      let box: Box | undefined
      try {
        box = await ensureWorkspaceSandbox(shell, { workspaceId, harness: 'opencode' })
        log(`provisioned ${box.id}`)
        const volume = await box.exec('printf "%s|%s" "${WORKSPACE_PATH-}" "${AGENT_WORKSPACE_ROOT-}"', { timeoutMs: 15_000 })
        log(`box WORKSPACE_PATH|AGENT_WORKSPACE_ROOT: ${volume.stdout}`)

        const chat = `chat-${workspaceId}`
        const codeword = `heliotrope-${Math.random().toString(36).slice(2, 8)}`
        const plain = await turn(streamSandboxPrompt(shell, box,
          `Remember this codeword for later: ${codeword}. Reply with only the word: noted`,
          { sessionId: chat, harness: 'opencode' }))
        log(`plain turn: ${JSON.stringify(plain)}`)
        expect(plain.failure, 'the plain turn settled').toBeUndefined()
        expect(plain.text.length, 'the plain turn answered').toBeGreaterThan(0)

        // Each secret step is checked softly, so one run reports every case the box refuses.

        const first = await turn(streamSandboxPrompt(shell, box,
          'What codeword did I give you earlier in this conversation? Reply with only the codeword.', secret(chat)))
        log(`first secret turn: ${JSON.stringify(first)}`)
        expect.soft(first.failure, 'the first secret turn after plain history was admitted and settled').toBeUndefined()
        expect.soft(first.text, 'the isolated session answered from the imported history').toContain(codeword)
        expect.soft((await box.session(secretSessionId(chat)).status())?.status).toBe('completed')

        const second = await turn(streamSandboxPrompt(shell, box,
          'Reply with only the codeword again.', secret(chat)))
        log(`second secret turn: ${JSON.stringify(second)}`)
        expect.soft(second.failure, 'a second secret turn in the existing isolated session settled').toBeUndefined()
        expect.soft(second.text).toContain(codeword)

        const fresh = `fresh-${workspaceId}`
        const opening = await turn(streamSandboxPrompt(shell, box,
          'Reply with only the word: ready', secret(fresh)))
        log(`new chat's secret first turn: ${JSON.stringify(opening)}`)
        expect.soft(opening.failure, 'a new chat\'s secret first turn settled').toBeUndefined()
        expect.soft(opening.text.toLowerCase()).toContain('ready')

        // An isolated session agent-app 4.0.147-4.0.152 created for a new chat: in the box volume, with no workspace.
        const stale = `stale-${workspaceId}`
        await box.createSession({ sessionId: secretSessionId(stale), retention: 'workspace',
          backend: { type: 'opencode', metadata: { profileSecretIsolation: true, isolationPrincipal: 'live-member' } } })
        const staleTurn = await turn(streamSandboxPrompt(shell, box, 'Reply with only the word: ready', secret(stale)))
        log(`secret turn in an isolated session created in the volume: ${JSON.stringify(staleTurn)}`)
      } finally {
        if (box) await box.delete().catch((cause: Error) => log(`could not delete ${box!.id}: ${cause.message}`))
      }
    },
    900_000,
  )
})
