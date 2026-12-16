import type { StaleTurnLockOwnerProbeResult } from '../chat-routes/stale-turn-lock.js'
import { checkTurnSettlement, type TurnTerminalState } from '../launch-invariants/settlement.js'

/** The product's opaque identity for one admitted generation of a turn. */
export interface CrashRecoveryTurnIdentity {
  turnId: string
  generation: string
}

export type CrashRecoveryOwnerStatus = StaleTurnLockOwnerProbeResult['status']
export type CrashRecoveryChildStatus = 'active' | 'quiescent' | 'absent' | 'unknown'

/** One terminal fact, without transcript, error, usage or timing content. */
export interface CrashRecoveryTerminal {
  state: TurnTerminalState
  code?: string
  retryable?: boolean
}

/**
 * Trusted-owner evidence normalized by the product. `identity` always names the
 * original generation; `currentGeneration` names the generation holding the lock now.
 */
export interface CrashRecoveryObservation {
  identity: CrashRecoveryTurnIdentity
  currentGeneration: string
  owner: CrashRecoveryOwnerStatus
  lock: 'held' | 'released' | 'unknown'
  inProcessTools: CrashRecoveryChildStatus
  sandboxChildren: CrashRecoveryChildStatus
  terminals: readonly CrashRecoveryTerminal[]
  /** Actual turn dispatches, including duplicates. Observation and replay are not dispatches. */
  dispatchedTurnIds: readonly string[]
}

/** Product adapters drive its real turn and trusted recovery owner; this runner never settles or releases work. */
export interface CrashRecoveryConformanceAdapters<TTurn> {
  start(input: { turnId: string; scenario: 'crash' | 'stop' }): Promise<TTurn>
  crash(turn: TTurn): Promise<void>
  stop(turn: TTurn): Promise<void>
  /** Run the product's exact-generation trusted-owner reconciliation for this original turn. */
  recover(turn: TTurn): Promise<void>
  /** Install a successor lock generation without dispatching another turn. */
  installSuccessor(turn: TTurn): Promise<void>
  observe(turn: TTurn): Promise<CrashRecoveryObservation>
}

export interface CrashRecoveryConformanceOptions<TTurn> {
  /** The exact existing turn id the crash drill must use. */
  turnId: string
  /** A separate pinned id for the Stop drill. Defaults to `${turnId}:stop`. */
  stopTurnId?: string
  adapters: CrashRecoveryConformanceAdapters<TTurn>
}

export type CrashRecoveryCheckName =
  | 'uncertain-outcome-held'
  | 'crash-recovery'
  | 'child-quiescence'
  | 'exact-generation-fencing'
  | 'single-settlement'
  | 'no-new-turn-retry'
  | 'stop-recovery'

export type CrashRecoveryFailureCode =
  | 'adapter-error'
  | 'observation-unavailable'
  | 'wrong-turn'
  | 'wrong-generation'
  | 'baseline-not-live'
  | 'uncertainty-not-held'
  | 'owner-not-abandoned'
  | 'lock-not-released'
  | 'children-not-active'
  | 'children-not-quiescent'
  | 'wrong-terminal'
  | 'duplicate-settlement'
  | 'invalid-settlement'
  | 'new-turn-retry'
  | 'successor-not-held'

/** Fixed codes only: adapter errors, prose, tool output, usage and timings never enter a report. */
export interface CrashRecoveryCheckResult {
  turnId: string
  check: CrashRecoveryCheckName
  pass: boolean
  failures: readonly CrashRecoveryFailureCode[]
}

export interface CrashRecoveryConformanceReport {
  pass: boolean
  checks: readonly CrashRecoveryCheckResult[]
}

type Observation = CrashRecoveryObservation | undefined

function isTerminal(value: unknown): value is CrashRecoveryTerminal {
  if (!value || typeof value !== 'object') return false
  const terminal = value as Partial<CrashRecoveryTerminal>
  return (terminal.state === 'answered' || terminal.state === 'failed' || terminal.state === 'stopped')
    && (terminal.code === undefined || typeof terminal.code === 'string')
    && (terminal.retryable === undefined || typeof terminal.retryable === 'boolean')
}

