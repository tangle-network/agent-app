import type { Meta, StoryObj } from '@storybook/react'
import { useState } from 'react'
import { ResizeHandle } from '../../web-react/resize-handle'

/**
 * The panel's drag-to-resize grip, mounted on the left edge of a stand-in
 * panel — the same wiring the dock uses (the launcher's `panel` width), minus the
 * localStorage persistence: preview on every move, commit once on release,
 * arrow keys nudge in 24px steps when the grip is focused.
 */
const meta: Meta<typeof ResizeHandle> = {
  title: 'Assistant/ResizeHandle',
  component: ResizeHandle,
  parameters: { layout: 'fullscreen' },
}

export default meta
type Story = StoryObj<typeof ResizeHandle>

const MIN_WIDTH = 360
const MAX_WIDTH = 720

function clampWidth(w: number): number {
  return Math.min(Math.max(Math.round(w), MIN_WIDTH), MAX_WIDTH)
}

function ResizeHarness() {
  const [width, setWidth] = useState(440)
  return (
    <div className="flex h-screen flex-col">
      <p className="shrink-0 px-4 py-2 text-muted-foreground text-xs">
        Drag the grip on the panel’s left edge, or focus it and press ← / →.
        Committed width logs to the console ({MIN_WIDTH}–{MAX_WIDTH}px).
      </p>
      <div className="relative flex min-h-0 flex-1 justify-end bg-secondary">
        <div
          className="relative flex h-full flex-col border-border border-l bg-background shadow-xl"
          style={{ width }}
        >
          <ResizeHandle
            label="Resize assistant panel"
            width={width}
            minWidth={MIN_WIDTH}
            maxWidth={MAX_WIDTH}
            onPreview={(next) => setWidth(clampWidth(next))}
            onCommit={(next) => {
              const clamped = clampWidth(next)
              setWidth(clamped)
              console.log('[story] commit width', clamped)
            }}
            onNudge={(delta) => setWidth((w) => clampWidth(w + delta))}
          />
          <div className="border-border border-b px-4 py-3">
            <span className="font-medium text-foreground text-sm">Assistant</span>
          </div>
          <div className="flex flex-1 items-center justify-center p-4">
            <span className="text-muted-foreground text-sm">{width}px wide</span>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Drag the panel's left edge, or focus the grip and use ← / →. The committed
 *  width logs on release. */
export const Interactive: Story = {
  name: 'Interactive',
  render: () => <ResizeHarness />,
}

function StackedReader() {
  const [height, setHeight] = useState(50)
  return (
    <main
      className="relative grid h-dvh overflow-hidden bg-background text-foreground"
      style={{ gridTemplateRows: height + '% minmax(0, 1fr)' }}
    >
      <section className="overflow-auto border-border border-b p-5">
        <h2 className="font-medium">Delivery plan</h2>
        <p className="mt-3 text-muted-foreground text-sm">
          The shortest route found so far covers 180.88 km with 32 stops.
        </p>
      </section>
      <ResizeHandle
        label="Resize report"
        percent={height}
        minPercent={30}
        maxPercent={70}
        onResize={setHeight}
        onReset={() => setHeight(50)}
      />
      <section className="overflow-auto bg-secondary p-5">
        <h2 className="font-medium">Conversation</h2>
        <p className="mt-3 text-sm">Which part of the route changed?</p>
        <p className="mt-3 text-muted-foreground text-sm">
          The order of the stops between the library and the market reversed.
        </p>
      </section>
    </main>
  )
}

/** Move the split with a finger or the up and down arrows. Double-click to reset. */
export const Stacked: Story = {
  render: () => <StackedReader />,
}
