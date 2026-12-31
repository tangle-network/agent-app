import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { Check, CircleAlert } from 'lucide-react'
import { Button, Input, Label, Textarea } from '@tangle-network/ui/primitives'
import type { TaskPageData } from '../tasks/routes'
import type { TaskSummary, WaitingRun } from '../tasks/summary'
import { TaskRequestError, type TaskAction, type TaskClient } from './client'
import { ReadProblem, when } from './task-list'
import { useLiveRead } from './use-live-read'

export interface TaskPageProps {
  client: TaskClient
  taskId: string
  /** The app's own view of what is being approved. It must show everything that will run. Default: every field, in full. */
  renderPayload?(run: WaitingRun, page: TaskPageData): ReactNode
  /** The app's own rows, such as the files and the lines. `refresh` reads the page again after the app's own write. */
  children?(page: TaskPageData, refresh: () => void): ReactNode
}

/** Sends one decision. Resolves to whether it was recorded. */
type Act = (action: TaskAction, done: string) => Promise<boolean>
interface PartProps { decides: boolean; busy: boolean; act: Act }

const pad = 'px-4 py-5 sm:px-5'
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const words = (key: string) => {
  const text = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}
const plain = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value, null, 2)

/** Keeps the buttons of a decision under the thumb while its text scrolls by. */
function DecisionBar({ children }: { children: ReactNode }) {
  return <div className="sticky bottom-0 z-10 flex flex-wrap gap-2 border-t border-border bg-card px-4 py-3 sm:px-5">{children}</div>
}

function Part({ label, title, children, bar }: { label: string; title: string; children?: ReactNode; bar?: ReactNode }) {
  return (
    <section aria-label={label} className="border-t border-border">
      <div className={pad}><h2 className="text-lg font-semibold text-foreground">{title}</h2>{children}</div>
      {bar}
    </section>
  )
}

/** The whole content, exactly. A field this screen does not know is shown as it is, never dropped. */
function ExactPayload({ payload }: { payload: unknown }) {
  if (!isRecord(payload)) return <p className="mt-3 whitespace-pre-wrap [overflow-wrap:anywhere]">{plain(payload)}</p>
  return (
    <dl className="mt-3 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1">
      {Object.entries(payload).map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="text-muted-foreground">{words(key)}</dt>
          <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{plain(value)}</dd>
        </div>
      ))}
    </dl>
  )
}

function Note({ label, value, onChange, busy }: { label: string; value: string; onChange(value: string): void; busy: boolean }) {
  const id = useId()
  return (
    <div className="mt-4 grid max-w-prose gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Textarea id={id} rows={3} value={value} disabled={busy} onChange={(event) => onChange(event.target.value)} />
    </div>
  )
}

