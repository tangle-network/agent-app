// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AgentWorkspaceLayout } from '../../src/workspace-react'

afterEach(() => vi.unstubAllGlobals())

it.each([390, 1440])('keeps a product link in the account menu at %ipx', async width => {
  vi.stubGlobal('innerWidth', width)
  const user = userEvent.setup()
  const follow = vi.fn()
  render(<AgentWorkspaceLayout navItems={[]} activeId="home" user={{ name: 'Reader', email: 'reader@example.test' }}
    profileMenuLinks={[<a key="profile" href="#reader" onClick={follow}>View profile</a>]}>
    Home
  </AgentWorkspaceLayout>)
  if (width === 390) await user.click(screen.getByRole('button', { name: 'Open sidebar' }))
  const menu = width === 390 ? within(screen.getByRole('dialog', { name: 'Workspace navigation' })) : screen
  const account = menu.getAllByRole('button', { name: 'Account for Reader' })[0]!
  await user.click(account)
  const link = screen.getByRole('menuitem', { name: 'View profile' })
  expect(link.getAttribute('href')).toBe('#reader')
  if (width === 390) await user.click(link)
  else {
    await user.keyboard('{Home}')
    expect(document.activeElement).toBe(link)
    await user.keyboard('{Enter}')
  }
  expect(follow).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
})
