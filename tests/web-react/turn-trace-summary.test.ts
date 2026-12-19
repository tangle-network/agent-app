import { describe, expect, it } from 'vitest'
import { turnTraceSummary, type TurnTraceFlow } from '../../src/web-react/turn-trace-flow'

const trace = (totalMs: number, wallMs: number | undefined): TurnTraceFlow => ({
  traceId: 't', attributes: {}, flow: { spans: [], totalMs }, firstVisibleMs: 5_801, firstTextMs: 7_205, coveragePct: 92,
  ...(wallMs === undefined ? {} : { wallMs }),
})

describe('turnTraceSummary', () => {
  it('reads the server wall time as the whole when the root is the server turn', () => {
    expect(turnTraceSummary(trace(9_740, 9_700))).toBe(
      '9.7 s in all · first output after 5.8 s · first answer text after 7.2 s · 92% of the time inside a named step')
  })

  it('gives one whole, the drawn root, when lanes run outside the server turn, and names the server part', () => {
    const line = turnTraceSummary(trace(14_000, 9_700))
    expect(line.startsWith('14.0 s in all · 9.7 s of it on the server, ')).toBe(true)
    expect(line).toContain('first output after 5.8 s and the first answer text after 7.2 s')
    expect(line).toContain("92% of the server's time inside a named step")
    expect(line).not.toContain('9.7 s in all')
  })

  it('falls back to the root when the host recorded no wall time', () => {
    expect(turnTraceSummary(trace(3_000, undefined)).startsWith('3.0 s in all · ')).toBe(true)
  })
})
