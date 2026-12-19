import {
  type JSX,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react'

import type { Generation } from '../studio/generation'
import type { StudioMediaActions, VaultSaveResult } from '../studio/ports'
import { MediaTile } from './media-tile'
import { MediaViewerModal } from './media-viewer'
import { StudioComposer, type StudioComposerProps } from './studio-composer'
import { ConfirmDialog } from '../vault/ConfirmDialog'
import { useStudioPlayback } from './studio-playback'
import { useStudioToast } from './studio-toasts'
import { useBatchNavigation } from './use-batch-navigation'
import { useDeferredDelete } from './use-deferred-delete'
import { useVaultSaveState } from './use-vault-save-state'

export interface StudioHomeScreenProps {
  /** Newest first, from the host loader (host runs useStudioGenerations). */
  generations: Generation[]
  onGenerated: (generation: Generation) => void
  onOpenGeneration: (batchKey: string, first: Generation) => void
  onOpenHistory: () => void
  workspaceId?: string
  pickReferenceImage?: () => Promise<string | null>
  sendTone?: StudioComposerProps['sendTone']
  actions?: StudioMediaActions
  recentLimit?: number
  className?: string
}

/**
 * Studio's create-and-recent-media landing screen. The host must render this
 * inside both `StudioToastProvider` and `StudioPlaybackProvider`.
 */
export function StudioHomeScreen({
  generations,
  onGenerated,
  onOpenGeneration,
  onOpenHistory,
  workspaceId,
  pickReferenceImage,
  sendTone,
  actions,
  recentLimit = 20,
  className,
}: StudioHomeScreenProps): JSX.Element {
  const [viewer, setViewer] = useState<Generation | null>(null)
  const [confirmTargets, setConfirmTargets] = useState<Generation[] | null>(null)
  const playback = useStudioPlayback()
  const { toast } = useStudioToast()
  const { generations: savedGenerations, applySaveResults } = useVaultSaveState(generations)
  const deferredDelete = useDeferredDelete({
    remove: actions?.remove ?? (async () => {}),
  })
  const navigateNewBatch = useBatchNavigation({ seed: savedGenerations, onOpenGeneration })

  const wrappedOnGenerated = useCallback((generation: Generation) => {
    onGenerated(generation)
    navigateNewBatch(generation)
  }, [navigateNewBatch, onGenerated])

  const visible = useMemo(
    () => savedGenerations.filter((generation) => !deferredDelete.pendingIds.has(generation.id)),
    [deferredDelete.pendingIds, savedGenerations],
  )
  const renderedViewer = viewer
    ? savedGenerations.find((generation) => generation.id === viewer.id) ?? viewer
    : null
  const requestDelete = actions?.remove
    ? (generation: Generation) => setConfirmTargets([generation])
    : undefined

  const onSaved = useCallback((results: readonly VaultSaveResult[]) => {
    applySaveResults(results)
    const first = results[0]
    if (first) toast({ message: `Saved to vault · ${first.vaultPath}` })
  }, [applySaveResults, toast])

  useEffect(() => playback.stop, [playback.stop])

  function confirmDelete(): void {
    const targets = confirmTargets
    setConfirmTargets(null)
    if (!targets?.length) return
    if (viewer && targets.some((target) => target.id === viewer.id)) setViewer(null)
    deferredDelete.request(targets)
  }

  return (
    <main className={className}>
      <div className="studio-home-top mx-auto w-full max-w-[868px] px-6 pt-[clamp(24px,22vh,220px)] max-[900px]:px-4">
        <h1 className="mb-11 text-center text-[1.75rem] font-medium tracking-tight text-foreground [text-wrap:balance] max-[640px]:text-[1.5rem]">
          What do you want to create?
        </h1>
        <StudioComposer
          variant="home"
          workspaceId={workspaceId}
          pickReferenceImage={pickReferenceImage}
          sendTone={sendTone}
          onGenerated={wrappedOnGenerated}
        />
      </div>

      {visible.length > 0 && (
        <section className="studio-home-recent mx-auto w-full max-w-[868px] px-6 pb-[72px] max-[900px]:px-4">
          <div className="mb-3 mt-[34px] flex items-center justify-between gap-3">
            <h2 className="text-[14px] font-medium text-foreground">Recent media</h2>
            <button
              type="button"
              onClick={onOpenHistory}
              className="h-8 whitespace-nowrap rounded-md px-1 text-[14px] font-medium text-foreground underline underline-offset-4 hover:decoration-foreground"
            >
              View history
            </button>
          </div>

          <div className="studio-grid studio-grid-library">
            {visible.slice(0, recentLimit).map((generation) => (
              <MediaTile
                key={generation.id}
                generation={generation}
                context="home"
                onOpen={setViewer}
                actions={actions}
                onRequestDelete={requestDelete}
                onSaved={onSaved}
              />
            ))}
          </div>
        </section>
      )}

      <MediaViewerModal
        generation={renderedViewer}
        onClose={() => setViewer(null)}
        actions={actions}
        onRequestDelete={requestDelete}
        onSaved={onSaved}
      />
      <ConfirmDialog
        open={confirmTargets !== null}
        title={`Delete ${confirmTargets?.length ?? 0} item${confirmTargets?.length === 1 ? '' : 's'}?`}
        description="This cannot be undone."
        confirmLabel="Delete"
        destructive
        className="studio-layer-confirm"
        onConfirm={confirmDelete}
        onCancel={() => setConfirmTargets(null)}
      />
    </main>
  )
}
