// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { AddressInput, type AddressInputProps, type AddressSuggestion } from './index'

const places = [
  { value: '17 Orchard Terrace, Unit 2', label: '17 Orchard Terrace', detail: 'Unit 2' },
  { value: '17 Orchard Terrace, Unit 4', label: '17 Orchard Terrace', detail: 'Unit 4' },
  { value: '17 Orchard Way' },
]

function form(lookup: AddressInputProps['lookup']) {
  const submitted: string[] = []
  function Site() {
    const [value, setValue] = useState('Draft address')
    return <div role="dialog" aria-modal="true">
      <form onSubmit={e => { e.preventDefault(); submitted.push(value) }}>
        <label htmlFor="site">Site address</label>
        <div style={{ overflow: 'hidden' }}>
          <AddressInput id="site" value={value} onChange={setValue} lookup={lookup}
            required minLength={2} maxLength={80} attribution={<span>Site directory</span>} />
        </div>
        <button>Save</button>
        <button type="button" onClick={() => setValue('Address from dictation')}>Dictate</button>
      </form>
    </div>
  }
  render(<Site />)
  const input = screen.getByRole('combobox', { name: 'Site address' }) as HTMLInputElement
  return { input, submitted, user: userEvent.setup() }
}

it('keeps free text on Enter unless a suggestion was navigated, including inside a dialog', async () => {
  const requests: string[] = []
  const { input, user, submitted } = form(async query => { requests.push(query); return places })
  await user.click(input)
  expect(input.required).toBe(true)
  expect([input.minLength, input.maxLength]).toEqual([2, 80])
  expect(screen.queryByRole('listbox')).toBeNull()
  fireEvent.change(input, { target: { value: '17 Orchard' } })
  await screen.findByRole('option', { name: '17 Orchard Terrace Unit 2' })
  expect(screen.getByRole('option', { name: '17 Orchard Terrace Unit 4' })).toBeTruthy()
  expect(screen.getByText('Site directory')).toBeTruthy()
  expect(input.getAttribute('aria-activedescendant')).toBeNull()
  expect(screen.getByRole('dialog').contains(screen.getByRole('listbox'))).toBe(true)
  expect(input.parentElement!.contains(screen.getByRole('listbox'))).toBe(false)
  await user.keyboard('{Enter}')
  expect(submitted).toEqual(['17 Orchard'])
  expect(screen.queryByRole('listbox')).toBeNull()
  fireEvent.change(input, { target: { value: '17 Orchard T' } })
  const last = await screen.findByRole('option', { name: '17 Orchard Way' })
  await user.keyboard('{ArrowUp}')
  expect(input.getAttribute('aria-activedescendant')).toBe(last.id)
  await user.keyboard('{Enter}')
  expect(input.value).toBe('17 Orchard Way')
  expect(submitted).toEqual(['17 Orchard'])
  await user.tab()
  expect(requests).toEqual(['17 Orchard', '17 Orchard T'])
})

it('reopens dismissed matches immediately by arrow without submitting a partial address', async () => {
  const requests: string[] = []
  const { input, user, submitted } = form(async query => { requests.push(query); return places })
  await user.click(input)
  edit(input, '17 Orchard')
  await screen.findByRole('option', { name: '17 Orchard Terrace Unit 4' })
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(input.value).toBe('17 Orchard')
  expect(document.activeElement).toBe(input)
  await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
  expect(submitted).toEqual([])
  expect(input.value).toBe('17 Orchard Terrace, Unit 4')
  expect(screen.queryByRole('listbox')).toBeNull()
  await user.keyboard('{ArrowUp}')
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(requests).toEqual(['17 Orchard'])
})

it('forgets dismissed choices on blur, so a returning user can submit free text', async () => {
  const { input, user, submitted } = form(async () => places)
  await user.click(input)
  edit(input, '17 Orchard')
  await screen.findByRole('listbox')
  await user.keyboard('{ArrowUp}{Escape}')
  expect(input.getAttribute('aria-activedescendant')).toBeNull()
  await user.tab()
  await user.click(input)
  await user.keyboard('{ArrowDown}{Enter}')
  expect(submitted).toEqual(['17 Orchard'])
  expect(screen.queryByRole('listbox')).toBeNull()
})

afterEach(() => { vi.useRealTimers() })

function edit(input: HTMLInputElement, value: string) {
  fireEvent.change(input, { target: { value } })
}

async function advance(ms = 250) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

it('only looks up a settled edit, never a saved value, a transcript, an IME draft or a pointer choice', async () => {
  vi.useFakeTimers()
  const requests: string[] = []
  const { input } = form(async query => { requests.push(query); return places })
  act(() => input.focus())
  await advance()
  edit(input, ' 17 ')
  await advance()
  fireEvent.compositionStart(input)
  edit(input, '17 Or')
  await advance()
  expect(requests).toEqual([])
  fireEvent.compositionEnd(input)
  await advance(200)
  edit(input, '  17 Orchard  ')
  await advance(249)
  expect(requests).toEqual([])
  await advance(1)
  const row = screen.getAllByRole('option')[0]!
  fireEvent.mouseDown(row)
  fireEvent.click(row)
  expect(input.value).toBe(places[0]!.value)
  expect(screen.queryByText('Site directory')).toBeNull()
  await advance()
  edit(input, 'Unfinished address')
  fireEvent.click(screen.getByText('Dictate'))
  expect(input.value).toBe('Address from dictation')
  await advance()
  expect(requests).toEqual(['17 Orchard'])
  expect(screen.queryByRole('listbox')).toBeNull()
})

it('aborts stale lookups, rejects late replies and dismisses pending work on Escape or blur', async () => {
  vi.useFakeTimers()
  const pending: { signal: AbortSignal, finish(results: readonly AddressSuggestion[]): void }[] = []
  const { input } = form((_, signal) => new Promise(finish => pending.push({ signal, finish })))
  act(() => input.focus())
  edit(input, '17 Old')
  await advance()
  edit(input, '17 New')
  expect(pending[0]!.signal.aborted).toBe(true)
  await advance()
  await act(async () => { pending[1]!.finish([{ value: '17 New Road' }]) })
  await act(async () => { pending[0]!.finish([{ value: '17 Old Road' }]) })
  expect(screen.getByRole('option').textContent).toBe('17 New Road')
  edit(input, '17 Market')
  await advance()
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(false)
  expect(pending[2]!.signal.aborted).toBe(true)
  await act(async () => { pending[2]!.finish(places) })
  expect(screen.queryByRole('listbox')).toBeNull()
  edit(input, '17 Market Street')
  await advance()
  act(() => input.blur())
  expect(pending[3]!.signal.aborted).toBe(true)
  expect(input.value).toBe('17 Market Street')
})

it('keeps the menu closed and leaves Enter to the form after no matches or a failed lookup', async () => {
  vi.useFakeTimers()
  const requests: string[] = []
  const { input } = form(async query => {
    requests.push(query)
    if (query === 'Offline') throw new Error('Directory unavailable')
    return []
  })
  act(() => input.focus())
  for (const value of ['New site', 'Offline']) {
    edit(input, value)
    await advance()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true)
    expect(input.value).toBe(value)
  }
  expect(requests).toEqual(['New site', 'Offline'])
})
