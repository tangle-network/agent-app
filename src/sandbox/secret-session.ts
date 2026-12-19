import { ValidationError, type SandboxInstance } from '@tangle-network/sandbox'

type Backend = Parameters<SandboxInstance['prepareSecretProfileRevision']>[0]['backend']
type SessionBackend = NonNullable<Parameters<SandboxInstance['createSession']>[0]['backend']>
type Pins = Awaited<ReturnType<SandboxInstance['prepareSecretProfileRevision']>>

/**
 * The secret-isolated session a chat's secret turns run in. The Sandbox refuses a turn that carries
 * `runtimeSecrets` unless it names an existing isolated session and a receipt prepared for its exact backend
 * (agent-container `agents-stream-secret-admission.ts`), and a plain session can never become isolated. A chat
 * keeps its plain session id; its secret turns run in this one. Creative's isolated sessions use the same name.
 */
export function secretSessionId(sessionId: string): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(sessionId)) throw new Error('The chat session id cannot name an isolated session')
  return `profile-${sessionId}`
}

// The runtime refuses these imports before it creates the destination: a source with nothing to import. Any
// other refusal may leave partial state, and a session started without the chat's history would answer
// without its context, so the turn fails instead.
const NOTHING_TO_IMPORT = new Set([
  'Source OpenCode session has no settled native history',
  'Source OpenCode native history is empty; supply ordered conversationHistory instead',
])

/** Create the isolated session when it is missing, carrying the plain session's native history. */
async function ensureSecretSession(box: SandboxInstance, input: { sessionId: string; importFrom?: string; backend: SessionBackend }) {
  if (await box.session(input.sessionId).status()) return
  const options = { sessionId: input.sessionId, retention: 'workspace' as const, backend: input.backend }
  const source = input.importFrom ? await box.session(input.importFrom).status() : null
  let created: Awaited<ReturnType<SandboxInstance['createSession']>>
  try {
    created = await box.createSession(source ? { ...options, importFromSessionId: input.importFrom } : options)
  } catch (error) {
    if (!(source && error instanceof ValidationError && NOTHING_TO_IMPORT.has(error.message))) throw error
    created = await box.createSession(options)
  }
  if (created.info.id !== input.sessionId) throw new Error('The isolated session was created under another id')
}

/**
 * Create the turn's isolated session if needed and prepare the exact backend it will send. The pins bind this
 * backend: a changed tool, secret or prompt needs a new receipt, so they are prepared per send, never cached.
 */
export async function prepareSecretTurn(box: SandboxInstance, input: { sessionId: string; importFrom?: string; backend: Backend }):
  Promise<Pick<Pins, 'expectedPublicProfileRequestDigest' | 'expectedSecretProfileReceipt'>> {
  // The session declaration names the isolation; the turn's secret values travel only with the prepared turn.
  const { runtimeSecrets: _secrets, ...declaration } = input.backend as Backend & { runtimeSecrets?: unknown }
  await ensureSecretSession(box, { ...input, backend: declaration as SessionBackend })
  const prepared = await box.prepareSecretProfileRevision({ sessionId: input.sessionId, backend: input.backend })
  if (!/^sha256:[a-f0-9]{64}$/.test(prepared.expectedPublicProfileRequestDigest)
    || !/^hmac-sha256:[a-f0-9]{64}$/.test(prepared.expectedSecretProfileReceipt)) {
    throw new Error('The isolated session returned an invalid profile receipt')
  }
  return {
    expectedPublicProfileRequestDigest: prepared.expectedPublicProfileRequestDigest,
    expectedSecretProfileReceipt: prepared.expectedSecretProfileReceipt,
  }
}
