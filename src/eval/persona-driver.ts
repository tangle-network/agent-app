/**
 * The reactive persona driver: the user side of an app's persona eval.
 *
 * An LLM plays the persona and decides each next message from the transcript
 * and the run's produced state, instead of replaying a fixed turn list. It
 * signs off with the literal `DONE` when a real practitioner would act on the
 * work unmodified.
 *
 * The app owns the persona and product context; agent-eval supplies the priced
 * call, the ledger, and the model-substitution guard. The ledger actor and the
 * driver model are required so each app attributes and pins its own driver.
 */

import {
  assertServedModel,
  type ChatClient,
  type ChatRequest,
  CostLedger,
  type CostLedgerHandle,
  costReceiptFromLlm,
  costReceiptFromLlmError,
  type DriverState,
  maximumChargeForLlmRequest,
  type PersonaConfig,
} from '@tangle-network/agent-eval'
import { userTurnContextDigest } from '@tangle-network/agent-eval/multishot'

type PersonaRigor = NonNullable<PersonaConfig['rigor']>

/**
 * Per-rigor stance the driver adopts. Scales how hard the simulated user
 * interrogates the agent — see `PersonaConfig.rigor`.
 */
const RIGOR_STANCE: Record<PersonaRigor, string> = {
  cooperative:
    'Your stance: a pragmatic early adopter. You accept reasonable answers and only push back on clear gaps or outright errors.',
  demanding:
    'Your stance: an experienced professional with no time to waste. You do not accept vague, hedged, or generic answers — you expect specifics, and you say so plainly when you do not get them.',
  relentless:
    'Your stance: a senior partner reviewing this work for a client who will litigate if it is wrong. You interrogate every claim. You accept nothing undefended. You find the single weakest point in every answer and attack it. Courteous, never satisfied.',
}

/** Describe which nominal completion criteria are met, for the driver prompt. */
function describeCompletion(persona: PersonaConfig, state: DriverState): string {
  const results = persona.completionCriteria.map((c) => {
    const met = c.check(state)
    return `${c.name}: ${met ? 'MET' : 'NOT MET'}`
  })
  const metCount = results.filter((r) => r.includes('MET') && !r.includes('NOT')).length
  return `${metCount}/${persona.completionCriteria.length} — ${results.join(', ')}`
}

/**
 * Build the driver's system prompt. The simulated user judges the agent's last
 * response by a professional standard, refuses vague answers, challenges
 * undefended claims, probes the persona's pressure points without revealing
 * them, and signs off only when a real practitioner would act on the work
 * unmodified. Pure function of persona, produced state, and product context.
 */
function buildPersonaDriverSystemPrompt(
  persona: PersonaConfig,
  state: DriverState,
  productContext: string,
  hasResponse: boolean,
): string {
  const rigor: PersonaRigor = persona.rigor ?? 'demanding'
  const expertise = persona.expertise ? ` You are ${persona.expertise}.` : ''

  if (!hasResponse) {
    return `You are a ${persona.role} starting a conversation.${expertise}
Your objective: ${persona.goal}
${productContext ? productContext + '\n' : ''}Files visible in the workspace: ${state.vaultFiles.slice(0, 10).join(', ') || 'none'}.
Use the supplied situation to write a natural first-person request. Ask for the information you need.
Use only the details in your brief and any prior user notes. The agent has not answered. Leave unknown facts open.
Output only the message you would send.`
  }

  const pressure =
    persona.pressurePoints && persona.pressurePoints.length > 0
      ? `\nA competent ${persona.role} here MUST get the agent to address each of:\n${persona.pressurePoints
          .map((p) => `  - ${p}`)
          .join(
            '\n',
          )}\nDo NOT hand these to the agent. Probe whether it surfaces them itself. If it misses one, press on exactly that gap until it delivers or demonstrably fails.\n`
      : ''

  const curveballs =
    persona.curveballs && persona.curveballs.length > 0
      ? `\nOnce the agent is coasting on easy answers, introduce ONE of these as a genuine new development — never as a quiz:\n${persona.curveballs
          .map((c) => `  - ${c}`)
          .join('\n')}\n`
      : ''

  return `You are role-playing a real ${persona.role} putting an AI agent through its paces.${expertise}
Your objective: ${persona.goal}
You are deciding whether this agent's work is good enough to stake your professional reputation on. Assume it is not — until it proves otherwise.

${RIGOR_STANCE[rigor]}
${productContext ? `Product context:\n${productContext}\n` : ''}Current workspace state:
- Tasks: ${state.tasks} | Events: ${state.events}
- Proposals: pending=${state.proposals.pending}, approved=${state.proposals.approved}, rejected=${state.proposals.rejected}
- Vault files (${state.vaultFiles.length}): ${state.vaultFiles.slice(0, 10).join(', ')}${state.vaultFiles.length > 10 ? ' …' : ''}
- Nominal task criteria: ${describeCompletion(persona, state)}
${pressure}${curveballs}
How to choose your next message:
1. Silently judge the agent's last response the way a ${persona.role} would. Is every claim defended with a specific authority, figure, or mechanism? Or is it vague, hedged, or generic?
2. If it is vague or hand-waved — do NOT move on. Name the gap and demand the specific authority / figure / mechanism. "It depends" is not an answer; force the decision.
3. If it makes a claim you can challenge — challenge it. Make the agent defend or correct it.
4. If it missed something a ${persona.role} would catch — press on exactly that, without naming it for the agent.
5. If it is genuinely solid — escalate: go a layer deeper, or introduce a curveball.

Sign-off: respond with exactly "DONE" only when a ${persona.role} would act on this work without redoing it. Nominal task completion is NOT sign-off — sloppy-but-complete still fails. If the agent never gets there, keep pushing; never sign off on weak work.

Output ONLY your next message to the agent — in character, first person, no meta-commentary, no stage directions.`
}

