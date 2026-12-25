/** Controlled file-creation confirmation; mutation and dismissal stay with the pane. */
import { Input } from '@tangle-network/ui/primitives'
import { ConfirmDialog } from '../web-react/confirm-dialog'
import type { VaultOperationFailure } from './contracts'

interface VaultCreateDialogProps {
  open: boolean
  path: string
  label: string
  folder: string | null
  busy: boolean
  error: VaultOperationFailure | null
  onPathChange: (path: string) => void
  onConfirm: () => void
  onCancel: () => void
}

export function VaultCreateDialog({ open: createOpen, path: newPath, label, folder: activeFolder, busy: creating, error: createError, onPathChange, onConfirm, onCancel }: VaultCreateDialogProps) {
  const createFileName = newPath.trim().split('/').pop()?.trim() ?? ''
  return (
    <ConfirmDialog
      open={createOpen}
      title="Create file"
      description={activeFolder ? `Add a new document to ${activeFolder}.` : `Add a new document to ${label}.`}
      confirmLabel={creating ? 'Creating…' : 'Create'}
      // A prefilled folder is a path with no file name yet, so emptiness is
      // not the test — `folder/` would otherwise be sent to the port as a
      // file to create.
      confirmDisabled={creating || !createFileName}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <div className="space-y-2">
        <Input
          value={newPath}
          onChange={(e) => onPathChange(e.target.value)}
          placeholder="e.g. playbooks/new-strategy.md"
          aria-label="New file path"
          aria-invalid={createError ? true : undefined}
        />
        {createError && <p role="alert" className="text-sm text-[var(--surface-danger-text)]">{createError.message}</p>}
      </div>
    </ConfirmDialog>
  )
}
