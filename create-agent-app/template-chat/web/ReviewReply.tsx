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
  // Snapshot who was displayed, the reviewed version and the author’s edits.
  // A refresh may report a newer decision. It must never retarget an open dialog.
  const [preview, setPreview] = useState<{ audience: Audience | null } | null>(null)
  const open = preview !== null
  const reviewed = preview?.audience?.review
  const recipient = preview?.audience
  const editable = !reviewed || reviewed.status === 'changes_requested'
  const [copy, setCopy] = useState('')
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
      if (!saved?.id || (review && saved.id !== review.id) || saved.copy !== copy || saved.version !== (review?.version ?? 0) + 1)
        return rejectWrite('Couldn’t verify the saved copy. Reload before sending again.')
      return confirmWrite(saved)
    },
    onSucceeded() { setPreview(null); status.retry() },
  })
  const { run, state, reset } = useConfirmedMutation<string, string>({
    concurrency: 'reject',
    async mutate(text, { signal }) {
      if (reviewed) {
        const current = await json<Audience>(endpoint, { signal })
        const value = current.review
        if (!value || value.id !== reviewed.id || value.version !== reviewed.version ||
            value.status !== reviewed.status || value.copy !== reviewed.copy)
          return rejectWrite('This review changed. Reopen the copy to check the latest version.')
        return confirmWrite(text)
      }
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
    onSucceeded(text) { download(text); setPreview(null) },
    errorMessage: () => 'Couldn’t check the saved reply. Check your connection or sign in again.',
  })
  const busy = state.status === 'pending' || share.state.status === 'pending'
  function showCopy() {
    reset()
    share.reset()
    setCopy(last?.copy ?? reply.text)
    setPreview({ audience })
  }
  const tooLong = Boolean(recipient) && editable && copy.length > 16000
  return <>
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {status.status === 'error' && <p role="alert">Couldn’t check the review. <button className="underline" onClick={status.retry}>Retry</button></p>}
      {last && <div role="status" className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words">
        <strong>{last.status === 'ready' ? 'Sent to ' + audience?.recipient.name : last.status === 'approved'
          ? 'Approved by ' + audience?.recipient.name : audience?.recipient.name + ' requested changes'}</strong>
        {last.note && <p>{last.note}</p>}
      </div>}
      {last?.status === 'ready' && <Button type="button" size="sm" variant="ghost" onClick={status.retry}>Check status</Button>}
      {(!canShare || audience) && <Button type="button" size="sm" variant="outline" onClick={showCopy}>
        {last?.status === 'changes_requested' ? 'Revise copy' : last ? 'View copy'
          : audience ? 'Review before sending' : 'Review and download'}
      </Button>}
    </div>
    <Dialog open={open} onOpenChange={next => { if (!next && !busy) setPreview(null) }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{reviewed?.status === 'approved' ? 'Approved copy'
            : reviewed?.status === 'ready' ? 'Sent copy' : reviewed ? 'Revise your copy' : 'Review your copy'}</DialogTitle>
          <DialogDescription>{recipient ? editable
            ? `Only the text below goes to ${recipient.recipient.name}. Your chat and attachments stay private.`
            : `Version ${reviewed?.version} shared with ${recipient.recipient.name}.`
            : 'Edits apply to this download only. Your conversation stays unchanged.'}</DialogDescription>
        </DialogHeader>
        {reviewed?.note && <p className="text-sm whitespace-pre-wrap break-words">{reviewed.note}</p>}
        <Textarea aria-label="Your copy" className="min-h-48" rows={9} value={copy}
          disabled={busy} readOnly={!editable} onChange={event => setCopy(event.target.value)} />
        {tooLong && <p role="alert" className="text-sm">Shorten your copy to 16,000 characters to send it.</p>}
        {state.status === 'failed' && <p className="text-sm text-destructive" role="alert">{state.message}</p>}
        {share.state.status === 'failed' && <p className="text-sm text-destructive" role="alert">{share.state.message}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setPreview(null)}>Back</Button>
          <Button type="button" variant={recipient && editable ? 'outline' : 'default'} disabled={busy || !copy.trim()} onClick={() => void run(copy)}>
            {state.status === 'pending' ? 'Checking…' : 'Download copy'}
          </Button>
          {recipient && editable && <Button type="button" disabled={busy || !copy.trim() || tooLong} onClick={() => void share.run(recipient)}>
            {share.state.status === 'pending' ? 'Sending…' : reviewed ? 'Send revision' : 'Send for review'}
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
