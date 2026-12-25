import { useCallback, useRef, useState } from 'react'
import { useBrowserLayoutEffect } from './controls'

// An app binding the hook explicitly owns its viewport (including any jump
// button). ChatMessages must not register a second set of input handlers.
const managed = new WeakMap<HTMLElement, () => void>()

/** Follow a growing transcript only while its reader stays at the bottom.
 * Bind the refs to the scrolling viewport and its content. ResizeObserver also
 * covers streamed markdown, image loads and tool disclosures without callers
 * maintaining a list of every update that can change the transcript height.
 *
 * Call `pauseFollowing(event.currentTarget)` when the reader opens something
 * inside the transcript, such as a file: following stops, and that element
 * keeps its place on screen while content above or below it loads, until the
 * reader scrolls or jumps to the latest message.
 */
export function useChatScroll() {
  const scroll = useScrollController()
  const current = useRef<HTMLDivElement | null>(null)
  const resume = useRef(scroll.resume)
  useBrowserLayoutEffect(() => { resume.current = scroll.resume }, [scroll.resume])
  const viewportRef = useCallback((node: HTMLDivElement | null) => {
    if (current.current) managed.delete(current.current)
    current.current = node
    if (node) managed.set(node, () => resume.current())
    scroll.viewportRef(node)
  }, [scroll.viewportRef])
  return { viewportRef, contentRef: scroll.contentRef, following: scroll.following, jumpToLatest: scroll.jumpToLatest, pauseFollowing: scroll.pauseFollowing }
}

function useScrollController() {
  const [viewport, viewportRef] = useState<HTMLElement | null>(null)
  const [content, contentRef] = useState<HTMLElement | null>(null)
  const [following, setFollowing] = useState(true)
  const followingRef = useRef(true)
  const previousTop = useRef(0)
  // What the reader opened, and how far below the viewport's top it was.
  const held = useRef<{ target: Element; top: number } | null>(null)
  const follow = useCallback((value: boolean) => {
    held.current = null
    followingRef.current = value
    setFollowing(value)
  }, [])
  const pauseFollowing = useCallback((target?: Element | null) => {
    follow(false)
    if (viewport && target) held.current = { target, top: target.getBoundingClientRect().top - viewport.getBoundingClientRect().top }
  }, [follow, viewport])
  const scrollToBottom = useCallback(() => {
    if (viewport) {
      viewport.scrollTop = viewport.scrollHeight
      previousTop.current = viewport.scrollTop
    }
  }, [viewport])
  const resume = useCallback(() => {
    follow(true)
    scrollToBottom()
  }, [follow, scrollToBottom])
  const jumpToLatest = useCallback(() => {
    resume()
    viewport?.focus({ preventScroll: true })
  }, [viewport, resume])

  useBrowserLayoutEffect(() => {
    if (!viewport || !content) return
    if (!followingRef.current) viewport.scrollTop = previousTop.current
    previousTop.current = viewport.scrollTop
    const scroll = () => { previousTop.current = viewport.scrollTop }
    const resumeAtBottom = () => requestAnimationFrame(() => {
      if (viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 24) follow(true)
    })
    const wheel = (event: WheelEvent) => {
      held.current = null
      if (viewport.scrollHeight <= viewport.clientHeight) return
      if (event.deltaY < 0) follow(false)
      else if (event.deltaY > 0) resumeAtBottom()
    }
    let touchY = 0
    const touchStart = (event: TouchEvent) => {
      held.current = null
      touchY = event.touches[0]?.clientY ?? 0
    }
    const touchMove = (event: TouchEvent) => {
      const nextY = event.touches[0]?.clientY ?? touchY
      if (nextY > touchY && viewport.scrollHeight > viewport.clientHeight) follow(false)
      else if (nextY < touchY) resumeAtBottom()
      touchY = nextY
    }
    const key = (event: KeyboardEvent) => {
      held.current = null
      // Native End targets an old bottom while output is still growing.
      // An explicit return to latest follows the current bottom immediately.
      if (event.key === 'End' && event.target === viewport) {
        event.preventDefault()
        follow(true)
        scrollToBottom()
      }
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) follow(false)
      if (['ArrowDown', 'PageDown'].includes(event.key) || (event.key === ' ' && !event.shiftKey)) resumeAtBottom()
    }
    let scrollbar = false
    const pointerDown = (event: PointerEvent) => {
      held.current = null
      scrollbar = event.target === viewport && event.offsetX >= viewport.clientWidth
      if (scrollbar) follow(false)
    }
    const pointerUp = () => {
      if (scrollbar) resumeAtBottom()
      scrollbar = false
    }
    const resize = () => {
      if (followingRef.current) return scrollToBottom()
      if (!held.current || !viewport.contains(held.current.target)) return
      const { target, top } = held.current
      const moved = target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - top
      if (Math.abs(moved) >= 1) viewport.scrollTop += moved
    }
    viewport.addEventListener('scroll', scroll)
    viewport.addEventListener('wheel', wheel, { passive: true })
    viewport.addEventListener('touchstart', touchStart, { passive: true })
    viewport.addEventListener('touchmove', touchMove, { passive: true })
    viewport.addEventListener('keydown', key)
    viewport.addEventListener('pointerdown', pointerDown)
    viewport.addEventListener('pointerup', pointerUp)
    viewport.addEventListener('pointercancel', pointerUp)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)
    // The list is a fragment. In a bare scrolling log, its rows are
    // direct children; observing the fixed viewport alone misses growth.
    const direct = content === viewport
    const observe = () => {
      observer?.disconnect()
      observer?.observe(viewport)
      if (!direct) observer?.observe(content)
      else for (const child of viewport.children) observer?.observe(child)
    }
    observe()
    const rows = direct && typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => { observe(); resize() }) : null
    rows?.observe(viewport, { childList: true })
    resize()
    return () => {
      rows?.disconnect()
      observer?.disconnect()
      viewport.removeEventListener('scroll', scroll)
      viewport.removeEventListener('wheel', wheel)
      viewport.removeEventListener('touchstart', touchStart)
      viewport.removeEventListener('touchmove', touchMove)
      viewport.removeEventListener('keydown', key)
      viewport.removeEventListener('pointerdown', pointerDown)
      viewport.removeEventListener('pointerup', pointerUp)
      viewport.removeEventListener('pointercancel', pointerUp)
    }
  }, [viewport, content, follow, scrollToBottom])

  return { viewportRef, contentRef, following, jumpToLatest, pauseFollowing, resume }
}

