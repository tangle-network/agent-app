/**
 * Horizontal (top) and vertical (left) canvas rulers. Each ruler:
 * - Draws zoom-scaled tick marks via `buildRulerTicks` / `selectTickStep`.
 * - Shows a pointer-position indicator (a hairline that follows the cursor).
 * - Supports guide creation by dragging OUT of the ruler: a live preview line
 *   appears while dragging; on drop a `set_page_guides` command is emitted.
 * - Existing guides that are dragged BACK into the ruler are deleted.
 * - Renders saved guides persistently, Figma-style: a marker in the ruler
 *   track at each guide position, plus a thin line spanning the canvas (the
 *   GuidesCanvasOverlay sibling, aligned with the track coordinate space).
 *
 * All interaction math lives in ruler-math.ts and is testable without a DOM.
 * The rulers themselves are pure DOM (no Konva); they sit in a CSS grid slot
 * next to the workspace canvas.
 */

import { useRef, useState } from 'react'
import type { PageGuides } from '../../design-canvas/model'
import { buildRulerTicks, screenToDocumentPosition, selectTickStep } from './ruler-math'

const RULER_SIZE_PX = 20

export interface RulersProps {
  /** Page width in document px. */
  pageWidth: number
  /** Page height in document px. */
  pageHeight: number
  zoom: number
  /** How many doc-px of the canvas are scrolled off-screen left/top. */
  scrollLeft: number
  scrollTop: number
  showRulers: boolean
  guides: PageGuides
  /** Emitted when the user drops a guide or deletes one back into the ruler. */
  onGuidesChange(guides: PageGuides): void
}

/** Minimum px from ruler edge before a guide drag counts as "delete". */
const DELETE_THRESHOLD_PX = RULER_SIZE_PX + 4

export function Rulers({ pageWidth, pageHeight, zoom, scrollLeft, scrollTop, showRulers, guides, onGuidesChange }: RulersProps) {
  if (!showRulers) return null

  return (
    <>
      {/* Corner filler */}
      <div
        className="absolute top-0 left-0 z-20 shrink-0 border-b border-r border-[var(--border-default)] bg-[var(--bg-input)]"
        style={{ width: RULER_SIZE_PX, height: RULER_SIZE_PX }}
      />

      <Ruler direction="vertical" length={pageWidth} zoom={zoom} scroll={scrollLeft} guides={guides} onGuidesChange={onGuidesChange} />
      <Ruler direction="horizontal" length={pageHeight} zoom={zoom} scroll={scrollTop} guides={guides} onGuidesChange={onGuidesChange} />

      {/* Saved-guide lines spanning the canvas */}
      <GuidesCanvasOverlay guides={guides} zoom={zoom} scrollLeft={scrollLeft} scrollTop={scrollTop} />
    </>
  )
}

// ---------------------------------------------------------------------------
// One ruler
// ---------------------------------------------------------------------------

/** What differs between the two rulers, by the direction of the guides each one
 *  makes: the top ruler makes vertical guides, the left one horizontal guides. */
const RULERS = {
  vertical: {
    offset: 'left',
    track: 'absolute top-0 left-0 right-0 z-10 cursor-ew-resize select-none overflow-hidden border-b border-[var(--border-default)] bg-[var(--bg-input)]',
    trackSize: { height: RULER_SIZE_PX, marginLeft: RULER_SIZE_PX },
    tick: 'absolute bottom-0 w-px',
    majorTick: 'top-1.5',
    minorTick: 'top-[14px]',
    label: 'absolute -top-1 left-0.5',
    labelTurn: undefined,
    line: 'absolute top-0 bottom-0 w-px',
  },
  horizontal: {
    offset: 'top',
    track: 'absolute top-0 left-0 bottom-0 z-10 cursor-ns-resize select-none overflow-hidden border-r border-[var(--border-default)] bg-[var(--bg-input)]',
    trackSize: { width: RULER_SIZE_PX, marginTop: RULER_SIZE_PX },
    tick: 'absolute right-0 h-px',
    majorTick: 'left-1.5',
    minorTick: 'left-[14px]',
    label: 'absolute top-0.5 left-0',
    labelTurn: { transform: 'rotate(-90deg)', transformOrigin: '0 0', marginTop: 4 },
    line: 'absolute left-0 right-0 h-px',
  },
} as const

type GuideDirection = keyof typeof RULERS

/** Where a document position sits on screen: the track's marks and the canvas lines share it. */
function screenOffset(direction: GuideDirection, position: number, zoom: number, scroll: number) {
  return { [RULERS[direction].offset]: position * zoom - scroll * zoom }
}

interface RulerProps {
  /** The direction of the guides this ruler makes. */
  direction: GuideDirection
  /** Page size along the ruler in document px. */
  length: number
  zoom: number
  scroll: number
  guides: PageGuides
  onGuidesChange(guides: PageGuides): void
}