function Approval({ run, page, render, decides, busy, act }: PartProps & { run: WaitingRun; page: TaskPageData; render?: TaskPageProps['renderPayload'] }) {
  const id = useId()
  const payload = isRecord(run.payload) ? run.payload : null
  // Only wording is edited here. A figure is changed where it is kept, so the rules run on it again.
  const fields = Object.keys(payload ?? {}).filter((key) => ['to', 'subject', 'text'].includes(key) && typeof payload![key] === 'string')
  const [mode, setMode] = useState<'read' | 'edit' | 'decline'>('read')
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [from, setFrom] = useState(run.payloadHash)
  const [note, setNote] = useState('')
  const moved = mode === 'edit' && from !== run.payloadHash
  const same = fields.every((key) => draft[key] === payload?.[key])

  function edit() {
    setDraft(Object.fromEntries(fields.map((key) => [key, payload![key] as string])))
    setFrom(run.payloadHash)
    setMode('edit')
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (await act({ action: 'revise', runId: run.runId, payload: { ...payload, ...draft }, payloadHash: run.payloadHash }, 'Saved. Read it once more, then approve it.')) setMode('read')
  }

  return (
    <Part label={run.label} title={run.label} bar={decides && (
      <DecisionBar>
        {mode === 'edit' ? <>
          <Button type="submit" form={id} disabled={busy || same}>{busy ? 'Saving…' : 'Save changes'}</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setMode('read')}>Cancel</Button>
        </> : mode === 'decline' ? <>
          <Button type="button" variant="destructive" disabled={busy} onClick={() => void act({ action: 'reject', runId: run.runId, ...(note.trim() ? { note: note.trim() } : {}) }, 'Declined. It did not run.')}>Decline this</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setMode('read')}>Back</Button>
        </> : <>
          <Button type="button" disabled={busy || Boolean(run.blocked)} onClick={() => void act({ action: 'approve', runId: run.runId, payloadHash: run.payloadHash }, 'Approved.')}>{busy ? 'Working…' : 'Approve'}</Button>
          {fields.length > 0 && <Button type="button" variant="outline" disabled={busy} onClick={edit}>Edit</Button>}
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setMode('decline')}>Decline</Button>
        </>}
      </DecisionBar>
    )}>
      {mode === 'edit' ? (
        <form id={id} onSubmit={(event) => void save(event)} className="mt-3 grid max-w-prose gap-4">
          {moved && <p role="alert" className="whitespace-pre-wrap text-sm text-[var(--surface-warning-text)] [overflow-wrap:anywhere]">
            {'Someone else changed this while you were editing. Saving now replaces theirs, which says:\n\n'}{fields.map((key) => payload![key] as string).join('\n\n')}
          </p>}
          {fields.map((key) => (
            <div key={key} className="grid gap-1.5">
              <Label htmlFor={id + key}>{words(key)}</Label>
              {key === 'text'
                ? <Textarea id={id + key} rows={10} required value={draft[key]} disabled={busy} onChange={(event) => setDraft((now) => ({ ...now, [key]: event.target.value }))} />
                : <Input id={id + key} required value={draft[key]} disabled={busy} onChange={(event) => setDraft((now) => ({ ...now, [key]: event.target.value }))} />}
            </div>
          ))}
        </form>
      ) : render?.(run, page) ?? <ExactPayload payload={run.payload} />}
      {run.blocked && <p className="mt-4 max-w-prose font-medium text-[var(--surface-warning-text)]">{run.blocked}</p>}
      {mode === 'decline' && <Note label="What should change? (optional)" value={note} onChange={setNote} busy={busy} />}
    </Part>
  )
}

/** What was promised, and what shows it is done. */
function Checks({ task }: { task: TaskSummary }) {
  const check = task.verdict
  if (!check) return null
  return (
    <>
      <ul className="mt-3 grid max-w-prose gap-3">
        {task.acceptance.map((criterion, index) => {
          const proof = check.evidence.filter((item) => item.criterion === index)
          return (
            <li key={index} className="flex min-w-0 gap-3 [overflow-wrap:anywhere]">
              {proof.length ? <Check aria-hidden className="mt-1 size-4 shrink-0 text-[var(--surface-success-text)]" />
                : <CircleAlert aria-hidden className="mt-1 size-4 shrink-0 text-[var(--surface-warning-text)]" />}
              <span className="min-w-0">
                <span className="block font-medium">{criterion}</span>
                {proof.map((item, order) => <span key={order} className="block text-sm text-muted-foreground">{item.text}</span>)}
                {!proof.length && <span className="block text-sm text-[var(--surface-warning-text)]">Nothing on file shows this yet.</span>}
              </span>
            </li>
          )
        })}
      </ul>
      {check.gaps.length > 0 && <div className="mt-4 max-w-prose">
        <p className="font-medium">Still missing</p>
        <ul className="mt-1 list-disc pl-5 text-sm [overflow-wrap:anywhere]">{check.gaps.map((gap, index) => <li key={index}>{gap}</li>)}</ul>
      </div>}
    </>
  )
}

