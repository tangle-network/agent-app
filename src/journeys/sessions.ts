import { createHash } from 'node:crypto'
import type { BrowserContext, Page } from 'playwright'
import type { Journey } from './journey.js'
import { requestSessionUser } from './session.js'

/** A leg has its own recording, browser context and sign-in. */
export interface JourneyLeg {
  id: string
  identity: string
  caption: string
  device?: 'desktop' | 'phone'
}

/** Opaque persisted record and immutable revision IDs, plus the host's grading evidence. */
export interface JourneyReceipt {
  caseId: string
  committedKey: string
  observations?: unknown
}

interface Position {
  leg: string
  principal: string
}

/** Store off the public artifacts path. Contains no credentials, messages or observations. */
export interface JourneyCheckpoint {
  scope: string
  completed: (Position & Pick<JourneyReceipt, 'caseId' | 'committedKey'>)[]
  pending: Position | null
}

export interface JourneyVisit<L extends JourneyLeg> {
  leg: L
  page: Page
  context: BrowserContext
  /** Most recent verified read for this identity only. */
  previousReceipt?: JourneyReceipt
}

export interface JourneySessions<L extends JourneyLeg> {
  journey: Pick<Journey, 'open' | 'close' | 'step' | 'config'>
  /** Unique across independent runs, reused only to resume the same plan. */
  runId: string
  legs: readonly L[]
  /** Optional pause after the named leg. Resume with the same full plan on a new Journey. */
  stopAfter?: string
  checkpoint?: JourneyCheckpoint
  /** Atomically replace the prior checkpoint. Called before acting and after verification. */
  save?: (checkpoint: JourneyCheckpoint) => Promise<void>
  act: (visit: JourneyVisit<L>) => Promise<JourneyReceipt>
  /** Re-read the committed effect, never infer it from a chat reply. The expected revision
   *  is intentionally withheld. After an uncertain write, locate the effect by run and leg. */
  read: (visit: JourneyVisit<L> & {
    phase: 'verify' | 'resume' | 'recover'
    receipt?: Pick<JourneyReceipt, 'caseId'>
  }) => Promise<JourneyReceipt>
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function validReceipt(value: JourneyReceipt): boolean {
  return [value?.caseId, value?.committedKey].every((id) => typeof id === 'string' && id.trim().length > 0)
}

/**
 * Record one leg at a time. Re-check the entire saved prefix against the product before
 * continuing. An interrupted mutation is read back, never blindly sent a second time.
 * The host owns persistence and the evidence that identifies a given business effect.
 */
export async function runJourneySessions<L extends JourneyLeg>(options: JourneySessions<L>): Promise<JourneyReceipt[]> {
  const { journey, legs, runId, checkpoint, stopAfter } = options
  const { app, baseUrl, identities } = journey.config
  const ids = new Set<string>()
  if (!runId.trim() || !legs.length) throw new Error('Provide a run ID and at least one journey leg')
  const plan = legs.map(({ id, identity, caption, device }) => {
    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(id) || ids.has(id) || !caption.trim()) throw new Error('Use unique journey leg IDs and nonempty captions')
    ids.add(id)
    if (!Object.hasOwn(identities, identity)) throw new Error(`Unknown journey identity for ${id}`)
    return [id, identity, caption, device ?? 'desktop']
  })
  if (stopAfter !== undefined && !ids.has(stopAfter)) throw new Error('Unknown stopAfter leg')
  const scope = digest([app, baseUrl, runId, plan])
  const state: JourneyCheckpoint = checkpoint === undefined ? { scope, completed: [], pending: null } : structuredClone(checkpoint)
  if (state?.scope !== scope || !Array.isArray(state.completed) || state.completed.length > legs.length ||
      Array.from(state.completed).some((step, i) => !step || step.leg !== legs[i]?.id || !validReceipt(step)) ||
      (state.pending !== null && (!state.pending || state.completed.length === legs.length || state.pending.leg !== legs[state.completed.length]?.id))) {
    throw new Error('Checkpoint does not match this run and ordered plan')
  }
  if (stopAfter && legs.findIndex(leg => leg.id === stopAfter) < state.completed.length + Number(Boolean(state.pending)) - 1) {
    throw new Error('Cannot stop before validating the saved checkpoint')
  }
  const results: JourneyReceipt[] = []
  const last = new Map<string, JourneyReceipt>()
  const principals = new Map<string, string>()
  for (const [index, leg] of legs.entries()) {
    const prior = state.completed[index]
    const pending = !prior && state.pending
    const page = await journey.open(leg.id, leg.identity, { fresh: true, device: leg.device })
    try {
      const context = page.context()
      const caption = prior ? `Verify saved step · ${leg.caption}` : pending ? `Check interrupted step · ${leg.caption}` : leg.caption
      await journey.step(caption, async () => {
        const user = await requestSessionUser(context.request, journey.config)
        if (!user) throw new Error(`Missing session for ${leg.id}`)
        const principal = digest([scope, user.id])
        const previous = principals.get(leg.identity)
        if ((previous && previous !== principal) || (!previous && [...principals.values()].includes(principal)) ||
            (prior && prior.principal !== principal) || (pending && pending.principal !== principal)) {
          throw new Error(`Unexpected signed-in user for ${leg.id}`)
        }
        principals.set(leg.identity, principal)
        const visit = { leg, page, context, previousReceipt: last.get(leg.identity) }
        let expected: JourneyReceipt | undefined = prior
        if (!prior && !pending) {
          state.pending = { leg: leg.id, principal }
          await options.save?.(structuredClone(state))
          expected = await options.act(visit)
          if (!validReceipt(expected)) throw new Error(`Missing write receipt for ${leg.id}`)
        }
        const observed = await options.read({
          ...visit,
          phase: prior ? 'resume' : pending ? 'recover' : 'verify',
          receipt: expected && { caseId: expected.caseId },
        })
        if (!validReceipt(observed) || (expected && (observed.caseId !== expected.caseId || observed.committedKey !== expected.committedKey))) {
          throw new Error(`Could not verify the committed effect for ${leg.id}`)
        }
        if ((await requestSessionUser(context.request, journey.config))?.id !== user.id) throw new Error(`Session changed during ${leg.id}`)
        if (state.completed.slice(0, index).some(step =>
          step.principal === principal && step.caseId === observed.caseId && step.committedKey === observed.committedKey)) {
          throw new Error(`Reused a prior receipt for ${leg.id}`)
        }
        last.set(leg.identity, observed)
        results.push(observed)
        state.completed[index] = { leg: leg.id, principal, caseId: observed.caseId, committedKey: observed.committedKey }
        if (!prior) {
          state.pending = null
          await options.save?.(structuredClone(state))
        }
      }, page)
    } finally {
      await journey.close(page)
    }
    if (leg.id === stopAfter) break
  }
  return results
}
