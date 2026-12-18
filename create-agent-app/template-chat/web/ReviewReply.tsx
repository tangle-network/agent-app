import { useState } from 'react'
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Textarea } from '@tangle-network/ui/primitives'
import { confirmWrite, rejectWrite, useConfirmedMutation } from '@tangle-network/agent-app/web-react/async'
import { canExport } from '../src/journey'
import task from '../task.json'
import { json, type Message } from './api'

function download(text: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
  link.download = 'Reviewed reply.txt'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

export function ReviewReply({ threadId, reply }: { threadId: string; reply: { id: string; text: string } }) {
  const [open, setOpen] = useState(false)
  const [copy, setCopy] = useState(reply.text)
  const { run, state, reset } = useConfirmedMutation<string, string>({
    concurrency: 'reject',
    async mutate(text, { signal }) {
      // Re-read through the same authenticated route as History. A different
      // subject, a new turn or an edited answer needs a fresh review.
      const id = encodeURIComponent(threadId)
      const [{ messages }, { running }] = await Promise.all([
        json<{ messages: Message[] }>(`/api/threads/${id}/messages`, { signal }),
        json<{ running: string[] }>(`/api/chat/running?threadId=${id}`, { signal }),
      ])
      if (!canExport(task, reply, messages, running.length > 0)) return rejectWrite('This conversation changed. Reload it and review the latest reply.')
      return confirmWrite(text)
    },
    onSucceeded(text) { download(text); setOpen(false) },
    errorMessage: () => 'Couldn’t check the saved reply. Check your connection or sign in again.',
  })
  const busy = state.status === 'pending'
  return <>
    <Button type="button" size="sm" variant="outline" onClick={() => { reset(); setOpen(true) }}>Review and download</Button>
    <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next) }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Review your copy</DialogTitle>
          <DialogDescription>Edits apply to this download only. Your conversation stays unchanged.</DialogDescription>
        </DialogHeader>
        <Textarea aria-label="Your copy" className="min-h-48" rows={9} value={copy}
          disabled={busy} onChange={event => setCopy(event.target.value)} />
        {state.status === 'failed' && <p className="text-sm text-destructive" role="alert">{state.message}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>Back</Button>
          <Button type="button" disabled={busy || !copy.trim()} onClick={() => void run(copy)}>
            {busy ? 'Checking…' : 'Download copy'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
