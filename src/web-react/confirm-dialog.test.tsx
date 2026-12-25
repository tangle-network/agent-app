// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { ConfirmProvider, useConfirm, type Confirm } from './confirm-dialog'

function setup() {
  let ask!: Confirm
  function Page() { ask = useConfirm(); return <button type="button">Revoke key</button> }
  const { unmount } = render(<ConfirmProvider><Page /></ConfirmProvider>)
  return { unmount, ask: (...options: Parameters<Confirm>) => { let answer!: Promise<boolean>; act(() => { answer = ask(...options) }); return answer } }
}

describe('useConfirm', () => {
  it('answers what the person chose and gives focus back', async () => {
    const { ask } = setup()
    const opener = screen.getByRole('button', { name: 'Revoke key' })
    opener.focus()
    const kept = ask({ title: 'Revoke?' })
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Cancel'))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await kept).toBe(false)
    await waitFor(() => expect(document.activeElement).toBe(opener))

    const revoked = ask({ title: 'Revoke?', confirmLabel: 'Revoke', requireText: 'Nightly' })
    const confirm = screen.getByRole('button', { name: 'Revoke' }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(/to confirm/), { target: { value: 'Nightly' } })
    fireEvent.click(confirm)
    expect(await revoked).toBe(true)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('answers no when a newer question, an abort or leaving the page ends it', async () => {
    const { ask, unmount } = setup()
    const first = ask({ title: 'First?' })
    const work = new AbortController()
    const second = ask({ title: 'Second?', signal: work.signal })
    expect(await first).toBe(false)
    expect(screen.getByRole('alertdialog', { name: 'Second?' })).toBeTruthy()
    act(() => work.abort())
    expect(await second).toBe(false)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    const last = ask({ title: 'Last?' })
    unmount()
    expect(await last).toBe(false)
  })
})