function isObservation(value: unknown): value is CrashRecoveryObservation {
  if (!value || typeof value !== 'object') return false
  const observed = value as Partial<CrashRecoveryObservation>
  const identity = observed.identity
  return Boolean(identity && typeof identity.turnId === 'string' && identity.turnId.length > 0
    && typeof identity.generation === 'string' && identity.generation.length > 0)
    && typeof observed.currentGeneration === 'string' && observed.currentGeneration.length > 0
    && (observed.owner === 'live' || observed.owner === 'abandoned' || observed.owner === 'unknown')
    && (observed.lock === 'held' || observed.lock === 'released' || observed.lock === 'unknown')
    && (observed.inProcessTools === 'active' || observed.inProcessTools === 'quiescent'
      || observed.inProcessTools === 'absent' || observed.inProcessTools === 'unknown')
    && (observed.sandboxChildren === 'active' || observed.sandboxChildren === 'quiescent'
      || observed.sandboxChildren === 'absent' || observed.sandboxChildren === 'unknown')
    && Array.isArray(observed.terminals) && observed.terminals.every(isTerminal)
    && Array.isArray(observed.dispatchedTurnIds)
    && observed.dispatchedTurnIds.every(turnId => typeof turnId === 'string' && turnId.length > 0)
}

function identityFailures(observed: Observation, turnId: string, generation: string | undefined): CrashRecoveryFailureCode[] {
  if (!observed) return ['observation-unavailable']
  const failures: CrashRecoveryFailureCode[] = []
  if (observed.identity.turnId !== turnId) failures.push('wrong-turn')
  if (!generation || observed.identity.generation !== generation) failures.push('wrong-generation')
  return failures
}

function currentGenerationFailures(observed: Observation, generation: string | undefined): CrashRecoveryFailureCode[] {
  if (!observed) return ['observation-unavailable']
  return generation && observed.currentGeneration === generation ? [] : ['wrong-generation']
}

function settlementFailures(observed: Observation, expected?: TurnTerminalState): CrashRecoveryFailureCode[] {
  if (!observed) return ['observation-unavailable']
  if (observed.terminals.length > 1) return ['duplicate-settlement']
  const terminal = observed.terminals[0]
  if (expected && terminal?.state !== expected) return ['wrong-terminal']
  if (!terminal) return []
  const verdict = checkTurnSettlement([{
    turnId: observed.identity.turnId,
    requestedAt: 0,
    ownerEndedAt: null,
    terminals: [{ ...terminal, at: 0, ...(terminal.state === 'failed' ? { attributedTo: 0 } : {}) }],
  }], { now: 0 })
  return verdict.pass ? [] : ['invalid-settlement']
}

function dispatchFailures(observations: readonly Observation[], turnId: string): CrashRecoveryFailureCode[] {
  if (observations.some(observed => !observed)) return ['observation-unavailable']
  return observations.every(observed => observed!.dispatchedTurnIds.length === 1 && observed!.dispatchedTurnIds[0] === turnId)
    ? [] : ['new-turn-retry']
}

function exactCurrentIdentity(observed: Observation, turnId: string, generation: string | undefined): boolean {
  return identityFailures(observed, turnId, generation).length === 0
    && currentGenerationFailures(observed, generation).length === 0
}

function liveBaseline(observed: Observation, turnId: string, generation: string | undefined): boolean {
  return exactCurrentIdentity(observed, turnId, generation)
    && observed!.owner === 'live' && observed!.lock === 'held' && observed!.terminals.length === 0
    && observed!.inProcessTools === 'active' && observed!.sandboxChildren === 'active'
}

function heldUncertainty(observed: Observation, turnId: string, generation: string | undefined): boolean {
  return exactCurrentIdentity(observed, turnId, generation)
    && observed!.owner === 'unknown' && observed!.lock === 'held' && observed!.terminals.length === 0
}

function quiescent(observed: Observation): boolean {
  return observed?.inProcessTools === 'quiescent' && observed.sandboxChildren === 'quiescent'
}

function settledProof(
  observed: Observation,
  turnId: string,
  generation: string | undefined,
  expected: TurnTerminalState,
): boolean {
  return exactCurrentIdentity(observed, turnId, generation)
    && observed!.owner === 'abandoned' && observed!.lock === 'released' && quiescent(observed)
    && settlementFailures(observed, expected).length === 0
}

