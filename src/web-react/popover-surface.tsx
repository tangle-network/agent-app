/** Portaled popover placement, nested focus, and outside-click ownership. */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

// A modal can make all body siblings inert and trap focus inside its root.
// A menu opened there needs to stay in that tree, even in the top layer.
const modalOwner = (trigger: HTMLElement | null) =>
  trigger?.closest?.<HTMLElement>('dialog[open], [aria-modal="true"], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')

/**
 * Keyboard + pointer model for a trigger-and-popover pair, dependency-free.
 * Outside-mousedown and Escape both close; Escape also returns focus to the
 * trigger so keyboard users aren't dropped at the top of the document. The
 * returned `triggerProps` carry the ARIA contract (`aria-haspopup`/
 * `aria-expanded`); spread them onto the trigger button.
 *
 * `panelRef` belongs to the popover panel and MUST be wired when the panel is
 * rendered through {@link PopoverSurface}: a portaled panel is not inside
 * `containerRef`, so a container-only outside test reads every click on the
 * menu's own rows as an outside click and closes before the row's handler runs.
 */
export function usePopover<Trigger extends HTMLElement = HTMLButtonElement>(open: boolean, setOpen: (open: boolean) => void) {
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<Trigger>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onMouseDown(e: MouseEvent) {
      const target = e.target as Node
      if (containerRef.current?.contains(target)) return
      const panel = panelRef.current
      if (panel?.contains(target)) return
      // A popover opened FROM this one portals as a SIBLING at body level, so
      // `contains` cannot see it and a click on its rows would read as outside.
      // Surfaces stamp their ancestor chain, so descendancy survives the portal.
      const ownPath = panel?.getAttribute(POPOVER_SURFACE_ATTR)
      const hitPath =
        target instanceof Element
          ? target.closest(`[${POPOVER_SURFACE_ATTR}]`)?.getAttribute(POPOVER_SURFACE_ATTR)
          : null
      if (ownPath && hitPath && (hitPath === ownPath || hitPath.startsWith(`${ownPath}${POPOVER_PATH_SEPARATOR}`))) return
      // The shared package's lists have a portal of their own. Such a list belongs to the surface that holds its button.
      const list = target instanceof Element ? target.closest('[role="dialog"][id]') : null
      if (list && panel?.querySelector(`[aria-controls="${CSS.escape(list.id)}"]`)) return
      setOpen(false)
    }
    const modal = modalOwner(triggerRef.current)
    let reserved: KeyboardEvent | undefined
    function reserveEscape(e: KeyboardEvent) {
      // A modal can dismiss itself during document capture. Reserve Escape
      // first, letting an inner filter handle it before the menu closes.
      if (e.key !== 'Escape' || e.defaultPrevented || !modal?.contains(e.target as Node)) return
      const target = e.target as Node
      if (!panelRef.current?.contains(target) && !containerRef.current?.contains(target)) return
      reserved = e
      e.preventDefault()
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && (!e.defaultPrevented || reserved === e)) {
        const ownPath = panelRef.current?.getAttribute(POPOVER_SURFACE_ATTR)
        const focusedPath = document.activeElement?.closest(`[${POPOVER_SURFACE_ATTR}]`)?.getAttribute(POPOVER_SURFACE_ATTR)
        if (ownPath && focusedPath?.startsWith(`${ownPath}${POPOVER_PATH_SEPARATOR}`)) return
        e.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    if (modal) window.addEventListener('keydown', reserveEscape, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      if (modal) window.removeEventListener('keydown', reserveEscape, true)
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, setOpen])

  return {
    containerRef,
    triggerRef,
    panelRef,
    triggerProps: {
      ref: triggerRef,
      'aria-haspopup': true as const,
      'aria-expanded': open,
    },
  }
}

// ── PopoverSurface ────────────────────────────────────────────────────────

/** Distance between the trigger and the panel it opens. */
const POPOVER_GAP = 8
/** Preferred distance from each viewport edge. */
const POPOVER_VIEWPORT_MARGIN = 16
/** Give up the edge margin and trigger gap before shrinking below this height. */
const POPOVER_MIN_HEIGHT = 120

/**
 * Marks the portaled panel in the DOM. Products and audits (see
 * `playground/scripts/popover-hit-test.mjs`) select on this rather than on a
 * Tailwind class, which is presentation and free to change.
 *
 * Its VALUE is the surface's ancestor path (`outer/inner`), which is what
 * restores "is this click inside my popover" after the portal flattens two
 * nested panels into two siblings of `<body>`.
 */
export const POPOVER_SURFACE_ATTR = 'data-agent-app-popover'
const POPOVER_PATH_SEPARATOR = '/'

