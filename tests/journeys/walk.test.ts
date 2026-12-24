import { describe, expect, it } from 'vitest'
import { journeyRegistry } from '../../src/journeys/walk-ledger'
import { counterpart, walkFrames } from '../../src/journeys/teardown'
import { readVerdict, type Answer } from '../../src/journeys/questions'
import type { WalkRecord } from '../../src/journeys/walk'

const walk = (kind: WalkRecord['kind'], captions: string[], more: Partial<WalkRecord> = {}): WalkRecord => ({
  path: 'asker', title: 'Asks', kind, candidate: 'now', harness: 'h', ruler: 'r', dir: '/', film: null, stopped: null, startedAt: '2026-01-01T00:00:00.000Z',
  steps: captions.map((caption) => ({ caption, ok: true, durationS: 2, screen: { presses: 1, waitS: 1, picture: 'a.png', width: 390, height: 844, address: '/', filmS: 0, counts: {}, facts: null, findings: [] } })), ...more,
})

describe('walks', () => {
  it('puts a step only one size takes after the step before it', async () => {
    const { paths } = await journeyRegistry([walk('1440-dark', ['Opens', 'Writes', 'Sends']), walk('390-dark', ['Opens', 'Opens the menu', 'Sends'])])
    expect(paths[0]!.stages).toEqual(['asker-opens', 'asker-opens-the-menu', 'asker-writes', 'asker-sends'])
  })

  it('knows an old fault by its words, not its numbers, and compares only walks read by the same checks', () => {
    const [now, before] = [walk('390-dark', ['Opens']), walk('390-dark', ['Opens'], { candidate: 'live' })]
    now.steps[0]!.screen.findings = [{ rule: 'touching', detail: '“A” and “B” stand 2 px apart' }, { rule: 'faint', detail: '“C” reads at 2.1 to 1' }, { rule: 'moved', detail: '“D” moved 40 px by itself' }]
    before.steps[0]!.screen.findings = [{ rule: 'touching', detail: '“A” and “B” stand 0 px apart' }]
    expect(walkFrames(now, before)[0]!.faults).toEqual([{ detail: '“C” reads at 2.1 to 1', known: false }, { detail: '“A” and “B” stand 2 px apart', known: true }])
    expect(counterpart(now, [before])).toBe(before)
    expect(counterpart(now, [{ ...before, ruler: 'older' }])).toBeUndefined()
  })

  it('counts a step a person could not do as a fault', () => {
    const [now, before] = [walk('390-dark', ['Opens', 'Sends']), walk('390-dark', ['Opens', 'Sends'], { candidate: 'live' })]
    now.steps[1] = { ...now.steps[1]!, ok: false, error: 'There is no Send.', screen: { ...now.steps[1]!.screen, detour: 'Enter sends it.' } }
    expect(walkFrames(now, before)[1]!.faults).toEqual([{ detail: 'There is no Send. Enter sends it.', known: false }])
    expect(walkFrames(now, now)[1]!.faults).toMatchObject([{ known: true }])
  })
})

describe('questions', () => {
  const key = [
    { id: 'a', question: 'labels-earn' as const, item: 'bad', candidate: 'planted', expected: 'no' as const, says: 'An extra label' },
    { id: 'b', question: 'labels-earn' as const, item: 'good', candidate: 'planted', expected: 'yes' as const },
    { id: 'c', question: 'labels-earn' as const, item: 'asker, 1', candidate: 'now' },
  ]
  const answers = (a: Answer['answer']): Answer[] => [{ id: 'a', answer: a, why: '' }, { id: 'b', answer: 'yes', why: '' }, { id: 'c', answer: 'no', why: 'Says it is connected' }]

  it('counts a question only when the reader told the planted screens apart', () => {
    expect(readVerdict(key, answers('no'))).toMatchObject([{ counts: true, wrong: [], asked: 1, no: [{ item: 'asker, 1' }] }])
    expect(readVerdict(key, answers('yes'))).toMatchObject([{ counts: false, wrong: ['An extra label'] }])
    expect(readVerdict(key.slice(1), answers('no'))).toMatchObject([{ counts: false }])
  })

  it('refuses a ballot with a gap', () => {
    expect(() => readVerdict(key, answers('no').slice(1))).toThrow('1 of 3 asks have no yes or no')
  })
})
