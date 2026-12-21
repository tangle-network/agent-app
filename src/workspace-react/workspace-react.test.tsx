// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { ComponentType } from 'react'
import { act, render, screen, within } from '@testing-library/react'

import { AgentWorkspaceLayout, type AgentWorkspaceSessionConfig } from './index'
import type { SessionSummary } from '../session-shell'

type Icon = ComponentType<{ className?: string }>
const HistoryIcon: Icon = () => null

function session(id: string, over: Partial<SessionSummary> = {}): SessionSummary {
  return { id, title: `Session ${id}`, updatedAt: '2026-08-01T10:00:00.000Z', ...over }
}

function config(over: Partial<AgentWorkspaceSessionConfig> = {}): AgentWorkspaceSessionConfig {
  return {
    icon: HistoryIcon,
    href: '/app/ws_1/history',
    hrefForSession: (id) => `/app/ws_1/chat/${id}`,
    sessions: [session('a'), session('b')],
    totalCount: 2,
    ...over,
  }
}

describe('AgentWorkspaceLayout', () => {
  it('appends the shared History row and composes the capped session list', () => {
    renderWorkspace({
      sessions: config({ sessions: [session('a'), session('b')], limit: 1, totalCount: 2 }),
    })

    expect(screen.getByRole('link', { name: 'New' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /History/, expanded: true })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'View all chats' }).getAttribute('href')).toBe('/app/ws_1/history')
    const chat = screen.getByRole('link', { name: 'Session a' })
    expect(chat.getAttribute('href')).toBe('/app/ws_1/chat/a')
    expect(chat.dataset.singleLine).not.toBe('true')
  })

  it('limits only session titles to one line when requested', () => {
    renderWorkspace({
      singleLineSessionTitles: true,
      sessions: config({ presentation: 'group', limit: 1 }),
      navItems: [{ id: 'projects', label: 'Projects', icon: HistoryIcon, expandable: true, defaultOpen: true,
        subItems: [{ id: 'field', label: 'Field studies', href: '/field' }] }],
    })
    const row = (name: string) => screen.getByRole('link', { name }).dataset.singleLine
    expect(row('Session a')).toBe('true')
    expect(row('Field studies')).not.toBe('true')
    expect(row('View all chats')).not.toBe('true')
  })

  it('groups chats by their local update day with running work first', () => {
    const now = new Date(2026, 11, 21, 0, 3)
    const update = (day: number) => new Date(2026, 11, day, 23, 58).toISOString()
    vi.spyOn(Date, 'now').mockReturnValue(+now)
    try {
      renderWorkspace({ sessions: config({
        presentation: 'group', activeSessionId: 'reply', respondingSessionIds: new Set(['live']),
        totalCount: 7, sessions: [
          session('reply', { status: 'attention', reason: 'Choose a site', updatedAt: update(20) }),
          session('live', { updatedAt: update(19) }),
          session('later', { status: 'scheduled', updatedAt: now.toISOString() }),
          session('failed', { status: 'failed', updatedAt: null }),
          session('done', { status: 'finished', lastWords: 'All checked', isPinned: true, updatedAt: update(18) }),
          session('quiet', { updatedAt: null }),
        ],
      }) })
      expect(screen.getAllByRole('heading').map(heading => heading.textContent))
        .toEqual(['Running now', 'Today', 'Yesterday', 'Earlier'])
      const group = (name: string) => within(screen.getByRole('region', { name }))
      expect(group('Running now').getByText('Running')).toBeTruthy()
      expect(group('Today').getByText('Scheduled')).toBeTruthy()
      const reply = group('Yesterday').getByRole('link', { current: 'page' })
      expect(reply.textContent).toContain('Choose a site')
      expect(within(reply).getByText('5m')).toBeTruthy()
      expect(group('Earlier').getByText('Failed')).toBeTruthy()
      const done = group('Earlier').getByRole('link', { name: /Session done/ })
      expect(within(done).getByText('Finished')).toBeTruthy()
      expect(within(done).getByText('All checked')).toBeTruthy()
      // A row is named by its title; its pin, state, last words and time are its description.
      const described = (link: HTMLElement) => (link.getAttribute('aria-describedby') ?? '').split(' ')
        .map(id => document.getElementById(id)?.textContent).join(' ')
      expect(described(done)).toContain('Pinned')
      expect(described(reply)).toBe('Needs you Choose a site 5m')
      expect(group('Earlier').getByRole('link', { name: 'Session done' })).toBe(done)
      expect(group('Earlier').getByRole('link', { name: 'Session quiet' }).textContent?.trim()).toBe('Session quiet')
      expect(screen.getAllByRole('link').at(-1)?.getAttribute('href')).toBe('/app/ws_1/history')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('keeps one Chats button in the collapsed rail instead of one per day', () => {
    const now = new Date(2026, 11, 21, 12)
    vi.spyOn(Date, 'now').mockReturnValue(+now)
    try {
      renderWorkspace({ railLabels: false, sessions: config({ presentation: 'group', respondingSessionIds: new Set(['live']), sessions: [
        session('today', { updatedAt: now.toISOString() }),
        session('live', { updatedAt: new Date(2026, 11, 19).toISOString() }),
      ] }) })
      expect(screen.getAllByRole('button', { name: 'Chats' })).toHaveLength(1)
      expect(screen.queryByRole('button', { name: 'History' })).toBeNull()
      for (const day of ['Running now', 'Today']) expect(screen.queryByRole('button', { name: day })).toBeNull()
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('updates the time while the menu stays open', () => {
    vi.useFakeTimers()
    try {
      const now = new Date(2026, 11, 21, 12)
      vi.setSystemTime(now)
      renderWorkspace({ sessions: config({ sessions: [session('a', { updatedAt: now.toISOString() })] }) })
      expect(screen.getByText('now')).toBeTruthy()
      act(() => vi.advanceTimersByTime(60000))
      expect(screen.getByText('1m')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses shared longest-prefix active-route resolution', () => {
    renderWorkspace({
      sessions: config(),
      activeRoute: {
        pathname: '/app/ws_1/chat/new',
        base: '/app/ws_1',
        routes: [
          { id: 'chat', path: '/chat' },
          { id: 'new', path: '/chat/new' },
        ],
      },
    })

    expect(screen.getByRole('link', { name: 'New', current: 'page' })).toBeTruthy()
  })

  it('adds the shared History route to active navigation automatically', () => {
    renderWorkspace({
      sessions: config(),
      activeRoute: {
        pathname: '/app/ws_1/history',
        base: '/app/ws_1',
        routes: [{ id: 'new', path: '/chat/new' }],
      },
    })

    expect(screen.getByRole('link', { name: 'History', current: 'page' })).toBeTruthy()
  })

  it('adds any number of registered apps and follows live row updates', () => {
    const apps = {
      icon: HistoryIcon,
      items: [
        { id: 'alpha', name: 'Alpha' },
        { id: 'beta', name: 'Beta' },
      ],
      hrefForApp: (id: string) => '/app/ws_1/apps/' + id,
    }
    const activeRoute = {
      pathname: '/app/ws_1/apps/beta',
      base: '/app/ws_1',
      routes: [{ id: 'new', path: '/chat/new' }],
    }
    const { rerender } = renderWorkspace({ apps, activeRoute })

    expect(screen.getByRole('link', { name: 'Alpha' }).getAttribute('href')).toBe('/app/ws_1/apps/alpha')
    expect(screen.getByRole('link', { name: 'Beta', current: 'page' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Alpha' }).getAttribute('aria-current')).toBeNull()

    rerender(
      <AgentWorkspaceLayout
        navItems={[{ id: 'new', label: 'New', icon: HistoryIcon, href: '/app/ws_1/chat/new' }]}
        sessions={config()}
        apps={{ ...apps, items: [{ id: 'alpha', name: 'Alpha 2' }, { id: 'gamma', name: 'Gamma' }] }}
        activeRoute={{ ...activeRoute, pathname: '/app/ws_1/apps/gamma' }}
      >
        <div>content</div>
      </AgentWorkspaceLayout>,
    )
    expect(screen.queryByRole('link', { name: 'Beta' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Alpha 2' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Gamma', current: 'page' })).toBeTruthy()
  })

  it('rejects app hrefs outside the workspace route', () => {
    expect(() => renderWorkspace({
      apps: {
        icon: HistoryIcon,
        items: [{ id: 'alpha', name: 'Alpha' }],
        hrefForApp: () => '/another-workspace/apps/alpha',
      },
      activeRoute: {
        pathname: '/app/ws_1/apps/alpha',
        base: '/app/ws_1',
        routes: [],
      },
    })).toThrow('under the active workspace')
  })

  it('does not invent a History route when the product gives an unrelated URL', () => {
    renderWorkspace({
      sessions: config({ href: '/history' }),
      activeRoute: {
        pathname: '/app/ws_1/history',
        base: '/app/ws_1',
        routes: [{ id: 'new', path: '/chat/new' }],
      },
    })

    expect(screen.getByText('History').parentElement?.parentElement?.className).not.toContain('bg-[var(--accent-surface-strong)]')
  })
})

function renderWorkspace(over: Partial<Parameters<typeof AgentWorkspaceLayout>[0]> = {}) {
  return render(
    <AgentWorkspaceLayout
      navItems={[{ id: 'new', label: 'New', icon: HistoryIcon, href: '/app/ws_1/chat/new' }]}
      sessions={config()}
      {...over}
    >
      <div>content</div>
    </AgentWorkspaceLayout>,
  )
}