/**
 * `PopoverSurface` is now mounted (closed) inside every server-rendered
 * composer, so its hooks run on the server once per composer per request.
 * React 18 logs "useLayoutEffect does nothing on the server" for that; React 19
 * does not (measured silent on react-dom 19.2.8). The peer floor is `react >=18`,
 * so bind the synchronous hook only where there is a DOM and the effect hook
 * elsewhere — placement never runs on the server either way.
 */
export const useBrowserLayoutEffect = typeof document !== 'undefined' ? useLayoutEffect : useEffect

export interface PopoverSurfaceProps {
  open: boolean
  /** The trigger the panel anchors to — `usePopover`'s `triggerRef`. */
  triggerRef: RefObject<HTMLElement | null>
  /** `usePopover`'s `panelRef`; also what the outside-click test consults. */
  panelRef: RefObject<HTMLDivElement | null>
  /** Presentation classes. Placement and elevation are owned here — a caller
   *  must not pass `absolute`/`fixed`/`top-*`/`bottom-*`/`z-*`. */
  className?: string
  role?: string
  id?: string
  'aria-label'?: string
  /** Make the panel at least as wide as its trigger. A portaled panel has no
   *  `w-full` to inherit — the trigger is no longer its offset parent — so a
   *  menu that used to stretch to a full-width trigger declares it here. */
  matchTriggerWidth?: boolean
  /** Preferred side. `above` suits controls docked at the bottom of a composer;
   *  `below` suits headers, rows, and rails. Either flips when the other side has more room. */
  side?: 'above' | 'below'
  /** Which trigger edge the panel lines up with. `end` keeps a row's trailing menu over the row. */
  align?: 'start' | 'end'
  /** Opt in to remeasurement when asynchronous or filtered content changes. */
  contentKey?: unknown
  children: ReactNode
}

/**
 * The floating panel every canonical picker opens.
 *
 * It portals to the owning modal or `document.body` and anchors itself to the
 * trigger in viewport coordinates, because an in-place `absolute` panel's
 * visibility is decided by markup this package does not own. Measured in
 * production: the shipped chat composer docks these controls inside a
 * horizontally scrolling rail (`overflow-x-auto`), and a scroll container
 * clips every positioned descendant whose containing block sits inside it —
 * so a correct 420x457 menu with correct coordinates painted zero pixels and
 * could not be clicked. An ancestor `transform`/`filter`/`contain` would trap
 * it the same way through the stacking context instead of the clip. A modal
 * uses the browser top layer so a transformed sheet cannot clip the panel.
 *
 * Placement prefers ABOVE the trigger (these controls dock at the bottom of a
 * composer), flips below when there is more room there, clamps horizontally
 * into the viewport, and caps its own height to the space on the chosen side.
 * The panel is `visibility: hidden` for the measure pass so it never paints at
 * the pre-placement origin.
 */
