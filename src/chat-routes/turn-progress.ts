/**
 * Turn progress: the real stage a chat turn is in, on the turn stream.
 *
 * A turn can spend seconds before its first answer token: authorization, the
 * conversation load, the single-flight lock, the product's pre-turn work, a
 * sandbox, the harness and the model's first token. `session.run.phase` events
 * name those stages as they happen, so a chat shows where the turn is instead
 * of a spinner.
 *
 * A client that sends {@link TURN_PROGRESS_HEADER} gets the response stream as
 * soon as the route has parsed the body and `authorize` has admitted the
 * caller. Authorization never runs inside the stream: every refusal it makes
 * (400, 401, 402, 403, 404, 429) is a plain HTTP response, so an unadmitted
 * caller sees no stage, holds no stream and starts no work. After admission,
 * anything the route answers with a non-stream response (a held lock's 409, a
 * gate's own response, a handoff, a failure) arrives as one
 * {@link TURN_RESPONSE_EVENT} carrying that response's status, headers and
 * body, and {@link settleTurnResponse} turns it back into the `Response` the
 * caller already handles. A client that does not send the header gets exactly
 * the responses it got before.
 *
 * The separate opt-in host-control envelope starts after identity/editor/thread
 * authorization, before paid admission. Its control event grants no execution
 * permission. Full admission still precedes accepted progress and all execution;
 * a later refusal is carried by turn.response. Legacy callers are unchanged.
 *
 * Product work that only an admitted turn may do (resolving its profile and
 * model, any write) belongs in `prepareTurn`, which runs after admission and,
 * on a progress-first stream, inside it with its own named stages.
 * `tests/chat-routes/authorize-before-stream.test.ts` is the gate that keeps
 * every shared route behind its `authorize`.
 *
 * Browser-safe and import-free: the server route and the web client share it.
 */

/** Request header that asks for a progress-first turn stream. */
export const TURN_PROGRESS_HEADER = 'x-turn-progress'
/** The only value of {@link TURN_PROGRESS_HEADER}. The route echoes it on a progress-first response. */
export const TURN_PROGRESS_FIRST = 'first'

/** Opt in to the hosted invocation's identity envelope before paid admission. */
export const TURN_HOST_CONTROL_HEADER = 'x-turn-host-control'
export const TURN_HOST_CONTROL_FIRST = 'first'
/** A control address, never paid admission, execution authority or assistant content. */
export const TURN_HOST_CONTROL_EVENT = 'turn.host.control'
export interface TurnHostControlTarget {
  hostId: string
  workspaceId: string
  threadId: string
  clientTurnId?: string
  retryAttemptId?: string
}
export type TurnHostControlEvent = { type: typeof TURN_HOST_CONTROL_EVENT; data: TurnHostControlTarget }

/** Validate the envelope without interpreting its opaque host id as authority. */
export function isTurnHostControlEvent(value: unknown): value is TurnHostControlEvent {
  const event = value as Partial<TurnHostControlEvent> | null
  const target = event?.data
  return event?.type === TURN_HOST_CONTROL_EVENT && !!target
    && [target.hostId, target.workspaceId, target.threadId].every(value => typeof value === 'string' && !!value.trim())
    && [target.clientTurnId, target.retryAttemptId].every(value => value === undefined || typeof value === 'string' && !!value.trim())
}

/** Stream event naming the turn's current stage. Non-terminal and never turn content. */
export const TURN_PHASE_EVENT = 'session.run.phase'

/**
 * Stages the shared route emits before the producer runs. Products add their
 * own (a sandbox product emits `provisioning`, `starting`,
 * `awaiting-first-token`).
 * - `accepted`: the caller is admitted; the conversation and the lock are loading.
 * - `preparing`: the turn holds its lock; the product's pre-turn work is running.
 */
export type TurnRoutePhase = 'accepted' | 'preparing'

/** The data of a {@link TURN_PHASE_EVENT}. */
export type TurnPhaseData = {
  /** Stage id: a {@link TurnRoutePhase} or a product's own stage. */
  phase: string
  /** Text the client shows verbatim. */
  message: string
  /** A keepalive for the current stage rather than a new stage. */
  heartbeat?: boolean
  /** Milliseconds since the current wait began. */
  elapsedMs?: number
  /** Milliseconds since the server received the request. */
  sinceRequestMs?: number
}

/** A {@link TURN_PHASE_EVENT} as it crosses the wire. */
export type TurnPhaseEvent = { type: typeof TURN_PHASE_EVENT; data: TurnPhaseData }

