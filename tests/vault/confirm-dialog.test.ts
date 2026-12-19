// @vitest-environment jsdom
/**
 * The plain ConfirmDialog, drawn by Brand's AlertDialog: it opens on Cancel or
 * on its first field, cancels on Escape and Cancel, confirms from the confirm
 * button or Enter in a one-line field, and never confirms from a child control.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { ConfirmDialog } from '../../src/vault/ConfirmDialog'

afterEach(cleanup)

function mount(over: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) {
  const onConfirm = vi.fn()
  const onCancel = vi.fn()
  render(
    createElement(ConfirmDialog, {
      open: true,
      title: 'Delete file?',
      onConfirm,
      onCancel,
      ...over,
    }),
  )
  return { onConfirm, onCancel }
}

describe('ConfirmDialog', () => {
  it('renders nothing when closed', () => {
    const { onConfirm, onCancel } = mount({ open: false })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('is an alert dialog named by its title and described by its description', () => {
    mount({ description: 'This permanently removes notes.md.' })
    const dialog = screen.getByRole('alertdialog', { name: 'Delete file?' })
    const describedBy = dialog.getAttribute('aria-describedby')
    expect(describedBy && document.getElementById(describedBy)?.textContent).toBe('This permanently removes notes.md.')
  })

  it('opens on Cancel, so Enter never confirms a destructive action by accident', async () => {
    const user = userEvent.setup()
    const { onConfirm, onCancel } = mount({ destructive: true })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    await user.keyboard('{Enter}')
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('confirms once from the confirm button without also cancelling, and Escape cancels', async () => {
    const user = userEvent.setup()
    const { onConfirm, onCancel } = mount()
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('keeps a disabled confirm from confirming', () => {
    const { onConfirm } = mount({ confirmDisabled: true })
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm' })
    expect(confirm.disabled).toBe(true)
    fireEvent.click(confirm)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('opens on its field, and Enter in the file path submits once', async () => {
    const user = userEvent.setup()
    const { onConfirm, onCancel } = mount({
      children: createElement('input', { 'aria-label': 'New file path' }),
    })
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'New file path' }))
    await user.keyboard('notes.md{Enter}')
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('Enter in a text area keeps the newline without confirming', async () => {
    const user = userEvent.setup()
    const { onConfirm } = mount({
      children: createElement('textarea', { 'aria-label': 'Notes' }),
    })
    await user.type(screen.getByRole('textbox', { name: 'Notes' }), 'first{Enter}second')
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Notes' }).value).toBe('first\nsecond')
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('input Enter respects the disabled confirmation', async () => {
    const user = userEvent.setup()
    const { onConfirm } = mount({
      confirmDisabled: true,
      children: createElement('input', { 'aria-label': 'New file path' }),
    })
    await user.type(screen.getByRole('textbox', { name: 'New file path' }), 'notes.md{Enter}')
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it.each(['pointer', 'Enter', 'Space'])('a child action button does not confirm via %s', async (activation) => {
    const user = userEvent.setup()
    const onPreview = vi.fn()
    const { onConfirm, onCancel } = mount({
      children: createElement('button', { type: 'button', onClick: onPreview }, 'Preview'),
    })
    const preview = screen.getByRole('button', { name: 'Preview' })
    if (activation === 'pointer') await user.click(preview)
    else {
      preview.focus()
      await user.keyboard(activation === 'Space' ? ' ' : '{Enter}')
    }
    expect(onPreview).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('leaves an input Enter consumed by the child alone', async () => {
    const user = userEvent.setup()
    const { onConfirm } = mount({
      children: createElement('input', {
        'aria-label': 'New file path',
        onKeyDown: (event) => { if (event.key === 'Enter') event.preventDefault() },
      }),
    })
    await user.type(screen.getByRole('textbox', { name: 'New file path' }), 'notes.md{Enter}')
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('leaves input-method composition Enter alone', () => {
    const { onConfirm } = mount({
      children: createElement('input', { 'aria-label': 'New file path' }),
    })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'New file path' }), { key: 'Enter', isComposing: true })
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('a click on the panel neither confirms nor cancels', () => {
    const { onConfirm, onCancel } = mount()
    fireEvent.click(screen.getByRole('alertdialog'))
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('keeps Brand\'s panel widths, so a phone keeps a margin on each side', () => {
    mount({ className: 'studio-layer-confirm' })
    const classes = screen.getByRole('alertdialog').className.split(/\s+/)
    // A width class here replaced Brand's phone width, so a 390px screen showed the panel edge to edge.
    expect(classes).toContain('max-w-[calc(100%-2rem)]')
    expect(classes).toContain('sm:max-w-lg')
    expect(classes.filter((name) => /^max-w-/.test(name))).toEqual(['max-w-[calc(100%-2rem)]'])
    expect(classes).toContain('studio-layer-confirm')
  })
})

/** A caller that opens the confirmation from its own button, the way the vault and Studio do. */
function Opener({ field = false }: { field?: boolean }) {
  const [open, setOpen] = useState(false)
  return createElement('div', null,
    createElement('button', { type: 'button', onClick: () => setOpen(true) }, 'Delete draft'),
    createElement(ConfirmDialog, {
      open,
      title: 'Discard draft?',
      confirmLabel: 'Discard',
      destructive: true,
      onConfirm: () => setOpen(false),
      onCancel: () => setOpen(false),
      children: field ? createElement('input', { 'aria-label': 'New file path' }) : undefined,
    }),
  )
}

describe('ConfirmDialog focus return', () => {
  it.each([
    ['Escape', async (user: ReturnType<typeof userEvent.setup>) => { await user.keyboard('{Escape}') }],
    ['Cancel', async (user: ReturnType<typeof userEvent.setup>) => { await user.click(screen.getByRole('button', { name: 'Cancel' })) }],
    ['the confirm button', async (user: ReturnType<typeof userEvent.setup>) => { await user.click(screen.getByRole('button', { name: 'Discard' })) }],
  ])('puts focus back on the control that opened it after %s', async (_how, close) => {
    const user = userEvent.setup()
    render(createElement(Opener))
    const opener = screen.getByRole('button', { name: 'Delete draft' })
    await user.click(opener)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    await close(user)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('returns from a dialog that opened on its field', async () => {
    const user = userEvent.setup()
    render(createElement(Opener, { field: true }))
    const opener = screen.getByRole('button', { name: 'Delete draft' })
    await user.click(opener)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'New file path' }))
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(opener)
  })
})
