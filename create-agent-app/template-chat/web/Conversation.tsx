import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChatComposer, ChatMessages, InteractionPlanCard, InteractionQuestionCard,
  chatTurnRequestInit, createInteractionAnswerSubmitter, persistedPartToInteraction,
  assistantRowIdForTurn, liveChatMessage, streamChatTurn, useChatInteractions, useChatScroll,
  type ChatUiMessage, type ChatStreamCallbacks, type ComposerFilePart,
} from '@tangle-network/agent-app/web-react'
import { json, post, threadHref, toUiMessage, type Message, type Thread } from './api'
import { useInlineUploads } from './uploads'
import { nextStep } from '../src/journey'
import { ReviewReply } from './ReviewReply'
import task from '../task.json'

function attachmentLabels(message: ChatUiMessage) {
  const names = (message.parts ?? []).filter((part) => part.type === 'file' || part.type === 'image')
    .map((part) => String(part.filename ?? part.name ?? 'Attachment'))
  return names.length ? <p className="mt-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">Attachments: {names.join(', ')}</p> : null
}

export function Conversation({ initialThreadId, onThread, onChanged, canShare }: {
  canShare: boolean | null
  initialThreadId: string | null
  onThread: (id: string) => void
  onChanged: () => Promise<void>
}) {
  const [threadId, setThreadId] = useState(initialThreadId)
  const [messages, setMessages] = useState<ChatUiMessage[]>([])
  const [saved, setSaved] = useState<Message[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [opening, setOpening] = useState(Boolean(initialThreadId))
  const [error, setError] = useState<string | null>(null)
  const [needsReload, setNeedsReload] = useState(false)
  const locked = useRef(Boolean(initialThreadId))
  const lifetime = useRef<AbortController | null>(null)
  const snapshot = useRef(0)
  const productName = useRef(document.title)
  const asks = useChatInteractions({ mode: 'durable' })
  const uploads = useInlineUploads()
  const transcript = useChatScroll()
  const submitAnswer = useMemo(() => createInteractionAnswerSubmitter({
    url: '/api/chat/interactions', body: { threadId },
  }), [threadId])

  async function refresh(id: string, signal: AbortSignal) {
    const sequence = ++snapshot.current
    const data = await json<{ thread: Thread; messages: Message[] }>(
      `/api/threads/${encodeURIComponent(id)}/messages`, { signal },
    )
    if (signal.aborted || sequence !== snapshot.current) return
    const next = data.messages.map(toUiMessage)
    setSaved(data.messages)
    setMessages(next)
    asks.hydrate(next.flatMap((message) => (message.parts ?? []).flatMap((part) => {
      const interaction = persistedPartToInteraction(part)
      return interaction ? [interaction] : []
    })))
    document.title = `${data.thread.title || 'New thread'} · ${productName.current}`
  }

  const replay = (id: string, fromSeq: number, signal: AbortSignal) => {
    signal.throwIfAborted()
    return fetch(`/api/chat/replay/${encodeURIComponent(id)}?fromSeq=${fromSeq}`, { credentials: 'same-origin', signal })
  }
  const interactionCallbacks: ChatStreamCallbacks = {
    onInteraction: asks.upsert,
    onInteractionCancel: asks.applyCancel,
    onErrorEvent: (message) => setError(message),
    onNotice: (notice) => setError(notice.text),
  }

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    const { signal } = controller
    async function open() {
      if (!initialThreadId) return
      try {
        // The saved transcript paints as soon as it lands; the running-turn
        // probe travels alongside it instead of after it, so the editor is
        // usable one round trip sooner on an idle thread.
        const [, { running }] = await Promise.all([
          refresh(initialThreadId, signal),
          json<{ running: string[] }>(
            `/api/chat/running?threadId=${encodeURIComponent(initialThreadId)}`, { signal },
          ),
        ])
        if (running.length) {
          setBusy(true)
          await Promise.all(running.map(id => {
            const rowId = assistantRowIdForTurn(id)
            const live = liveChatMessage(rowId, message => {
              if (signal.aborted) return
              setMessages(rows => rows.some(row => row.id === rowId)
                ? rows.map(row => row.id === rowId ? { ...row, ...message } : row)
                : [...rows, message])
            })
            return streamChatTurn({
              start: () => replay(id, 0, signal),
              resume: (turn, from) => replay(turn, from, signal),
              onResetForResume: live.reset,
              callbacks: { ...interactionCallbacks, ...live.callbacks },
            })
          }))
          await refresh(initialThreadId, signal)
        }
      } catch (cause) {
        if (!signal.aborted) { setError(cause instanceof Error ? cause.message : String(cause)); setNeedsReload(true) }
      } finally {
        if (!signal.aborted) { locked.current = false; setBusy(false); setOpening(false) }
      }
    }
    void open()
    return () => controller.abort()
    // Native links remount the document; this boot runs once for its URL.
  }, [])

  async function send(content: string, parts: ComposerFilePart[]) {
    if (locked.current || needsReload) return { ok: false as const, error: 'Reload the thread before sending again.' }
    if (uploads.files.some((file) => file.status !== 'ready')) {
      return { ok: false as const, error: 'Finish, retry, or remove the uploads before sending.' }
    }
    const signal = lifetime.current!.signal
    locked.current = true; setBusy(true); setError(null)
    const before = messages
    let accepted = false
    let id = threadId
    let requestStarted = false
    let responseReceived = false
    try {
      if (!id) {
        const { thread } = await json<{ thread: Thread }>('/api/threads', { ...post({ firstMessage: content || 'New thread' }), signal })
        id = thread.id
        setThreadId(id); onThread(id)
        history.replaceState(null, '', threadHref(id))
      }
      const liveId = crypto.randomUUID()
      const user: ChatUiMessage = { id: crypto.randomUUID(), role: 'user', content, parts: parts.map((part) => ({ ...part })) }
      const live = liveChatMessage(liveId, message => {
        if (!signal.aborted) setMessages([...before, user, message])
      })
      live.reset()
      await streamChatTurn({
        start: async () => {
          requestStarted = true
          const response = await fetch('/api/chat', {
            ...chatTurnRequestInit({ threadId: id!, content, parts }), credentials: 'same-origin', signal,
          })
          responseReceived = true
          accepted = response.ok
          if (accepted) uploads.clear()
          return response
        },
        resume: (turn, from) => replay(turn, from, signal),
        onResetForResume: live.reset,
        callbacks: { ...interactionCallbacks, ...live.callbacks },
      })
      await refresh(id, signal)
      await onChanged()
      return { ok: true as const }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      if (!signal.aborted) {
        setError(message)
        if (accepted || (requestStarted && !responseReceived)) {
          // An accepted/ambiguous POST must never be retried automatically.
          // The Worker may still be running; reload discovers its replay id.
          setNeedsReload(true)
          setError(`${message}. Reload this thread to check the saved result before sending again.`)
        }
        if (!accepted) setMessages(before)
      }
      // Only a known refusal restores the draft. Ambiguous admission keeps
      // it visible in ChatComposer, but the reload gate prevents a duplicate.
      return accepted ? { ok: true as const } : { ok: false as const, error: message }
    } finally {
      if (!signal.aborted) { locked.current = false; setBusy(false); setOpening(false) }
    }
  }

  const empty = !threadId && messages.length === 0
  const step = nextStep(task, saved, {
    opening, pending: busy, waitingForInput: asks.pending.length > 0, recovery: needsReload,
  })
  return (
    <div data-agent-conversation className="flex h-full min-h-0 flex-col">
      {!empty && <div
        ref={transcript.viewportRef}
        tabIndex={0}
        role="region"
        aria-label="Conversation"
        className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-4"
      >
        <div ref={transcript.contentRef} className="mx-auto w-full max-w-[820px]">
          <>{opening && <p role="status" className="text-sm text-muted-foreground">Loading conversation…</p>}</>
          <ChatMessages messages={messages} loading={busy && asks.pending.length === 0} error={error}
            renderExtras={attachmentLabels} renderUserExtras={attachmentLabels}
            onRetry={() => location.reload()} chrome="quiet"
            renderEmpty={() => busy || opening ? null : <p className="text-muted-foreground">Send a message to continue this thread.</p>} />
          {step.kind === 'review' && canShare !== null && threadId && !draft.trim() && !uploads.files.length && (
            <div className="mx-auto max-w-3xl px-6 py-2">
              <ReviewReply key={step.id} threadId={threadId} reply={step} canShare={canShare} />
            </div>
          )}
          {asks.interactions.map((interaction) => interaction.kind === 'plan'
            ? <InteractionPlanCard key={interaction.id} interaction={interaction} canWrite={!needsReload} submitAnswer={submitAnswer} onResolved={asks.markResolved} />
            : <InteractionQuestionCard key={interaction.id} interaction={interaction} canWrite={!needsReload} submitAnswer={submitAnswer} onResolved={asks.markResolved} />)}
        </div>
      </div>}
      <div className={empty ? 'flex flex-1 flex-col items-center justify-center px-5' : 'shrink-0 px-4 pb-4'}>
        <div className="mx-auto w-full max-w-[820px]">
          {empty && <h1 className="mb-7 text-center text-3xl font-medium tracking-tight">{task.opening}</h1>}
          {empty && error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}
          <ChatComposer value={draft} onValueChange={setDraft} onSendParts={send}
            placeholder="Message the agent…" sendLabel={step.kind === 'compose' ? step.label : 'Send'}
            sendVariant={task.review && empty ? 'pill' : 'icon'} autoFocus={empty}
            disabled={busy || opening || needsReload} canSubmitAttachmentsOnly accept="*/*"
            pendingFiles={uploads.files} onAttach={uploads.add} onRemoveFile={uploads.remove} onRetryFile={uploads.retry}
            onRejectFiles={(rejections) => setError(rejections.map((item) => item.reason).join('; '))} />
        </div>
      </div>
    </div>
  )
}
