// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AsyncView, requireOk, useAsyncResource } from './index'

const answer = (status: number, headers?: HeadersInit) => new Response(status === 200 ? 'Quarterly report' : 'refused', { status, headers })

function Reports({ answers, asked }: { answers: Response[]; asked: () => void }) {
  const reports = useAsyncResource({ load: async () => { asked(); return (await requireOk(answers.shift()!)).text() } })
  return <AsyncView state={reports} empty={{ title: 'No reports yet' }} couldNotRead="The reports could not be read.">{(text) => <p>{text}</p>}</AsyncView>
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

describe('a failed read', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('says why, comes back by itself after growing waits, and waits out Retry-After', async () => {
    const asked = vi.fn()
    render(<Reports asked={asked} answers={[answer(503), answer(503), answer(429, { 'retry-after': '40' }), answer(200)]} />)
    await pass(0)
    expect(screen.getByRole('status').textContent).toBe('The reports could not be read. Something failed on our side. Still trying.Try again')
    await pass(2_000)
    expect(asked).toHaveBeenCalledTimes(2)
    await pass(5_900)
    expect(asked).toHaveBeenCalledTimes(2)
    await pass(100)
    expect(asked).toHaveBeenCalledTimes(3)
    await pass(39_900)
    expect(asked).toHaveBeenCalledTimes(3)
    await pass(100)
    expect(screen.getByText('Quarterly report')).toBeTruthy()
  })

  it('is not read again unasked when the record is gone', async () => {
    const asked = vi.fn()
    render(<Reports asked={asked} answers={[answer(404), answer(200)]} />)
    await pass(10 * 60_000)
    expect(asked).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toBe('The reports could not be read. It is not on record.Try again')
    await act(async () => { screen.getByRole('button', { name: 'Try again' }).click() })
    expect(screen.getByText('Quarterly report')).toBeTruthy()
  })
})
