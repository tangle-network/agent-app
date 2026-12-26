import type { Meta, StoryObj } from '@storybook/react'
import { Suspense, useState } from 'react'

import { RouteChunkBoundary, RouteLoading, hasUnsentText, lazyRoute } from '../../web-react'

const LaterPage = lazyRoute(async () => (await import('./LaterPage')).LaterPage)

function OpensLater() {
  const [open, setOpen] = useState(false)
  return (
    <div className="space-y-4 text-foreground">
      <label className="block text-sm">Message<textarea className="mt-1 block w-full rounded-md border border-border bg-background p-2" /></label>
      <button type="button" className="min-h-11 rounded-md border border-border px-3 text-sm" onClick={() => setOpen(true)}>Open the page</button>
      {open && <RouteChunkBoundary loadFailuresOnly autoReloadOnChunkError={() => !hasUnsentText()}>
        <Suspense fallback={<RouteLoading />}><LaterPage /></Suspense>
      </RouteChunkBoundary>}
    </div>
  )
}

function FailedRoute(): never {
  throw new TypeError('Failed to fetch dynamically imported module: https://app.example/assets/WorkspaceAppsView-oldhash.js')
}

function MissingStylesheet(): never {
  throw new Error('Unable to preload CSS for https://app.example/assets/WorkspaceAppsView-oldhash.css')
}

const meta: Meta<typeof RouteChunkBoundary> = {
  title: 'ChatControls/RouteChunkBoundary',
  component: RouteChunkBoundary,
  parameters: { layout: 'centered' },
  decorators: [(Story) => <div className="w-[420px] max-w-full p-4"><Story /></div>],
}

export default meta
type Story = StoryObj<typeof RouteChunkBoundary>

export const LoadFailure: Story = {
  parameters: { docs: { description: { story: 'A stale route chunk leaves a recovery action that requests the current document.' } } },
  render: () => <RouteChunkBoundary><FailedRoute /></RouteChunkBoundary>,
}

export const MissingStyles: Story = {
  parameters: { docs: { description: { story: 'A missing stylesheet offers the same recovery action. An open editor waits for the reader to choose whether to reload.' } } },
  render: () => <RouteChunkBoundary><MissingStylesheet /></RouteChunkBoundary>,
}

export const Loaded: Story = {
  render: () => <RouteChunkBoundary><div className="rounded-xl border border-border bg-card p-5">Route loaded</div></RouteChunkBoundary>,
}

/** Lose the page's file with the browser's own tools to see each way back. `tests/browser/lost-file.mjs` does. */
export const OpenedLater: Story = { render: () => <OpensLater /> }
