import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import { Button, Input } from '@tangle-network/ui/primitives'
import { ConfirmDialog, ConfirmProvider, useConfirm } from '../../web-react/confirm-dialog'

function KeyboardConfirmation({ create = false }: { create?: boolean }) {
  const [open, setOpen] = useState(false)
  const [path, setPath] = useState('')
  const [outcome, setOutcome] = useState('No action selected')
  return (
    <div className="p-6">
      <Button type="button" onClick={() => { setOpen(true); setOutcome('No action selected') }}>
        {create ? 'Create file' : 'Discard draft'}
      </Button>
      <p role="status" className="mt-3 text-sm">{outcome}</p>
      <ConfirmDialog
        open={open}
        title={create ? 'Create file' : 'Discard unsaved changes?'}
        description={create ? 'Enter a file path, then choose Create or Cancel.' : 'Discard the current draft or keep editing.'}
        confirmLabel={create ? 'Create' : 'Discard changes'}
        destructive={!create}
        confirmDisabled={create && !path.trim()}
        onConfirm={() => {
          setOutcome(create ? 'Create selected: ' + path : 'Discard selected')
          setOpen(false)
        }}
        onCancel={() => { setOutcome('Cancel selected'); setOpen(false) }}
      >
        {create && (
          <div className="space-y-2">
            <Input
              aria-label="New file path"
              value={path}
              onChange={(event) => setPath(event.target.value)}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => { setPath('notes.md'); setOutcome('Template selected') }}
            >
              Use template
            </Button>
          </div>
        )}
      </ConfirmDialog>
    </div>
  )
}

function AskAndWait() {
  const confirm = useConfirm()
  const [answer, setAnswer] = useState('Not asked')
  return (
    <div className="p-6">
      <Button type="button" onClick={async () => setAnswer(await confirm({
        title: 'Revoke key "Nightly build"?',
        description: 'This cannot be undone. All child keys will also be revoked.',
        confirmLabel: 'Revoke',
        destructive: true,
      }) ? 'Revoked' : 'Kept')}>Revoke</Button>
      <p role="status" className="mt-3 text-sm">{answer}</p>
    </div>
  )
}

const meta: Meta<typeof KeyboardConfirmation> = {
  title: 'Vault/Keyboard confirmation',
  component: KeyboardConfirmation,
  parameters: {
    docs: {
      description: {
        component: 'Keyboard interaction states only. These stories report the selected action and do not write files.',
      },
    },
  },
}
export default meta

export const DiscardDraft: StoryObj<typeof KeyboardConfirmation> = {}
export const CreateFile: StoryObj<typeof KeyboardConfirmation> = {
  args: { create: true },
}
export const Awaited: StoryObj<typeof KeyboardConfirmation> = {
  render: () => <ConfirmProvider><AskAndWait /></ConfirmProvider>,
}
