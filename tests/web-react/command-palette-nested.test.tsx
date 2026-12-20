// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { NestedNavigationExample } from '../../src/stories/chat-controls/CommandPalette.stories'

afterEach(() => vi.unstubAllGlobals())

describe('CommandPalette launched from shared navigation', () => {
  it.each([false, true])('owns focus and Escape above the account menu (drawer=%s)', async (drawerOpen) => {
    vi.stubGlobal('innerWidth', drawerOpen ? 390 : 1440)
    const user = userEvent.setup()
    render(<NestedNavigationExample />)
    const opener = drawerOpen ? screen.getByRole('button', { name: 'Open sidebar' }) : null
    if (opener) await user.click(opener)
    const drawer = drawerOpen ? screen.getByRole('dialog', { name: 'Workspace navigation' }) : null
    const account = drawer
      ? within(drawer).getByRole('button', { name: 'Account for Example user' })
      : screen.getAllByRole('button', { name: 'Account for Example user' })[0]!
    // Repeat a complete transition to catch stale close/restore state.
    for (let cycle = 0; cycle < 2; cycle += 1) {
      await user.click(account)
      await user.click(screen.getByRole('menuitem', { name: 'Search' }))
      const input = screen.getByRole('combobox', { name: 'Command palette' })
      expect(screen.queryByRole('menu')).toBeNull()
      await waitFor(() => expect(document.activeElement).toBe(input))
      await user.tab()
      expect(document.activeElement).toBe(input)
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull()
      await waitFor(() => expect(document.activeElement).toBe(account))
      if (drawer) expect(screen.getByRole('dialog', { name: 'Workspace navigation' })).toBe(drawer)
    }
    if (drawer) {
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog', { name: 'Workspace navigation' })).toBeNull()
      await waitFor(() => expect(document.activeElement).toBe(opener))
    }
    await waitFor(() => expect(document.body.style.pointerEvents).toBe(''))
    expect(document.body.hasAttribute('data-scroll-locked')).toBe(false)
  })
})
