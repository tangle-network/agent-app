import { describe, expect, it } from 'vitest'
import {
  checkCrashRecovery,
  type CrashRecoveryConformanceAdapters,
  type CrashRecoveryObservation,
} from '../../src/conformance/index'

interface FakeTurn {
  turnId: string
  generation: string
  scenario: 'crash' | 'stop'
  stage: 'live' | 'uncertain' | 'recovered' | 'stopped'
  successor: boolean
}

const CRASH_ID = 'pinned-original-turn'
const STOP_ID = 'pinned-stop-turn'

function passingAdapters() {
  const calls: string[] = []
  const adapters: CrashRecoveryConformanceAdapters<FakeTurn> = {
    async start({ turnId, scenario }) {
      calls.push(`start:${scenario}:${turnId}`)
      return { turnId, generation: `${turnId}:generation-1`, scenario, stage: 'live', successor: false }
    },
    async crash(turn) {
      calls.push(`crash:${turn.turnId}`)
      turn.stage = 'uncertain'
    },
    async stop(turn) {
      calls.push(`stop:${turn.turnId}`)
      turn.stage = 'stopped'
    },
    async recover(turn) {
      calls.push(`recover:${turn.turnId}`)
      if (!turn.successor && turn.scenario === 'crash' && turn.stage === 'uncertain') turn.stage = 'recovered'
    },
    async installSuccessor(turn) {
      calls.push(`successor:${turn.turnId}`)
      turn.successor = true
    },
    async observe(turn) {
      calls.push(`observe:${turn.turnId}`)
      const terminal = turn.stage === 'recovered'
        ? [{ state: 'failed' as const, code: 'turn.abandoned', retryable: true }]
        : turn.stage === 'stopped' ? [{ state: 'stopped' as const }] : []
      return {
        identity: { turnId: turn.turnId, generation: turn.generation },
        currentGeneration: turn.successor ? `${turn.generation}:successor` : turn.generation,
        owner: turn.stage === 'live' ? 'live' : turn.stage === 'uncertain' ? 'unknown' : 'abandoned',
        lock: turn.stage === 'live' || turn.stage === 'uncertain' || turn.successor ? 'held' : 'released',
        inProcessTools: turn.stage === 'live' ? 'active' : turn.stage === 'uncertain' ? 'unknown' : 'quiescent',
        sandboxChildren: turn.stage === 'live' ? 'active' : turn.stage === 'uncertain' ? 'unknown' : 'quiescent',
        terminals: terminal,
        dispatchedTurnIds: [turn.turnId],
      }
    },
  }
  return { adapters, calls }
}

async function runWithMutation(
  mutate: (observed: CrashRecoveryObservation, turn: FakeTurn) => CrashRecoveryObservation | unknown = observed => observed,
) {
  const passing = passingAdapters()
  const adapters: CrashRecoveryConformanceAdapters<FakeTurn> = {
    ...passing.adapters,
    observe: async turn => mutate(await passing.adapters.observe(turn), turn) as CrashRecoveryObservation,
  }
  return checkCrashRecovery({ turnId: CRASH_ID, stopTurnId: STOP_ID, adapters })
}

function result(report: Awaited<ReturnType<typeof checkCrashRecovery<FakeTurn>>>, check: string) {
  return report.checks.find(candidate => candidate.check === check)
}