// Only the nearest bounded transcript may move. Never scroll the page,
// take focus from the composer or create a second scrollable wrapper.
export function useMessageFollow(threadId: string | undefined, loading: boolean, enabled: boolean) {
  // Resolve after the commit has attached the containing app's refs too.
  const [marker, markerRef] = useState<HTMLTemplateElement | null>(null)
  const { viewportRef, contentRef, resume } = useScrollController()
  const previous = useRef({ threadId, loading })
  const parent = useRef<HTMLElement | null>(null)

  useBrowserLayoutEffect(() => {
    if (!enabled || !marker) return
    let child = marker.parentElement
    let viewport = child
    while (viewport && viewport !== document.body && viewport !== document.documentElement) {
      if (managed.has(viewport) || /^(auto|scroll|overlay)$/.test(getComputedStyle(viewport).overflowY)) {
        parent.current = viewport
        if (!managed.has(viewport)) {
          viewportRef(viewport)
          contentRef(child ?? viewport)
        }
        break
      }
      child = viewport
      viewport = viewport.parentElement
    }
    return () => {
      parent.current = null
      viewportRef(null)
      contentRef(null)
    }
  }, [enabled, marker, viewportRef, contentRef])

  useBrowserLayoutEffect(() => {
    const last = previous.current
    previous.current = { threadId, loading }
    if (parent.current && (last.threadId !== threadId || (loading && !last.loading))) {
      const follow = managed.get(parent.current) ?? resume
      follow()
    }
  }, [loading, threadId, resume])
  return markerRef
}
