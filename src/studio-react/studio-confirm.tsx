import type { JSX } from 'react'
import { ConfirmDialog } from '../web-react/confirm-dialog'

export interface StudioConfirmDialogProps {
  open: boolean
  count: number
  onConfirm: () => void
  onCancel: () => void
}

/**
 * Studio's "Delete N items?" confirmation: the shared `ConfirmDialog` (Brand's
 * alert dialog) on Studio's confirm layer, above the media viewer. It draws
 * nothing of its own; the export stays so 4.x callers keep working.
 */
export function StudioConfirmDialog({ open, count, onConfirm, onCancel }: StudioConfirmDialogProps): JSX.Element {
  return (
    <ConfirmDialog
      open={open}
      title={`Delete ${count} item${count === 1 ? '' : 's'}?`}
      description="This cannot be undone."
      confirmLabel="Delete"
      destructive
      className="studio-layer-confirm"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  )
}
