import { useEffect, useState } from 'react'
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Textarea } from '@tangle-network/ui/primitives'
import { confirmWrite, rejectWrite, useAsyncResource, useConfirmedMutation } from '@tangle-network/agent-app/web-react/async'
import { canExport } from '../src/journey'
import task from '../task.json'
import { json, post, type Message } from './api'
import type { CopyReceipt as Receipt } from './CopyReviewQueue'

function download(text: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
  link.download = 'Reviewed reply.txt'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

interface Audience { recipient: { name: string; key: string }; review: Receipt | null }

export function ReviewReply({ threadId, reply, canShare }: {
  threadId: string; reply: { id: string; text: string }; canShare: boolean
}) {
  const endpoint = '/api/reviews/thread/' + encodeURIComponent(threadId)
  const status = useAsyncResource<Audience>({
    enabled: canShare, deps: [endpoint, reply.id],
    load: ({ signal }) => json<Audience>(endpoint, { signal }),
  })
  const audience = status.status === 'ready' ? status.value : null
  const last = audience?.review
  const ready = audience && (!last || last.status === 'changes_requested')
  const [open, setOpen] = useState(false)
  const [copy, setCopy] = useState(reply.text)
  useEffect(() => {
    if (!canShare || open) return
    window.addEventListener('focus', status.retry)
    return () => window.removeEventListener('focus', status.retry)
  }, [canShare, open, status.retry])
  const share = useConfirmedMutation<Audience, Receipt>({
    concurrency: 'reject',
    async mutate({ recipient, review }, { signal }) {
      const saved = await json<Receipt>(endpoint, { signal, ...post({
        id: reply.id, text: reply.text, copy, version: review?.version ?? 0, recipient: recipient.key,
      }) })
      if (!saved?.id || saved.copy !== copy || saved.version !== (review?.version ?? 0) + 1)
        return rejectWrite('Couldn’t verify the saved copy. Reload before sending again.')
      return confirmWrite(saved)
    },
    onSucceeded() { setOpen(false); status.retry() },
  })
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
  const busy = state.status === 'pending' || share.state.status === 'pending'
  return <>
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {status.status === 'error' && <p role="alert">Couldn’t check the review. <button className="underline" onClick={status.retry}>Retry</button></p>}
      {last && <div role="status" className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words">
        <strong>{last.status === 'ready' ? 'Sent to ' + audience?.recipient.name : last.status === 'approved'
          ? 'Approved by ' + audience?.recipient.name : audience?.recipient.name + ' requested changes'}</strong>
        {last.note && <p>{last.note}</p>}
      </div>}
      {last?.status === 'ready' && <Button type="button" size="sm" variant="ghost" onClick={status.retry}>Check status</Button>}
      <Button type="button" size="sm" variant="outline" onClick={() => { reset(); share.reset(); setOpen(true) }}>
        {ready ? 'Review before sending' : 'Review and download'}
      </Button>
    </div>
    <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next) }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Review your copy</DialogTitle>
          <DialogDescription>{ready ? `Only the text below goes to ${audience.recipient.name}. Your chat and attachments stay private.` : 'Edits apply to this download only. Your conversation stays unchanged.'}</DialogDescription>
        </DialogHeader>
        <Textarea aria-label="Your copy" className="min-h-48" rows={9} value={copy}
          disabled={busy} onChange={event => setCopy(event.target.value)} />
        {state.status === 'failed' && <p className="text-sm text-destructive" role="alert">{state.message}</p>}
        {share.state.status === 'failed' && <p className="text-sm text-destructive" role="alert">{share.state.message}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>Back</Button>
          <Button type="button" variant={ready ? 'outline' : 'default'} disabled={busy || !copy.trim()} onClick={() => void run(copy)}>
            {state.status === 'pending' ? 'Checking…' : 'Download copy'}
          </Button>
          {ready && <Button type="button" disabled={busy || !copy.trim()} onClick={() => void share.run(audience)}>
            {share.state.status === 'pending' ? 'Sending…' : last ? 'Send revision' : 'Send for review'}
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