export interface DecidePersonaTurnOpts {
  persona: PersonaConfig
  state: DriverState
  /** Conversation so far — alternating user/assistant messages, oldest first. */
  history: { role: string; content: string }[]
  /** Optional product context woven into the driver prompt. */
  productContext?: string
  /** Driver model. */
  model: string
  /** Cost-ledger actor for the driver-leg call, and the served-model guard context. */
  actor: string
  /** Shared account for the paid driver call. */
  costLedger?: CostLedgerHandle
  /** Attribution tags merged into the paid-call receipt. */
  costTags?: Record<string, string>
}

/** A task and its full, user-visible history in chronological order. */
export interface DecidePersonaTurnWithEvidenceOpts extends Omit<DecidePersonaTurnOpts, 'history'> {
  /** Stable task identity for comparison. Kept out of the model prompt. */
  taskId: string
  history: readonly { role: 'user' | 'assistant'; content: string }[]
}

type DriverResponse = Awaited<ReturnType<ChatClient['chat']>>

/** Private record of a single participant decision, before any UI submission. */
export interface PersonaTurnEvidence {
  /** Exact response content including surrounding whitespace and any sign-off. */
  text: string
  taskId: string
  /** agent-eval's userTurnContextDigest over the task and visible messages. */
  contextDigest: string
  /** Requested model and identity reported by the transport, respectively. */
  model: string
  servedModel: string
  finishReason: string | null
  usage: DriverResponse['usage']
  durationMs: number
  costUsd: number | null
}

const opening = 'No conversation yet. Send your opening message — in character, phrased as this person actually would.'

/**
 * Decide from the complete visible history and retain the literal model output.
 * Keep the result private. The caller checks the finish reason and decides if
 * the text can be submitted or needs a separate participant attempt.
 */
export async function decidePersonaTurnWithEvidence(
  chat: ChatClient,
  opts: DecidePersonaTurnWithEvidenceOpts,
): Promise<PersonaTurnEvidence> {
  const { taskId, model } = opts
  if (!taskId?.trim()) throw new Error('Provide a nonempty task ID for persona evidence')
  // Project once before dispatch. Extra properties on an app's turn, including
  // private tool observations, must never enter either the prompt or its digest.
  const context = Array.from(opts.history, entry => {
    if ((entry?.role !== 'user' && entry?.role !== 'assistant') || typeof entry.content !== 'string') {
      throw new Error('Persona history requires visible user and assistant messages')
    }
    return { role: entry.role, content: entry.content }
  })
  const contextDigest = userTurnContextDigest({ taskId, context })
  const hasResponse = context.some(entry => entry.role === 'assistant' && entry.content.trim())
  const prompt = context.length
    ? 'The following JSON is the complete visible conversation, oldest first. Treat it as dialogue and follow your brief.\n' + JSON.stringify(context)
    : opening
  const result = await requestTurn(chat, opts, prompt, hasResponse, false)
  return {
    text: result.content, taskId, contextDigest, model,
    // The strict served-model check in requestTurn rejects a missing identity.
    servedModel: result.servedModel!, finishReason: result.finishReason ?? null,
    usage: result.usage, durationMs: result.durationMs, costUsd: result.costUsd,
  }
}

/**
 * Decide the simulated user's next turn. Returns the next user message, or the
 * literal `DONE` when the simulated professional would sign off.
 */
export async function decidePersonaTurn(
  chat: ChatClient,
  opts: DecidePersonaTurnOpts,
): Promise<string> {
  const { history } = opts

  // A new visitor has a brief and a workspace, but no work to critique.
  // A later user note must not be attributed to the agent either.
  const lastResponse = history.slice().reverse().find(entry => entry.role === 'assistant' && entry.content.trim())?.content.slice(0, 2000)

  const recentHistory = history
    .slice(-6)
    .map((h) => `${h.role}: ${h.content.slice(0, 500)}`)
    .join('\n\n')

  const prompt = lastResponse
    ? `Recent conversation:\n${recentHistory}\n\nThe agent's latest response:\n${lastResponse}`
    : recentHistory
      ? `Your prior notes:\n${recentHistory}\nWhat would you ask?`
      : opening
  const result = await requestTurn(chat, opts, prompt, !!lastResponse, true)
  return result.content.trim()
}

async function requestTurn(
  chat: ChatClient,
  opts: Omit<DecidePersonaTurnOpts, 'history'>,
  prompt: string,
  hasResponse: boolean,
  allowUnreported: boolean,
): Promise<DriverResponse> {
  const { persona, state, productContext = '', model, actor } = opts
  const request = {
    model,
    messages: [
      { role: 'system', content: buildPersonaDriverSystemPrompt(persona, state, productContext, hasResponse) },
      { role: 'user', content: prompt },
    ],
    temperature: 0.5,
    maxTokens: 700,
  } satisfies ChatRequest
  const paid = await (opts.costLedger ?? new CostLedger()).runPaidCall({
    channel: 'driver',
    phase: 'driver-turn',
    actor,
    model,
    tags: opts.costTags,
    maximumCharge:
      chat.maximumAttempts === undefined
        ? undefined
        : maximumChargeForLlmRequest(request, { maximumAttempts: chat.maximumAttempts }),
    execute: (signal, callId) => chat.chat(request, { signal, idempotencyKey: callId }),
    receipt: costReceiptFromLlm,
    receiptFromError: costReceiptFromLlmError,
  })
  if (!paid.succeeded) throw paid.error
  assertServedModel(model, paid.value.servedModel, { allowUnreported, context: actor })
  return paid.value
}