describe('crash/recovery conformance', () => {
  it('composes pinned crash, uncertainty, successor fencing, child quiescence and Stop drills', async () => {
    const passing = passingAdapters()
    const report = await checkCrashRecovery({ turnId: CRASH_ID, stopTurnId: STOP_ID, adapters: passing.adapters })

    expect(report.pass).toBe(true)
    expect(report.checks.map(check => check.check)).toEqual([
      'uncertain-outcome-held',
      'crash-recovery',
      'child-quiescence',
      'exact-generation-fencing',
      'single-settlement',
      'no-new-turn-retry',
      'stop-recovery',
    ])
    expect(passing.calls).toEqual([
      `start:crash:${CRASH_ID}`,
      `observe:${CRASH_ID}`,
      `crash:${CRASH_ID}`,
      `observe:${CRASH_ID}`,
      `recover:${CRASH_ID}`,
      `observe:${CRASH_ID}`,
      `successor:${CRASH_ID}`,
      `observe:${CRASH_ID}`,
      `recover:${CRASH_ID}`,
      `observe:${CRASH_ID}`,
      `start:stop:${STOP_ID}`,
      `observe:${STOP_ID}`,
      `stop:${STOP_ID}`,
      `observe:${STOP_ID}`,
      `recover:${STOP_ID}`,
      `observe:${STOP_ID}`,
    ])
    expect(JSON.stringify(report)).not.toContain('turn.abandoned')
  })

  it('keeps a disconnected owner held and refuses to certify recovery', async () => {
    const report = await runWithMutation(observed => observed.terminals[0]?.state === 'failed'
      ? { ...observed, owner: 'unknown', lock: 'held', inProcessTools: 'unknown', sandboxChildren: 'unknown', terminals: [] }
      : observed)

    expect(report.pass).toBe(false)
    expect(result(report, 'uncertain-outcome-held')?.pass).toBe(true)
    expect(result(report, 'crash-recovery')?.failures).toContain('owner-not-abandoned')
    expect(result(report, 'child-quiescence')?.failures).toContain('children-not-quiescent')
  })

  it('does not treat an absent sandbox as child or owner proof', async () => {
    const report = await runWithMutation(observed => observed.terminals[0]?.state === 'failed'
      ? { ...observed, sandboxChildren: 'absent' }
      : observed)

    expect(report.pass).toBe(false)
    expect(result(report, 'child-quiescence')?.failures).toContain('children-not-quiescent')
  })

  it.each([
    ['usage receipts', { usage: { input: 100, output: 20, cost: 0.25 } }],
    ['elapsed time', { elapsedMs: 900_000, ownerEndedAt: 0, settledAt: 900_000 }],
  ])('does not let %s substitute for trusted owner proof', async (_name, extra) => {
    const report = await runWithMutation(observed => observed.terminals[0]?.state === 'failed'
      ? { ...observed, ...extra, owner: 'unknown', lock: 'held', terminals: [] }
      : observed)

    expect(report.pass).toBe(false)
    expect(result(report, 'crash-recovery')?.failures).toContain('owner-not-abandoned')
  })

  it('rejects missing owner proof', async () => {
    const report = await runWithMutation(observed => {
      if (observed.terminals[0]?.state !== 'failed') return observed
      const { owner: _owner, ...missing } = observed
      return missing
    })

    expect(report.pass).toBe(false)
    expect(result(report, 'crash-recovery')?.failures).toContain('observation-unavailable')
  })

  it('rejects an observation from a different original turn', async () => {
    const report = await runWithMutation(observed => observed.terminals[0]?.state === 'failed'
      ? { ...observed, identity: { ...observed.identity, turnId: 'replacement-turn' } }
      : observed)

    expect(report.pass).toBe(false)
    expect(result(report, 'crash-recovery')?.failures).toContain('wrong-turn')
    expect(result(report, 'exact-generation-fencing')?.failures).toContain('wrong-turn')
  })

  it('rejects an observation from a mismatched generation', async () => {
    const report = await runWithMutation(observed => observed.terminals[0]?.state === 'failed'
      ? { ...observed, identity: { ...observed.identity, generation: 'another-generation' } }
      : observed)

    expect(report.pass).toBe(false)
    expect(result(report, 'crash-recovery')?.failures).toContain('wrong-generation')
    expect(result(report, 'exact-generation-fencing')?.failures).toContain('wrong-generation')
  })

  it('rejects stale recovery that released the successor generation', async () => {
    const passing = passingAdapters()
    let successorObservations = 0
    const adapters: CrashRecoveryConformanceAdapters<FakeTurn> = {
      ...passing.adapters,
      observe: async turn => {
        const observed = await passing.adapters.observe(turn)
        if (turn.successor) successorObservations += 1
        return turn.successor && successorObservations === 2 ? { ...observed, lock: 'released' } : observed
      },
    }
    const report = await checkCrashRecovery({ turnId: CRASH_ID, stopTurnId: STOP_ID, adapters })

    expect(report.pass).toBe(false)
    expect(result(report, 'exact-generation-fencing')?.failures).toContain('successor-not-held')
  })

  it('rejects uncertain owner evidence whose lock was released', async () => {
    const passing = passingAdapters()
    const adapters: CrashRecoveryConformanceAdapters<FakeTurn> = {
      ...passing.adapters,
      observe: async turn => {
        const observed = await passing.adapters.observe(turn)
        return turn.stage === 'uncertain' ? { ...observed, lock: 'released' } : observed
      },
    }
    const report = await checkCrashRecovery({ turnId: CRASH_ID, stopTurnId: STOP_ID, adapters })

    expect(report.pass).toBe(false)
    expect(result(report, 'uncertain-outcome-held')?.failures).toContain('uncertainty-not-held')
    expect(passing.calls.filter(call => call === `recover:${CRASH_ID}`)).toHaveLength(0)
    expect(passing.calls.filter(call => call === `successor:${CRASH_ID}`)).toHaveLength(0)
    expect(passing.calls.filter(call => call === `recover:${STOP_ID}`)).toHaveLength(1)
  })

  it('skips successor installation and stale recovery when recovered proof is invalid', async () => {
    const passing = passingAdapters()
    const adapters: CrashRecoveryConformanceAdapters<FakeTurn> = {
      ...passing.adapters,
      observe: async turn => {
        const observed = await passing.adapters.observe(turn)
        return turn.stage === 'recovered' ? { ...observed, owner: 'unknown' } : observed
      },
    }
    const report = await checkCrashRecovery({ turnId: CRASH_ID, stopTurnId: STOP_ID, adapters })

    expect(report.pass).toBe(false)
    expect(passing.calls.filter(call => call === `recover:${CRASH_ID}`)).toHaveLength(1)
    expect(passing.calls.filter(call => call === `successor:${CRASH_ID}`)).toHaveLength(0)
    expect(passing.calls.filter(call => call === `recover:${STOP_ID}`)).toHaveLength(1)
  })

  it('observes successor installation immediately and skips stale recovery when its proof is invalid', async () => {
    const passing = passingAdapters()
    const adapters: CrashRecoveryConformanceAdapters<FakeTurn> = {
      ...passing.adapters,
      observe: async turn => {
        const observed = await passing.adapters.observe(turn)
        return turn.successor ? { ...observed, lock: 'released' } : observed
      },
    }
    const report = await checkCrashRecovery({ turnId: CRASH_ID, stopTurnId: STOP_ID, adapters })

    expect(report.pass).toBe(false)
    expect(passing.calls.filter(call => call === `successor:${CRASH_ID}`)).toHaveLength(1)
    expect(passing.calls.filter(call => call === `recover:${CRASH_ID}`)).toHaveLength(1)
    expect(passing.calls.filter(call => call === `observe:${CRASH_ID}`)).toHaveLength(4)
    expect(passing.calls.filter(call => call === `recover:${STOP_ID}`)).toHaveLength(1)
  })

  it('skips Stop recovery when Stop proof is invalid without blocking the crash scenario', async () => {
    const passing = passingAdapters()
    const adapters: CrashRecoveryConformanceAdapters<FakeTurn> = {
      ...passing.adapters,
      observe: async turn => {
        const observed = await passing.adapters.observe(turn)
        return turn.stage === 'stopped' ? { ...observed, lock: 'held' } : observed
      },
    }
    const report = await checkCrashRecovery({ turnId: CRASH_ID, stopTurnId: STOP_ID, adapters })

    expect(report.pass).toBe(false)
    expect(passing.calls.filter(call => call === `recover:${STOP_ID}`)).toHaveLength(0)
    expect(passing.calls.filter(call => call === `recover:${CRASH_ID}`)).toHaveLength(2)
  })

  it('skips crash and Stop mutations when their live baselines are invalid', async () => {
    const passing = passingAdapters()
    const adapters: CrashRecoveryConformanceAdapters<FakeTurn> = {
      ...passing.adapters,
      observe: async turn => ({ ...await passing.adapters.observe(turn), lock: 'released' }),
    }
    const report = await checkCrashRecovery({ turnId: CRASH_ID, stopTurnId: STOP_ID, adapters })

    expect(report.pass).toBe(false)
    expect(passing.calls.filter(call => call.startsWith('crash:'))).toHaveLength(0)
    expect(passing.calls.filter(call => call.startsWith('stop:'))).toHaveLength(0)
    expect(passing.calls.filter(call => call.startsWith('recover:'))).toHaveLength(0)
    expect(passing.calls.filter(call => call.startsWith('successor:'))).toHaveLength(0)
  })

  it('rejects duplicate settlement even when both terminal records agree', async () => {
    const report = await runWithMutation(observed => observed.terminals[0]?.state === 'failed'
      ? { ...observed, terminals: [observed.terminals[0], observed.terminals[0]] }
      : observed)

    expect(report.pass).toBe(false)
    expect(result(report, 'single-settlement')?.failures).toContain('duplicate-settlement')
  })

  it('rejects recovery that dispatched a replacement turn', async () => {
    const report = await runWithMutation(observed => observed.terminals[0]?.state === 'failed'
      ? { ...observed, dispatchedTurnIds: [CRASH_ID, 'automatic-retry-turn'] }
      : observed)

    expect(report.pass).toBe(false)
    expect(result(report, 'no-new-turn-retry')?.failures).toContain('new-turn-retry')
  })

  it('returns fixed codes without adapter error content', async () => {
    const passing = passingAdapters()
    const secret = 'sensitive tool output and provider detail'
    const report = await checkCrashRecovery({
      turnId: CRASH_ID,
      stopTurnId: STOP_ID,
      adapters: {
        ...passing.adapters,
        recover: async () => { throw new Error(secret) },
      },
    })

    expect(report.pass).toBe(false)
    expect(result(report, 'crash-recovery')?.failures).toContain('adapter-error')
    expect(JSON.stringify(report)).not.toContain(secret)
  })
})
