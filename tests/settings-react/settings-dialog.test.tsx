// @vitest-environment jsdom
/** The settings dialog keeps the page layout's routing and reveal behavior inside a modal workspace. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type MouseEvent } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SettingsDialog, type SettingsLinkProps, type SettingsNavSection } from '../../src/settings-react'

const sections: SettingsNavSection[] = [
  { id: 'account', label: 'Account', href: '/settings/account' },
  { id: 'usage', label: 'Usage', href: '/settings/usage' },
  { id: 'agent', label: 'Agent', href: '/settings/agent' },
]

function AccountCard() {
  return <section id="account-card"><h2 id="account-card-title">Profile</h2><label>Display name<input defaultValue="Rowan Vale" /></label></section>
}

function UsageCard() {
  return <section id="usage-card"><h2 id="usage-card-title">Current billing period</h2><p>1,284 agent runs</p></section>
}

function Harness({ initialActive = 'account', initiallyOpen = false }: { initialActive?: string; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen)
  const [activeId, setActiveId] = useState(initialActive)
  function RouterLink({ href, onClick, children, ...props }: SettingsLinkProps) {
    return <a href={href} {...props} onClick={(event: MouseEvent<HTMLAnchorElement>) => {
      onClick?.(event)
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      window.history.pushState(null, '', href)
      setActiveId(href.split('/').pop()!)
    }}>{children}</a>
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open settings</button>
      <SettingsDialog
        open={open}
        onOpenChange={setOpen}
        title="Workspace settings"
        description="Fieldnote operations"
        sections={sections}
        activeId={activeId}
        LinkComponent={RouterLink}
      >
        {activeId === 'account' ? <AccountCard /> : activeId === 'usage' ? <UsageCard /> : <section><h2>Agent defaults</h2></section>}
      </SettingsDialog>
    </>
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
  Object.defineProperty(window, 'scrollX', { configurable: true, value: 0 })
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 })
  window.innerWidth = 1024
})

describe('SettingsDialog', () => {
  it('renders injected content in a fixed Dialog outside a clipping host', () => {
    render(<div data-testid="clipping-host" style={{ overflow: 'hidden' }}><Harness initiallyOpen /></div>)
    const dialog = screen.getByRole('dialog', { name: 'Workspace settings' })
    expect(screen.getByTestId('clipping-host').contains(dialog)).toBe(false)
    expect(dialog.parentElement).toBe(document.body)
    expect(dialog.className).toContain('fixed')
    expect(screen.getByRole('heading', { name: 'Workspace settings', level: 1 })).toBeTruthy()
    expect((screen.getByLabelText('Display name') as HTMLInputElement).value).toBe('Rowan Vale')
  })

  it('is a full-screen phone workspace and a bounded desktop Dialog', () => {
    render(<Harness initiallyOpen />)
    const dialog = screen.getByRole('dialog')
    expect(dialog.className).toMatch(/\bh-dvh\b/)
    expect(dialog.className).toMatch(/\bw-screen\b/)
    expect(dialog.className).toMatch(/\bmax-w-none\b/)
    expect(dialog.className).toMatch(/\brounded-none\b/)
    expect(dialog.className).toMatch(/sm:max-w-6xl/)
    expect(dialog.className).toMatch(/sm:rounded-xl/)
    expect(dialog.querySelector('[data-settings-dialog-scroll]')?.className).toContain('overflow-y-auto')
  })

  it('preserves a section hash reveal and heading focus', async () => {
    window.history.replaceState(null, '', '/settings/usage#usage-card')
    const reveal = vi.spyOn(Element.prototype, 'scrollIntoView')
    render(<Harness initialActive="usage" initiallyOpen />)
    await waitFor(() => expect(document.activeElement?.id).toBe('usage-card-title'))
    expect(window.location.hash).toBe('#usage-card')
    expect(reveal).toHaveBeenCalledWith({ block: 'start' })
    expect(screen.getByText('1,284 agent runs')).toBeTruthy()
  })

  it('scopes duplicate hash IDs to the dialog instead of the background page', async () => {
    window.history.replaceState(null, '', '/settings/usage#usage-card')
    render(
      <>
        <section id="usage-card"><h2 id="usage-card-title">Background usage</h2></section>
        <Harness initialActive="usage" initiallyOpen />
      </>,
    )
    const dialog = screen.getByRole('dialog')
    const heading = dialog.querySelector('#usage-card-title')
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(document.activeElement?.textContent).toBe('Current billing period')
  })

  it('reveals a hash target below the 56px sticky strip at 390px', async () => {
    window.innerWidth = 390
    render(<Harness initialActive="usage" initiallyOpen />)
    const dialog = screen.getByRole('dialog')
    const root = dialog.querySelector('[data-settings-layout]')!
    const nav = root.querySelector('nav')!
    const target = root.querySelector('#usage-card') as HTMLElement
    const scroller = dialog.querySelector('[data-settings-dialog-scroll]') as HTMLElement
    scroller.style.overflowY = 'auto'
    nav.style.position = 'sticky'
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1200 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
    scroller.scrollTop = 240
    nav.getBoundingClientRect = () => ({ top: 96, bottom: 152, left: 0, right: 390, width: 390, height: 56, x: 0, y: 96, toJSON: () => ({}) })
    target.getBoundingClientRect = () => ({ top: 96, bottom: 300, left: 16, right: 374, width: 358, height: 204, x: 16, y: 96, toJSON: () => ({}) })
    window.location.hash = 'usage-card'
    window.dispatchEvent(new Event('hashchange'))
    await waitFor(() => expect(scroller.scrollTop).toBe(168))
    expect(document.activeElement).toBe(target.querySelector('#usage-card-title'))
  })

  it('uses the supplied section URLs and router LinkComponent without closing', async () => {
    const user = userEvent.setup()
    render(<Harness initiallyOpen />)
    await user.click(screen.getByRole('link', { name: 'Usage' }))
    expect(window.location.pathname).toBe('/settings/usage')
    expect(screen.getByRole('link', { name: 'Usage' }).getAttribute('href')).toBe('/settings/usage')
    expect(screen.getByRole('link', { name: 'Usage' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('heading', { name: 'Current billing period' })).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('keeps Tab inside the modal workspace', async () => {
    const user = userEvent.setup()
    render(<Harness initiallyOpen />)
    const dialog = screen.getByRole('dialog')
    for (let index = 0; index < 8; index += 1) {
      await user.tab()
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
    await user.tab({ shift: true })
    expect(dialog.contains(document.activeElement)).toBe(true)
  })

  it('Escape closes, returns focus without scrolling it into view, and restores the background scroll', async () => {
    Object.defineProperty(window, 'scrollX', { configurable: true, value: 24 })
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 180 })
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(((options: ScrollToOptions) => {
      Object.defineProperty(window, 'scrollX', { configurable: true, value: options.left ?? 0 })
      Object.defineProperty(window, 'scrollY', { configurable: true, value: options.top ?? 0 })
    }) as typeof window.scrollTo)
    const user = userEvent.setup()
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'Open settings' })
    const focus = vi.spyOn(opener, 'focus')
    opener.focus()
    fireEvent.click(opener)
    expect(screen.getByRole('dialog')).toBeTruthy()
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(opener))
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(scrollTo).toHaveBeenCalledWith({ left: 24, top: 180 })
    expect(window.scrollY).toBe(180)
  })
})