/** Default text for the route's own stages. Products override it through `createChatTurnRoutes({ progressMessages })`. */
export const TURN_ROUTE_PHASE_MESSAGES: Record<TurnRoutePhase, string> = {
  accepted: 'Loading your conversation…',
  preparing: 'Preparing the agent…',
}

/** Build a {@link TURN_PHASE_EVENT}. */
export function buildTurnPhaseEvent(
  phase: string,
  message: string,
  opts: { heartbeat?: boolean; elapsedMs?: number; sinceRequestMs?: number } = {},
): TurnPhaseEvent {
  return {
    type: TURN_PHASE_EVENT,
    data: {
      phase,
      message,
      ...(opts.heartbeat ? { heartbeat: true } : {}),
      ...(typeof opts.elapsedMs === 'number' ? { elapsedMs: opts.elapsedMs } : {}),
      ...(typeof opts.sinceRequestMs === 'number' ? { sinceRequestMs: opts.sinceRequestMs } : {}),
    },
  }
}

/** True for a {@link TURN_PHASE_EVENT} with a usable `phase` and `message`. */
export function isTurnPhaseEvent(event: unknown): event is TurnPhaseEvent {
  if (!event || typeof event !== 'object') return false
  const candidate = event as { type?: unknown; data?: { phase?: unknown; message?: unknown } }
  return candidate.type === TURN_PHASE_EVENT
    && typeof candidate.data?.phase === 'string'
    && typeof candidate.data?.message === 'string'
}

/**
 * Stream event carrying the turn's intent line: one plain sentence, written by
 * a fast model call at admission, saying what the agent is about to do ("Looking
 * at your three competitors' pricing pages, then I'll draft the comparison.").
 * A client shows it as a labeled status line, never as the answer, until the
 * turn's first answer text replaces it. It narrates intent; it never answers
 * or acts. Non-terminal and never turn content; at most one per turn.
 */
export const TURN_INTENT_EVENT = 'session.run.intent'

/** The data of a {@link TURN_INTENT_EVENT}. */
export type TurnIntentData = {
  /** The sentence, shown verbatim. */
  text: string
  /** Milliseconds since the server received the request. */
  sinceRequestMs?: number
}

/** A {@link TURN_INTENT_EVENT} as it crosses the wire. */
export type TurnIntentEvent = { type: typeof TURN_INTENT_EVENT; data: TurnIntentData }

/** True for a {@link TURN_INTENT_EVENT} with non-empty text. */
export function isTurnIntentEvent(event: unknown): event is TurnIntentEvent {
  if (!event || typeof event !== 'object') return false
  const candidate = event as { type?: unknown; data?: { text?: unknown } }
  return candidate.type === TURN_INTENT_EVENT
    && typeof candidate.data?.text === 'string'
    && candidate.data.text.trim().length > 0
}

/**
 * Stream event marking that the agent began another model step: each new
 * model request in the turn. A message sent to the running turn (the steer
 * route, `./steer`) is read at the first step that begins after its delivery,
 * so a client marks it read on this event.
 * Non-terminal and never turn content.
 */
export const TURN_STEP_EVENT = 'session.run.step'

/** The data of a {@link TURN_STEP_EVENT}. */
export type TurnStepData = {
  /** The step's ordinal in this turn, from 0. */
  step: number
}

/** A {@link TURN_STEP_EVENT} as it crosses the wire. */
export type TurnStepEvent = { type: typeof TURN_STEP_EVENT; data: TurnStepData }

/** True for a {@link TURN_STEP_EVENT} with a numeric step. */
export function isTurnStepEvent(event: unknown): event is TurnStepEvent {
  if (!event || typeof event !== 'object') return false
  const candidate = event as { type?: unknown; data?: { step?: unknown } }
  return candidate.type === TURN_STEP_EVENT && typeof candidate.data?.step === 'number'
}

/** Terminal event of a progress-first stream that ended without a turn: the response the route returned instead. */
export const TURN_RESPONSE_EVENT = 'turn.response'

/** The data of a {@link TURN_RESPONSE_EVENT}. */
export type TurnResponseData = {
  status: number
  /** Response headers other than `set-cookie` and framing headers. */
  headers: Record<string, string>
  body: string
}

/** Headers a {@link TURN_RESPONSE_EVENT} cannot carry: cookies cannot be set after the stream opened, and framing belongs to the outer response. */
const UNCARRIED_HEADERS = new Set(['set-cookie', 'content-length', 'content-encoding', 'transfer-encoding', 'connection'])

/** Error code {@link settleTurnResponse} reports when a progress-first stream closes before the turn started. */
export const TURN_STREAM_LOST_CODE = 'turn_stream_lost'