function SignOff({ task, decides, busy, act }: PartProps & { task: TaskSummary }) {
  const [declining, setDeclining] = useState(false)
  const [note, setNote] = useState('')
  const verdictAt = task.signOff!.at
  return (
    <Part label="Accept the result" title="Is this finished?" bar={decides && (
      <DecisionBar>
        {declining ? <>
          <Button type="button" disabled={busy || !note.trim()} onClick={() => void act({ action: 'sign_off', accept: false, verdictAt, note: note.trim() }, 'Not accepted. The work continues with your note.')}>Keep working on it</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setDeclining(false)}>Back</Button>
        </> : <>
          <Button type="button" disabled={busy || Boolean(task.signOffBlocked)} onClick={() => void act({ action: 'sign_off', accept: true, verdictAt }, 'Accepted. This is finished.')}>{busy ? 'Working…' : 'Accept'}</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setDeclining(true)}>Not yet</Button>
        </>}
      </DecisionBar>
    )}>
      <Checks task={task} />
      {task.signOffBlocked && <p className="mt-4 max-w-prose font-medium text-[var(--surface-warning-text)]">{task.signOffBlocked}</p>}
      {declining && <Note label="What is still wrong?" value={note} onChange={setNote} busy={busy} />}
    </Part>
  )
}

function Stopped({ reason, decides, busy, act }: PartProps & { reason: string }) {
  const [note, setNote] = useState('')
  return (
    <Part label="Stopped" title="This stopped and needs you" bar={decides && (
      <DecisionBar><Button type="button" disabled={busy} onClick={() => void act({ action: 'resume', ...(note.trim() ? { note: note.trim() } : {}) }, 'Running again.')}>{busy ? 'Working…' : 'Continue'}</Button></DecisionBar>
    )}>
      <p className="mt-2 max-w-prose [overflow-wrap:anywhere]">{reason}</p>
      {decides && <Note label="What should happen next? (optional)" value={note} onChange={setNote} busy={busy} />}
    </Part>
  )
}

function Guidance({ decides, busy, act }: PartProps) {
  const [mode, setMode] = useState<'steer' | 'cancel' | null>(null)
  const [note, setNote] = useState('')
  const open = (next: typeof mode) => { setNote(''); setMode(next) }
  if (!mode) return (
    <div className={`flex flex-wrap gap-2 border-t border-border ${pad}`}>
      <Button type="button" variant="outline" disabled={busy} onClick={() => open('steer')}>Add guidance</Button>
      {decides && <Button type="button" variant="ghost" disabled={busy} onClick={() => open('cancel')}>Stop this work</Button>}
    </div>
  )
  const stop = mode === 'cancel'
  return (
    <div className={`border-t border-border ${pad}`}>
      <Note label={stop ? 'Why does it stop?' : 'What should the next step know?'} value={note} onChange={setNote} busy={busy} />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" variant={stop ? 'destructive' : 'outline'} disabled={busy || !note.trim()}
          onClick={() => void act({ action: mode, note: note.trim() }, stop ? 'Stopped.' : 'Added. The next step reads it.').then((done) => { if (done) setMode(null) })}>
          {stop ? 'Stop this work' : 'Add it'}
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => setMode(null)}>Back</Button>
      </div>
    </div>
  )
}