function heldSuccessor(observed: Observation, turnId: string, generation: string | undefined): boolean {
  return identityFailures(observed, turnId, generation).length === 0
    && observed!.currentGeneration !== generation && observed!.lock === 'held'
    && settlementFailures(observed, 'failed').length === 0
}

/**
 * Compose an opt-in crash/Stop/child-quiescence drill over product adapters.
 * Every observation must concern the exact original turn and generation. Unknown
 * evidence stays held; only exact abandoned-owner proof may recover it. Every
 * mutation waits for its validated prerequisite, and a stale recovery pass must
 * leave a successor generation held and must not dispatch work.
 */
export async function checkCrashRecovery<TTurn>(
  options: CrashRecoveryConformanceOptions<TTurn>,
): Promise<CrashRecoveryConformanceReport> {
  const adapters = options.adapters
  const stopTurnId = options.stopTurnId ?? `${options.turnId}:stop`
  const crashObservations: Observation[] = []
  const stopObservations: Observation[] = []
  let adapterFailed = false
  let baseline: Observation
  let uncertain: Observation
  let recovered: Observation
  let successor: Observation
  let fenced: Observation
  let stopBaseline: Observation
  let stopped: Observation
  let stoppedAgain: Observation
  let generation: string | undefined
  let stopGeneration: string | undefined

  const observe = async (turn: TTurn, target: 'crash' | 'stop'): Promise<Observation> => {
    try {
      const value: unknown = await adapters.observe(turn)
      const observed = isObservation(value) ? value : undefined
      ;(target === 'crash' ? crashObservations : stopObservations).push(observed)
      return observed
    } catch {
      adapterFailed = true
      ;(target === 'crash' ? crashObservations : stopObservations).push(undefined)
      return undefined
    }
  }
  const run = async (step: () => Promise<unknown>): Promise<boolean> => {
    try { await step(); return true } catch { adapterFailed = true; return false }
  }

  let crashTurn: TTurn | undefined
  try { crashTurn = await adapters.start({ turnId: options.turnId, scenario: 'crash' }) }
  catch { adapterFailed = true }

  if (crashTurn !== undefined) {
    baseline = await observe(crashTurn, 'crash')
    generation = baseline?.identity.generation
    if (liveBaseline(baseline, options.turnId, generation) && await run(() => adapters.crash(crashTurn!))) {
      uncertain = await observe(crashTurn, 'crash')
    }
    if (heldUncertainty(uncertain, options.turnId, generation) && await run(() => adapters.recover(crashTurn!))) {
      recovered = await observe(crashTurn, 'crash')
    }
    if (settledProof(recovered, options.turnId, generation, 'failed') && await run(() => adapters.installSuccessor(crashTurn!))) {
      successor = await observe(crashTurn, 'crash')
    }
    if (heldSuccessor(successor, options.turnId, generation) && await run(() => adapters.recover(crashTurn!))) {
      fenced = await observe(crashTurn, 'crash')
    }
  }

  let stopTurn: TTurn | undefined
  try { stopTurn = await adapters.start({ turnId: stopTurnId, scenario: 'stop' }) }
  catch { adapterFailed = true }
  if (stopTurn !== undefined) {
    stopBaseline = await observe(stopTurn, 'stop')
    stopGeneration = stopBaseline?.identity.generation
    if (liveBaseline(stopBaseline, stopTurnId, stopGeneration) && await run(() => adapters.stop(stopTurn!))) {
      stopped = await observe(stopTurn, 'stop')
    }
    if (settledProof(stopped, stopTurnId, stopGeneration, 'stopped') && await run(() => adapters.recover(stopTurn!))) {
      stoppedAgain = await observe(stopTurn, 'stop')
    }
  }

  const commonFailure = adapterFailed ? ['adapter-error' as const] : []
  const result = (
    turnId: string,
    check: CrashRecoveryCheckName,
    failures: readonly CrashRecoveryFailureCode[],
  ): CrashRecoveryCheckResult => {
    const unique = [...new Set([...commonFailure, ...failures])]
    return { turnId, check, pass: unique.length === 0, failures: unique }
  }
  const identity = (observed: Observation, turnId = options.turnId) => identityFailures(observed, turnId, generation)
  const finalTerminal = (observed: Observation, expected: TurnTerminalState) => settlementFailures(observed, expected)
  const allCrashTerminals = crashObservations.flatMap(observed => settlementFailures(observed))
  const allStopTerminals = stopObservations.flatMap(observed => settlementFailures(observed))
  const baselineLive = baseline && baseline.owner === 'live' && baseline.lock === 'held' && baseline.terminals.length === 0
  const baselineChildren = baseline && baseline.inProcessTools === 'active' && baseline.sandboxChildren === 'active'

  const checks: CrashRecoveryCheckResult[] = [
    result(options.turnId, 'uncertain-outcome-held', [
      ...identity(uncertain),
      ...currentGenerationFailures(uncertain, generation),
      ...(uncertain?.owner === 'unknown' && uncertain.lock === 'held' && uncertain.terminals.length === 0
        ? [] : ['uncertainty-not-held' as const]),
    ]),
    result(options.turnId, 'crash-recovery', [
      ...identity(recovered),
      ...currentGenerationFailures(recovered, generation),
      ...(recovered?.owner === 'abandoned' ? [] : ['owner-not-abandoned' as const]),
      ...(recovered?.lock === 'released' ? [] : ['lock-not-released' as const]),
      ...finalTerminal(recovered, 'failed'),
    ]),
    result(options.turnId, 'child-quiescence', [
      ...identity(baseline),
      ...currentGenerationFailures(baseline, generation),
      ...(baselineLive ? [] : ['baseline-not-live' as const]),
      ...(baselineChildren ? [] : ['children-not-active' as const]),
      ...identity(recovered),
      ...(quiescent(recovered) ? [] : ['children-not-quiescent' as const]),
    ]),
    result(options.turnId, 'exact-generation-fencing', [
      ...identity(recovered),
      ...currentGenerationFailures(recovered, generation),
      ...identity(successor),
      ...(heldSuccessor(successor, options.turnId, generation) ? [] : ['successor-not-held' as const]),
      ...finalTerminal(successor, 'failed'),
      ...identity(fenced),
      ...(heldSuccessor(fenced, options.turnId, generation) ? [] : ['successor-not-held' as const]),
      ...finalTerminal(fenced, 'failed'),
    ]),
    result(options.turnId, 'single-settlement', [
      ...allCrashTerminals,
      ...allStopTerminals,
      ...finalTerminal(recovered, 'failed'),
      ...finalTerminal(stopped, 'stopped'),
      ...finalTerminal(stoppedAgain, 'stopped'),
    ]),
    result(options.turnId, 'no-new-turn-retry', [
      ...dispatchFailures(crashObservations, options.turnId),
      ...dispatchFailures(stopObservations, stopTurnId),
    ]),
    result(stopTurnId, 'stop-recovery', [
      ...identityFailures(stopBaseline, stopTurnId, stopGeneration),
      ...currentGenerationFailures(stopBaseline, stopGeneration),
      ...(stopBaseline?.owner === 'live' && stopBaseline.lock === 'held' && stopBaseline.terminals.length === 0
        ? [] : ['baseline-not-live' as const]),
      ...(stopBaseline && stopBaseline.inProcessTools === 'active' && stopBaseline.sandboxChildren === 'active'
        ? [] : ['children-not-active' as const]),
      ...identityFailures(stopped, stopTurnId, stopGeneration),
      ...currentGenerationFailures(stopped, stopGeneration),
      ...(stopped?.owner === 'abandoned' ? [] : ['owner-not-abandoned' as const]),
      ...(stopped?.lock === 'released' ? [] : ['lock-not-released' as const]),
      ...(quiescent(stopped) ? [] : ['children-not-quiescent' as const]),
      ...finalTerminal(stopped, 'stopped'),
      ...identityFailures(stoppedAgain, stopTurnId, stopGeneration),
      ...currentGenerationFailures(stoppedAgain, stopGeneration),
      ...finalTerminal(stoppedAgain, 'stopped'),
    ]),
  ]
  return { pass: checks.every(check => check.pass), checks }
}