/** Serialize a non-stream response for a {@link TURN_RESPONSE_EVENT}. */
export async function turnResponseEventFor(response: Response): Promise<{ type: typeof TURN_RESPONSE_EVENT; data: TurnResponseData }> {
  const headers: Record<string, string> = {}
  response.headers.forEach((value, key) => {
    if (!UNCARRIED_HEADERS.has(key.toLowerCase())) headers[key.toLowerCase()] = value
  })
  return { type: TURN_RESPONSE_EVENT, data: { status: response.status, headers, body: await response.text() } }
}

/**
 * Settle a turn response for a client that sent {@link TURN_PROGRESS_HEADER}.
 *
 * Reads the stream's leading progress events, handing each to `onPhase` (and an
 * intent line to `onIntent`, or dropping it when there is none), until the
 * first other event. A {@link TURN_RESPONSE_EVENT} resolves to a `Response`
 * with the original status, headers and body, so the caller's existing error
 * handling runs unchanged. Any other event resolves to a `Response` whose body
 * starts at that event and continues with the rest of the stream. A response
 * that is not progress-first is returned as it is.
 * Opt-in host envelopes require onHostControl; its receipt is not admission.
 */
export async function settleTurnResponse(
  response: Response,
  onPhase: (phase: TurnPhaseData) => void,
  onIntent?: (intent: TurnIntentData) => void,
  onHostControl?: (target: TurnHostControlTarget) => void,
): Promise<Response> {
  if ((response.headers.get(TURN_PROGRESS_HEADER) !== TURN_PROGRESS_FIRST
    && response.headers.get(TURN_HOST_CONTROL_HEADER) !== TURN_HOST_CONTROL_FIRST) || !response.body) return response
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ''
  let ended = false
  const requiresHostControl = response.headers.get(TURN_HOST_CONTROL_HEADER) === TURN_HOST_CONTROL_FIRST
  let hostControlReceived = false
  for (;;) {
    let newline = buffer.indexOf('\n')
    while (newline < 0) {
      if (ended) {
        // The stream closed inside the progress prefix: the turn never started.
        return Response.json(
          { error: 'The connection closed before the turn started. Try again.', code: TURN_STREAM_LOST_CODE },
          { status: 502 },
        )
      }
      const { done, value } = await reader.read()
      if (done) {
        ended = true
        buffer += decoder.decode()
        // A final line without its newline is still a line.
        if (buffer.trim()) buffer += '\n'
      } else {
        buffer += decoder.decode(value, { stream: true })
      }
      newline = buffer.indexOf('\n')
    }
    const line = buffer.slice(0, newline).trim()
    if (!line) {
      buffer = buffer.slice(newline + 1)
      continue
    }
    let event: unknown
    try {
      event = JSON.parse(line)
    } catch {
      event = null
    }
    if (isTurnHostControlEvent(event)) {
      if (!requiresHostControl || hostControlReceived || !onHostControl) {
        await reader.cancel().catch(() => {})
        throw new Error('Unexpected hosted control identity or missing onHostControl handler')
      }
      buffer = buffer.slice(newline + 1)
      try { onHostControl(event.data) }
      catch (error) { await reader.cancel().catch(() => {}); throw error }
      hostControlReceived = true
      continue
    }
    if (requiresHostControl && !hostControlReceived) {
      await reader.cancel().catch(() => {})
      throw new Error('The hosted envelope did not begin with a valid control identity')
    }
    if (isTurnPhaseEvent(event)) {
      buffer = buffer.slice(newline + 1)
      onPhase(event.data)
      continue
    }
    // An intent line is progress too: a response the route answers after it
    // (a held lock's 409) still settles with its own status.
    if (isTurnIntentEvent(event)) {
      buffer = buffer.slice(newline + 1)
      onIntent?.(event.data)
      continue
    }
    const answered = event as { type?: unknown; data?: Partial<TurnResponseData> } | null
    if (answered?.type === TURN_RESPONSE_EVENT && typeof answered.data?.status === 'number') {
      await reader.cancel().catch(() => {})
      return new Response(answered.data.status === 204 || answered.data.status === 304 ? null : String(answered.data.body ?? ''), {
        status: answered.data.status,
        headers: answered.data.headers ?? {},
      })
    }
    return streamFrom(reader, buffer, encoder, response)
  }
}

/** The rest of a progress-first stream, starting with bytes already read. */
function streamFrom(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  pending: string,
  encoder: TextEncoder,
  original: Response,
): Response {
  let first = pending
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (first) {
        controller.enqueue(encoder.encode(first))
        first = ''
        return
      }
      const { done, value } = await reader.read()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
  return new Response(body, { status: original.status, headers: original.headers })
}
