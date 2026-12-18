import { useState } from 'react'
import { Button, Textarea } from '@tangle-network/ui/primitives'
import { confirmWrite, rejectWrite, useAsyncResource, useConfirmedMutation } from '@tangle-network/agent-app/web-react/async'
import { json, post } from './api'

// The scored ReviewInbox collects training feedback. A submitted copy needs
// only a work-product verdict, with an author-visible note for any revision.
export interface CopyReceipt {
  id: string; version: number; at: number; copy: string; note?: string
  status: 'ready' | 'approved' | 'changes_requested'
}

function Review({ item, settled }: { item: CopyReceipt; settled: (message: string) => void }) {
  const [note, setNote] = useState('')
  const action = useConfirmedMutation<'approve' | 'request_changes', CopyReceipt>({
    concurrency: 'reject',
    async mutate(verdict, { signal }) {
      await json<CopyReceipt>('/api/reviews', { signal, ...post({
        id: item.id, version: item.version, verdict, note: note.trim() || undefined,
      }) })
      const saved = await json<CopyReceipt>(`/api/reviews/${encodeURIComponent(item.id)}/versions/${item.version}`, { signal })
      if (saved.id !== item.id || saved.version !== item.version || saved.copy !== item.copy ||
          saved.status !== (verdict === 'approve' ? 'approved' : 'changes_requested'))
        return rejectWrite('Couldn’t confirm this decision. Reload the inbox.')
      return confirmWrite(saved)
    },
    onSucceeded(saved) {
      settled(saved.status === 'approved' ? 'Approved. The author can see your decision.' : 'Changes requested. The author can see your note.')
    },
  })
  const busy = action.state.status === 'pending'
  return <article className="flex flex-col gap-4 border-b py-6">
    <header className="text-sm text-muted-foreground">Version {item.version} · {new Date(item.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</header>
    <p className="whitespace-pre-wrap break-words leading-relaxed">{item.copy}</p>
    <Textarea aria-label="Note for the author" value={note} onChange={e => setNote(e.target.value)}
      disabled={busy} placeholder="Add a note for the author" maxLength={2000} />
    {action.state.status === 'failed' && <p role="alert" className="text-sm text-destructive">{action.state.message}</p>}
    <footer className="flex flex-wrap gap-2">
      <Button type="button" disabled={busy} onClick={() => void action.run('approve')}>Approve</Button>
      <Button type="button" variant="outline" disabled={busy || !note.trim()} onClick={() => void action.run('request_changes')}>Request changes</Button>
    </footer>
  </article>
}

export function CopyReviewQueue() {
  const [message, setMessage] = useState('')
  const queue = useAsyncResource({
    load: ({ signal }) => json<{ items: CopyReceipt[] }>('/api/reviews', { signal }),
  })
  return <main className="h-full overflow-y-auto">
    <div className="mx-auto max-w-3xl px-6 py-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-medium">Review inbox</h1>
        <Button variant="ghost" type="button" size="sm" onClick={queue.retry}>Refresh</Button>
      </header>
      {message && <p role="status" className="mt-4 text-sm">{message}</p>}
      {queue.status === 'loading' && <p role="status">Loading…</p>}
      {queue.status === 'error' && <p role="alert">{queue.message}</p>}
      {queue.status === 'ready' && (queue.value.items.length
        ? queue.value.items.map(item => <Review key={item.id + '-' + item.version} item={item}
          settled={note => { setMessage(note); queue.retry() }} />)
        : <p className="mt-6 text-muted-foreground">No copies awaiting review.</p>)}
    </div>
  </main>
}