function Ruler({ direction, length, zoom, scroll, guides, onGuidesChange }: RulerProps) {
  const [pointer, setPointer] = useState<number | null>(null)
  const [dragGuide, setDragGuide] = useState<number | null>(null)
  const dragGuideIndexRef = useRef<number | null>(null)
  const look = RULERS[direction]

  const step = selectTickStep({ zoom, minMajorSpacingPx: 40 })
  const ticks = buildRulerTicks({ documentLength: length, step })

  /** Where the pointer is along the ruler, and how far it has left it towards the canvas, in screen px. */
  function locate(event: React.PointerEvent<HTMLDivElement>): { along: number; across: number } {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    return direction === 'vertical' ? { along: x, across: y } : { along: y, across: x }
  }

  const toDocument = (along: number) => screenToDocumentPosition({ pointerScreenPx: along, scrollOffset: scroll, zoom })
  const toScreen = (position: number) => screenOffset(direction, position, zoom, scroll)

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const position = toDocument(locate(event).along)
    // Take the existing guide the pointer is near (within 4 screen px).
    const threshold = 4 / zoom
    const nearIdx = guides[direction].findIndex((g) => Math.abs(g - position) <= threshold)
    dragGuideIndexRef.current = nearIdx >= 0 ? nearIdx : null
    setDragGuide(position)
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const { along, across } = locate(event)
    setPointer(along)
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    // Out on the canvas the guide shows; back in the ruler a release deletes it.
    setDragGuide(across > DELETE_THRESHOLD_PX ? toDocument(along) : null)
  }

  function handlePointerUp(event: React.PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    event.currentTarget.releasePointerCapture(event.pointerId)

    const { along, across } = locate(event)
    const existing = dragGuideIndexRef.current
    const positions = [...guides[direction]]
    if (across > DELETE_THRESHOLD_PX) positions[existing ?? positions.length] = toDocument(along)
    else if (existing !== null) positions.splice(existing, 1)

    dragGuideIndexRef.current = null
    setDragGuide(null)
    onGuidesChange({ ...guides, [direction]: positions })
  }

  return (
    <div
      className={look.track}
      style={look.trackSize}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={() => setPointer(null)}
    >
      {ticks.map((tick) => (
        <div
          key={tick.position}
          className={`${look.tick} bg-[var(--border-default)] ${tick.label !== null ? look.majorTick : look.minorTick}`}
          style={toScreen(tick.position)}
        >
          {tick.label !== null ? (
            <span
              className={`${look.label} whitespace-nowrap font-mono text-[9px] leading-none text-[var(--text-muted)]`}
              style={look.labelTurn}
            >
              {tick.label}
            </span>
          ) : null}
        </div>
      ))}

      {/* Saved-guide markers (persistent) */}
      {guides[direction].map((position, index) => (
        <div
          key={`guide-${index}`}
          data-guide-marker={direction}
          aria-hidden
          className={`pointer-events-none ${look.line} bg-[var(--brand-primary)]`}
          style={toScreen(position)}
        />
      ))}

      {/* Pointer indicator */}
      {pointer !== null ? (
        <div
          className={`pointer-events-none ${look.line} bg-[color-mix(in_srgb,var(--brand-primary)_60%,transparent)]`}
          style={{ [look.offset]: pointer }}
        />
      ) : null}

      {/* Live drag-guide preview */}
      {dragGuide !== null ? (
        <div
          className={`pointer-events-none ${look.line} bg-[var(--brand-primary)]`}
          style={toScreen(dragGuide)}
        />
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Saved-guide canvas overlay
// ---------------------------------------------------------------------------

interface GuidesCanvasOverlayProps {
  guides: PageGuides
  zoom: number
  scrollLeft: number
  scrollTop: number
}

/** Thin lines spanning the canvas for every saved guide. The overlay's origin
 *  is offset by RULER_SIZE_PX on both axes so it shares the ruler tracks'
 *  coordinate space — each line uses the exact same screen math as its track
 *  marker and visually continues it across the canvas. pointer-events-none
 *  keeps the canvas below fully interactive; z-10 (with the tracks) paints
 *  the lines above the Konva stage, which sits in-flow beneath this overlay. */
function GuidesCanvasOverlay({ guides, zoom, scrollLeft, scrollTop }: GuidesCanvasOverlayProps) {
  if (guides.vertical.length === 0 && guides.horizontal.length === 0) return null

  return (
    <div
      aria-hidden
      className="pointer-events-none absolute right-0 bottom-0 z-10 overflow-hidden"
      style={{ left: RULER_SIZE_PX, top: RULER_SIZE_PX }}
    >
      {(['vertical', 'horizontal'] as const).flatMap((direction) => guides[direction].map((position, index) => (
        <div
          key={`${direction}-${index}`}
          data-guide-line={direction}
          className={`${RULERS[direction].line} bg-[var(--brand-primary)]`}
          style={screenOffset(direction, position, zoom, direction === 'vertical' ? scrollLeft : scrollTop)}
        />
      )))}
    </div>
  )
}
