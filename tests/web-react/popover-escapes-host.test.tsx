// @vitest-environment jsdom
/** History and record actions remain reachable in a scrolling host. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, type ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { POPOVER_SURFACE_ATTR } from '../../src/web-react/controls'
import { SessionHistoryPanel, type SessionHistoryState } from '../../src/web-react/session-history'
import type { SessionSummary } from '../../src/session-shell/index'
import { RecordGrid, type RecordGridColumn, type RecordGridRow } from '../../src/web-react/record-grid'
import type { AsyncResourceState } from '../../src/web-react/async'

afterEach(cleanup)

const HOST_ID = 'host-scroll-rail'

/**
 * The host container that broke the pickers, reproduced by MECHANISM rather
 * than by class name: jsdom compiles no Tailwind, so `overflow-x-auto` would
 * be an inert string here. The inline style is what `overflow-x-auto` computes
 * to in the shipped `@tangle-network/sandbox-ui` composer rail.
 */
function ScrollRailHost({ children }: { children: ReactNode }) {
  return createElement('div', { id: HOST_ID, style: { overflowX: 'auto', display: 'flex' } }, children)
}

function host(): HTMLElement {
  const el = document.getElementById(HOST_ID)
  if (!el) throw new Error('host rail did not render')
  return el
}

function openPanels(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(`[${POPOVER_SURFACE_ATTR}]`))
}

/** Every assertion that makes a host container unable to hide the panel. */
function expectEscapesHost(panel: HTMLElement) {
  expect(host().contains(panel), 'panel is inside the clipping host — a scroll container erases it').toBe(false)
  expect(panel.parentElement, 'panel must portal to document.body').toBe(document.body)
  expect(panel.style.position, 'viewport-anchored placement').toBe('fixed')
}

function testSession(id: string, over: Partial<SessionSummary> = {}): SessionSummary {
  return { id, title: `Session ${id}`, updatedAt: '2026-07-24T10:00:00.000Z', ...over }
}

function renderSessionRowMenuInHost() {
  const onRename = vi.fn()
  const onDelete = vi.fn()
  const history: SessionHistoryState = {
    items: [testSession('a')],
    hasMore: false,
    isLoadingFirst: false,
    isLoadingMore: false,
    isError: false,
    loadMore: () => {},
    retry: () => {},
    reload: () => {},
  }
  render(
    createElement(
      ScrollRailHost,
      null,
      createElement(SessionHistoryPanel, {
        history,
        hasAnySessions: true,
        query: '',
        onQueryChange: () => {},
        sort: 'newest',
        onSortChange: () => {},
        hrefForSession: (id: string) => `/app/ws_1/chat/${id}`,
        onRename,
        onDelete,
      }),
    ),
  )
  return { onRename, onDelete }
}

describe('session-history kebab menu escapes its host container', () => {
  it('the row-actions panel portals out of a scrolling host', () => {
    renderSessionRowMenuInHost()
    fireEvent.click(screen.getByLabelText('Session actions'))
    const panel = openPanels()
    expect(panel).toHaveLength(1)
    expectEscapesHost(panel[0]!)
    expect(within(panel[0]!).getByText('Rename')).toBeTruthy()
    expect(within(panel[0]!).getByText('Delete')).toBeTruthy()
  })

  it('a click on a portaled row action still reaches its handler', () => {
    const { onDelete } = renderSessionRowMenuInHost()
    fireEvent.click(screen.getByLabelText('Session actions'))
    const row = within(openPanels()[0]!).getByText('Delete')
    fireEvent.mouseDown(row)
    fireEvent.click(row)
    expect(onDelete).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }))
  })
})

// ---------------------------------------------------------------------------
// record-grid source popover
// ---------------------------------------------------------------------------

const RECORD_GRID_COLUMNS: RecordGridColumn[] = [
  { id: 'holder', kind: 'text', header: 'Holder', required: true },
  { id: 'shares', kind: 'number', header: 'Shares', integer: true, min: 1 },
]

const RECORD_GRID_ROWS: RecordGridRow[] = [
  {
    id: 'r1',
    values: { holder: 'Jane', shares: 100 },
    sources: {
      shares: {
        quote: 'Rowan Vale — 100 shares of Common Stock',
        label: 'stock-purchase-agreement.pdf',
        locator: 'p.3',
        href: 'https://vault/spa.pdf',
        basis: 'extracted',
      },
    },
  },
]

function readyRecordGridState(): AsyncResourceState<readonly RecordGridRow[]> {
  return { status: 'ready', value: RECORD_GRID_ROWS, retry: () => {} }
}

function renderRecordGridInHost() {
  render(
    createElement(
      ScrollRailHost,
      null,
      createElement(RecordGrid, {
        columns: RECORD_GRID_COLUMNS,
        state: readyRecordGridState(),
        caption: 'Cap table',
        empty: { title: 'No holders yet', description: 'Add a founder or an investor.' },
      }),
    ),
  )
}

describe('record-grid source popover escapes its host container', () => {
  it('the provenance panel portals out of a scrolling host', () => {
    renderRecordGridInHost()
    fireEvent.click(screen.getByRole('button', { name: 'Source for Shares, Jane' }))
    const panel = openPanels()
    expect(panel).toHaveLength(1)
    expectEscapesHost(panel[0]!)
    expect(within(panel[0]!).getByText(/stock-purchase-agreement\.pdf/)).toBeTruthy()
  })

  it('an outside click still closes the provenance panel', () => {
    renderRecordGridInHost()
    fireEvent.click(screen.getByRole('button', { name: 'Source for Shares, Jane' }))
    expect(openPanels()).toHaveLength(1)
    fireEvent.mouseDown(document.body)
    expect(openPanels()).toHaveLength(0)
  })
})