export function PopoverSurface({
  open,
  triggerRef,
  panelRef,
  className,
  role,
  id,
  'aria-label': ariaLabel,
  matchTriggerWidth,
  side = 'above',
  align = 'start',
  contentKey,
  children,
}: PopoverSurfaceProps) {
  const surfaceId = useId()
  const modal = open ? modalOwner(triggerRef.current) : null
  const topLayer = !!modal && typeof modal.showPopover === 'function'
  const place = useCallback(() => {
    const trigger = triggerRef.current
    const panel = panelRef.current
    if (!trigger || !panel) return
    const anchor = trigger.getBoundingClientRect()
    // Fixed coordinates are relative to the layout viewport. The keyboard
    // and pinch zoom can leave only part of that viewport visible.
    const viewport = window.visualViewport
    const leftEdge = (viewport?.offsetLeft ?? 0) + POPOVER_VIEWPORT_MARGIN
    const viewportHeight = viewport?.height ?? window.innerHeight
    const viewportTop = viewport?.offsetTop ?? 0
    const width = Math.max(0, (viewport?.width ?? window.innerWidth) - 2 * POPOVER_VIEWPORT_MARGIN)

    // Measure with the picker's own CSS caps, never a previous placement's
    // clamp. A flex panel with a scrolling child can have a small scrollHeight
    // even with hundreds of options. Resolve wrapping before choosing a side.
    const style = panel.style
    // Temporarily removing a clamp can reset scrollTop, even synchronously.
    // Some controls scroll the panel itself, others scroll a child below search.
    const scrolled = style.maxHeight || style.maxWidth
      ? [panel, ...Array.from(panel.children)].filter(el => el.scrollTop).map(el => [el, el.scrollTop] as const)
      : []
    style.left = '0px'
    style.top = '0px'
    style.maxWidth = ''
    style.maxHeight = ''
    style.overflowY = ''
    style.minWidth = matchTriggerWidth ? `${Math.min(width, anchor.width)}px` : ''
    if (panel.offsetWidth > width) {
      style.maxWidth = `${width}px`
      // A fixed CSS minimum (for example a studio menu) wins over max-width.
      if (!matchTriggerWidth && panel.offsetWidth > Math.ceil(width)) style.minWidth = '0px'
    }
    const naturalHeight = panel.getBoundingClientRect().height
    const roomAbove = anchor.top - viewportTop
    const roomBelow = viewportTop + viewportHeight - anchor.bottom
    const needed = naturalHeight + POPOVER_GAP + POPOVER_VIEWPORT_MARGIN
    const above = side === 'above'
      ? needed <= roomAbove || roomAbove >= roomBelow
      : !(needed <= roomBelow || roomBelow >= roomAbove)
    const room = Math.min(viewportHeight, above ? roomAbove : roomBelow)
    const spare = Math.max(0, room - POPOVER_MIN_HEIGHT)
    const gap = Math.min(POPOVER_GAP, spare)
    const inset = Math.min(POPOVER_VIEWPORT_MARGIN, spare - gap)
    const topEdge = viewportTop + inset
    const height = viewportHeight - 2 * inset
    // A tall editor can fill the visible viewport when the keyboard opens.
    const floor = Math.min(anchor.height, POPOVER_MIN_HEIGHT)
    const maxHeight = Math.min(height, Math.max(floor, room - gap - inset))
    if (naturalHeight > maxHeight) {
      style.maxHeight = `${maxHeight}px`
      // Direct action lists and source notes have no scrolling child.
      if (panel.scrollHeight > panel.clientHeight) style.overflowY = 'auto'
    }

    const panelWidth = panel.offsetWidth
    const panelHeight = Math.min(naturalHeight, maxHeight)
    const preferredLeft = align === 'end' ? anchor.right - panelWidth : anchor.left
    const preferredTop = above ? anchor.top - gap - panelHeight : anchor.bottom + gap
    style.left = `${Math.max(leftEdge, Math.min(preferredLeft, leftEdge + width - panelWidth))}px`
    style.top = `${Math.max(topEdge, Math.min(preferredTop, topEdge + height - panelHeight))}px`
    for (const [el, top] of scrolled) el.scrollTop = top
    style.visibility = 'visible'
  }, [align, matchTriggerWidth, panelRef, side, triggerRef])

  useBrowserLayoutEffect(() => {
    if (!open) return
    const panel = panelRef.current
    if (topLayer && panel?.isConnected && !panel.matches(':popover-open')) panel.showPopover()
    place()
  }, [open, place, contentKey, className, topLayer, panelRef])

  useEffect(() => {
    if (!open) return
    const panel = panelRef.current
    const trigger = triggerRef.current
    if (!trigger || !panel) return
    const onScroll = (event: Event) => {
      // A scrolling choice list doesn't move its own trigger. Releasing
      // its height constraint here would also reset the reader's scroll.
      if (!(event.target instanceof Node && panel.contains(event.target))) place()
    }
    const viewport = window.visualViewport
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    observer?.observe(trigger)
    observer?.observe(panel)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', place)
    viewport?.addEventListener('scroll', place)
    viewport?.addEventListener('resize', place)
    return () => {
      observer?.disconnect()
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', place)
      viewport?.removeEventListener('scroll', place)
      viewport?.removeEventListener('resize', place)
    }
  }, [open, place, panelRef, triggerRef, topLayer])

  if (!open || typeof document === 'undefined') return null

  const ownerPath = triggerRef.current?.closest?.(`[${POPOVER_SURFACE_ATTR}]`)?.getAttribute(POPOVER_SURFACE_ATTR)
  const path = ownerPath ? `${ownerPath}${POPOVER_PATH_SEPARATOR}${surfaceId}` : surfaceId

  return createPortal(
    <div
      ref={panelRef}
      id={id}
      role={role}
      aria-label={ariaLabel}
      popover={topLayer ? 'manual' : undefined}
      style={{ position: 'fixed', visibility: 'hidden', boxSizing: 'border-box', top: 0, left: 0,
        ...(topLayer ? { margin: 0, bottom: 'auto', right: 'auto' } : {}) }}
      {...{ [POPOVER_SURFACE_ATTR]: path }}
      className={`z-[1000] ${className ?? ''}`}
    >
      {children}
    </div>,
    modal ?? document.body,
  )
}