/** One task: what a person must decide first, then the app's own rows, the checked result and what happened. */
export function TaskPage({ client, taskId, renderPayload, children }: TaskPageProps) {
  const { data, error, reload, put } = useLiveRead(taskId, (signal) => client.read(taskId, { signal }), (page) => page.task.working)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null)
  if (!data) return error ? <ReadProblem message={error.message} onRetry={reload} /> : <p role="status" className="px-4 py-3 text-sm text-muted-foreground sm:px-5">Loading…</p>

  const act: Act = async (action, done) => {
    setBusy(true); setNotice(null)
    try {
      const next = await client.act(taskId, action)
      put(next)
      // An approval is recorded first and carried out after. Say what became of it, not only that it was pressed.
      const after = action.action === 'approve' ? next.history.slice(next.history.map((line) => line.type).lastIndexOf('run.approved') + 1) : []
      const failed = after.find((line) => ['run.failed', 'run.retry', 'run.uncertain'].includes(line.type))
      setNotice(failed ? { text: failed.message, failed: true } : { text: done, failed: false })
      return true
    } catch (cause) {
      setNotice({ text: cause instanceof TaskRequestError ? cause.message : 'This did not go through. Check before you try again.', failed: true })
      reload()
      return false
    } finally { setBusy(false) }
  }
  const { task, role, history } = data
  const part = { decides: role === 'decide', busy, act }
  // These have their own buttons below, and only someone who can approve has them. Any other need is said to everyone.
  const decision = Boolean(task.waiting.length || task.uncertain.length || task.signOff || task.attention)
  return (
    <article data-task={task.id} data-state={task.state} className="min-w-0">
      <header className={pad}>
        <h1 className="text-xl font-semibold text-foreground [overflow-wrap:anywhere]">{task.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{task.working ? 'Working on it' : task.stateLabel} · {when(task.updatedAt)}</p>
        {task.ask && !(decision && part.decides) && <p className="mt-2 font-medium">{decision ? `Someone who can approve has to act: ${task.ask}` : task.ask}</p>}
        <p role="status" aria-live="polite" className={notice ? `mt-3 text-sm font-medium ${notice.failed ? 'text-[var(--surface-danger-text)]' : 'text-[var(--surface-success-text)]'}` : 'sr-only'}>{notice?.text}</p>
        {error && <p role="alert" className="mt-2 text-sm text-[var(--surface-danger-text)]">{error.message} This is the last copy.</p>}
      </header>
      {task.attention && <Stopped key={task.attention.at} reason={task.attention.reason} {...part} />}
      {task.waiting.map((run) => <Approval key={run.runId} run={run} page={data} render={renderPayload} {...part} />)}
      {task.uncertain.map((run) => (
        <Part key={run.runId} label={`Confirm: ${run.label}`} title="Did this happen?" bar={part.decides && (
          <DecisionBar>
            <Button type="button" variant="outline" disabled={busy} onClick={() => void act({ action: 'resolve', runId: run.runId, attemptId: run.attemptId, happened: true }, 'Recorded as done.')}>Yes, it did</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => void act({ action: 'resolve', runId: run.runId, attemptId: run.attemptId, happened: false }, 'Recorded as not done.')}>No, it didn’t</Button>
          </DecisionBar>
        )}>
          <p className="mt-2">{run.label}</p>
          <p className="mt-1 max-w-prose text-sm text-muted-foreground">No receipt came back. It will not be tried again until someone checks.</p>
        </Part>
      ))}
      {!task.attention && task.stopped.map((run) => (
        <Part key={run.runId} label={run.label} title={run.external ? 'This was not sent' : 'This step was refused'}>
          <p className="mt-2 max-w-prose [overflow-wrap:anywhere]">{run.reason}</p>
          <p className="mt-1 text-sm text-muted-foreground">{run.label}. {run.retryAt === null ? 'It will not try again on its own.' : `Trying again ${when(run.retryAt)}.`}</p>
        </Part>
      ))}
      {task.signOff && <SignOff key={task.signOff.at} task={task} {...part} />}
      {children?.(data, reload)}
      {!task.signOff && task.verdict && <Part label="What was checked" title="What was checked"><Checks task={task} /></Part>}
      {task.open && role !== 'view' && <Guidance {...part} />}
      <details className="border-t border-border">
        <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-medium sm:px-5">What happened</summary>
        <ol className="grid gap-2 px-4 pb-5 text-sm sm:px-5">
          {history.map((line) => (
            <li key={`${line.revision}.${line.index}`} className="[overflow-wrap:anywhere]">
              <time dateTime={new Date(line.at).toISOString()} className="text-muted-foreground">{when(line.at)}</time> {line.message}
            </li>
          ))}
        </ol>
      </details>
    </article>
  )
}
