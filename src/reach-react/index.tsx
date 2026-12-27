/**
 * `./reach-react`: the card for the member who asks. It shows the exact words, who
 * gets them, where, how and when it reminds, and what approving means. Then it shows
 * where the request stands, what came back and what waits for a person. The list is
 * everything that waits, from any request, an ended one too, or none.
 *
 * They never fetch. Give the card what `reach.current()` returned and the list what
 * `reach.held()` returned, and send each {@link ReachAction} to a route that calls `reach.act()`. The server part of
 * reach stays free of React.
 */
import { useId, useState, type ReactElement, type ReactNode } from 'react'
import { CornerDownRight, FileText, Link2 } from 'lucide-react'
import { Button, CopyButton, Input, Label, NeedsYou, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, StatusPill, Textarea } from '@tangle-network/ui/primitives'
import { cn } from '@tangle-network/ui/utils'

import { hasEnded, isWords } from '../reach/rules'
import type { ReachCurrent, ReachHeld } from '../reach/service'
import type { ReachAction, ReachChannel, ReachReceived, ReachRequest, ReachVersion } from '../reach/types'
import { ConfirmDialog } from '../web-react/confirm-dialog'
import { answersFor, asButtons, isOpen, reachStatus } from './status'

export { reachStatus } from './status'

/** What `reach.act()` returns, as JSON. */
export type ReachActed = { succeeded: true; value: { url?: string } } | { succeeded: false; error: string }

export interface ReachCardProps {
  current: ReachCurrent
  /** Post it to your route and load `current` again. Return what `reach.act()` returned. */
  onAction(action: ReachAction): Promise<ReachActed>
  /** Where a file that came back opens: a route of yours that checks the member and calls `reach.read()`. Without it only the name shows. */
  fileHref?(item: ReachReceived): string | undefined
  /** False shows everything and offers nothing. Defaults to true. */
  canWrite?: boolean
  className?: string
}

const BY: Record<ReachChannel, string> = { link: 'a link you send yourself', email: 'email', sms: 'text message', whatsapp: 'WhatsApp', imessage: 'iMessage', call: 'phone call' }
const WRAP = '[overflow-wrap:anywhere]'
const NOTE = 'rounded-lg border border-[var(--surface-warning-border)] bg-[var(--surface-warning-bg)] px-3 py-2 text-sm text-[var(--surface-warning-text)]'
const listed = new Intl.ListFormat('en'), either = new Intl.ListFormat('en', { type: 'disjunction' })

/** Nothing for a time that is none, so one odd row never takes the rest down. */
const Day = ({ at }: { at: number }) => Number.isNaN(new Date(at).getTime()) ? null : <time dateTime={new Date(at).toISOString()} suppressHydrationWarning>{new Date(at).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</time>
const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="grid gap-0.5 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-3">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className={`min-w-0 text-foreground ${WRAP}`}>{children}</dd>
  </div>
)

/** The words as they go out, with the place of the private link marked. */
function Words({ children }: { children: string }) {
  const parts = children.split('{link}')
  return (
    <p className={`whitespace-pre-wrap rounded-lg border border-border bg-background px-3 py-2.5 text-base leading-6 text-foreground ${WRAP}`}>
      {parts.map((part, index) => (
        <span key={index}>
          {index > 0 && <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 text-sm text-muted-foreground"><Link2 aria-hidden className="size-3.5" />their private link</span>}
          {part}
        </span>
      ))}
    </p>
  )
}

/** Everything an approval covers. */
function Covers({ request }: { request: ReachVersion }) {
  const { person, channel, remind } = request, address = channel === 'link' ? undefined : person.addresses[channel]
  return (
    <div className="grid gap-3">
      <Words>{request.words}</Words>
      <dl className="grid gap-2 text-sm">
        <Fact label="To">{person.name}</Fact>
        <Fact label="By">{BY[channel]}{address && <>, {address}</>}</Fact>
        <Fact label="Asks for">{listed.format(request.asks.map((ask) => ask.required === false ? `${ask.label} (optional)` : ask.label))}</Fact>
        <Fact label="Reminders">
          {remind ? `${channel === 'link' ? 'You are told to send it again' : 'If there is no answer'} after ${listed.format(remind.days.map(String))} ${remind.days.at(-1) === 1 ? 'day' : 'days'}` : 'None'}
        </Fact>
        <Fact label="Ends"><Day at={request.expiresAt} /></Fact>
      </dl>
      {remind && channel !== 'link' && (
        <div className="grid gap-1.5">
          <p className="text-sm text-muted-foreground">The reminder says</p>
          <Words>{remind.words}</Words>
        </div>
      )}
    </div>
  )
}

/** One press at a time, and what went wrong with the last. */
function useActions(onAction: ReachCardProps['onAction'], onUrl?: (url: string) => void) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** `name` marks the button that is working. True when it was done. */
  async function act(name: string, action: ReachAction): Promise<boolean> {
    if (busy) return false
    setBusy(name)
    setError(null)
    try {
      const done = await onAction(action)
      if (!done.succeeded) setError(done.error)
      else if (done.value.url) onUrl?.(done.value.url)
      return done.succeeded
    } catch {
      setError('That did not go through. Check your connection and try again.')
      return false
    } finally {
      setBusy(null)
    }
  }
  const button = (name: string, label: string, action: ReachAction, variant: 'default' | 'outline' = 'outline') => (
    <Button type="button" variant={variant} className="h-auto min-h-9 whitespace-normal" loading={busy === name} disabled={busy !== null} onClick={() => void act(name, action)}>{label}</Button>
  )
  return { busy, error, act, button }
}
const Problem = ({ children }: { children: string | null }) => children && <p role="alert" className={`text-sm text-[var(--surface-danger-text)] ${WRAP}`}>{children}</p>

/** One thing that waits, or was settled as read, with what filing it can mean. `here` when the request it belongs to is around it. */
function Row({ item, requests, here = false, actions: { button }, href, canWrite }: ReachHeld & { here?: boolean; actions: ReturnType<typeof useActions>; href?: string; canWrite: boolean }) {
  const id = useId(), [picked, setPicked] = useState('0'), several = requests.length > 1
  const targets = item.file?.scan === 'blocked' ? [] : requests.flatMap((request) => answersFor(request, item).map((target) => ({ ...target, of: request.id, label: several ? `${request.title}: ${target.label}` : target.label })))
  // Words can fit nothing that was asked. Then they are only read.
  const apart = !targets.length || !several && asButtons(targets), waits = item.state === 'held'
  return (
    <div className="grid gap-3 rounded-lg border border-border p-3">
      {!here && <p className={`text-sm font-medium text-foreground ${WRAP}`}>{requests.length ? `${requests[0]!.person.name} · ${several ? 'could be about ' : ''}${either.format(requests.map((request) => request.title))}` : `From ${item.from}`}</p>}
      <Answer item={item} request={several ? undefined : requests[0]} href={href} />
      {item.reason && <p className={`text-sm text-muted-foreground ${WRAP}`}>{item.reason}</p>}
      {here && !requests.length && <p className="text-sm text-muted-foreground">It is about something else you asked. It can be filed there.</p>}
      {canWrite && (
        <div className="grid gap-2 sm:flex sm:flex-wrap sm:items-end">
          {!apart && (
            <div className="grid min-w-0 gap-1.5 sm:flex-1">
              <Label htmlFor={id}>What it answers</Label>
              <Select value={picked} onValueChange={setPicked}>
                <SelectTrigger id={id} className="w-full min-w-0"><SelectValue /></SelectTrigger>
                <SelectContent>{targets.map((target, index) => <SelectItem key={index} value={String(index)}>{target.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {(apart ? targets : [targets[Number(picked)] ?? targets[0]!]).map((target, _, all) => (
            <span key={target.text ?? ''} className="grid">
              {button(`file:${item.id}:${target.text ?? ''}`, apart && target.text !== undefined ? `File “${target.text}”` : 'File it', { do: 'file', id: target.of, item: item.id, askId: target.askId, ...target.text !== undefined && { text: target.text } }, all.length === 1 ? 'default' : 'outline')}
            </span>
          ))}
          {waits && button(`dismiss:${item.id}`, requests.length || here ? 'Not an answer' : 'I have read it', { do: 'dismiss', item: item.id })}
          {waits && isWords(item) && button(`stop:${item.id}`, 'They want no more messages', { do: 'dismiss', item: item.id, stop: true })}
        </div>
      )}
    </div>
  )
}

export interface ReachHeldListProps extends Pick<ReachCardProps, 'onAction' | 'fileHref' | 'canWrite' | 'className'> {
  /** What `reach.held()` returned. */
  held: ReachHeld[]
}
/** Everything that waits for this member, wherever it belongs. Show it where they start their day: a reply after the end, or to an older request, is on no card. */
export function ReachHeldList({ held, onAction, fileHref, canWrite = true, className }: ReachHeldListProps): ReactElement {
  const actions = useActions(onAction)
  return (
    <section aria-label="What waits for you" className={cn('grid min-w-0 gap-3', className)}>
      {held.map(({ item, requests }) => <Row key={item.id} item={item} requests={requests} actions={actions} href={fileHref?.(item)} canWrite={canWrite} />)}
      {!held.length && <p className="text-sm text-muted-foreground">Nothing waits for you.</p>}
      <Problem>{actions.error}</Problem>
    </section>
  )
}

export function ReachCard({ current, onAction, fileHref, canWrite = true, className }: ReachCardProps): ReactElement {
  const { request, received, blocked } = current, { change } = request, status = reachStatus(current), draft: ReachVersion | null = change ?? (request.state === 'draft' ? request : null)
  const id = useId()
  const [url, setUrl] = useState<{ of: string; url: string } | null>(null)
  const [edit, setEdit] = useState<{ of: string; words: string; remind: string } | null>(null)
  const [stopping, setStopping] = useState(false)
  const actions = useActions(onAction, (made) => setUrl({ of: request.id, url: made })), { busy, error, act, button } = actions

  // What holds up the next message comes with it, also when it is about another request.
  const unread = current.unread ?? [], open = isOpen(current), held = [...new Map([...received.filter((item) => item.state === 'held'), ...unread].map((item) => [item.id, item])).values()], came = received.filter((item) => item.state === 'filed'), settled = received.filter((item) => item.state === 'dismissed')
  const mustSay = unread.some((item) => item.mayStop), approving = draft?.state === 'draft' && !blocked && !mustSay
  const stuck = request.state === 'answered' && request.retryAt === null, unsure = request.messages.filter((message) => message.state === 'uncertain')
  // Someone can be asked again after the end, for whatever is still missing.
  const about = draft ?? request, again = !draft && (request.state === 'expired' || request.state === 'cancelled' || request.state === 'done' && !request.complete)
  // Words approved by the phone company belong to its template, so they cannot be typed over.
  const canChange = canWrite && !about.template && !about.remind?.template && about.channel !== 'call'
  const editing = edit?.of === request.id ? edit : null
  const link = url?.of === request.id ? url.url : null

  /** Another request's words are read here and filed there. */
  const look = (item: ReachReceived) => <Row key={item.id} item={item} requests={item.requestId && item.requestId !== request.id ? [] : [request]} here actions={actions} href={fileHref?.(item)} canWrite={canWrite} />

  return (
    <section aria-label={`Request to ${request.person.name}`} className={cn('grid min-w-0 gap-4 rounded-xl border border-border bg-card p-4 shadow-sm sm:p-5', className)}>
      <header className="flex flex-col items-start gap-2 sm:flex-row sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <h3 className={`text-base font-semibold leading-6 text-foreground ${WRAP}`}>{request.title}</h3>
          <p className={`text-sm text-muted-foreground ${WRAP}`}>{request.person.name}</p>
        </div>
        {status.waits
          ? <span className="inline-flex shrink-0 items-center gap-1.5 text-sm font-medium text-foreground"><NeedsYou size={18} />{status.label}</span>
          : <StatusPill tone={status.tone} size="md" className="shrink-0 whitespace-nowrap">{status.label}</StatusPill>}
      </header>

      {request.state !== 'draft' && (
        <dl className="grid gap-2 text-sm">
          <Fact label="Asked">{request.sentAt === null ? 'Not sent yet' : <><Day at={request.sentAt} />, by {BY[request.channel]}</>}</Fact>
          {request.openedAt !== null && <Fact label="Opened"><Day at={request.openedAt} /></Fact>}
          {open && request.remindAt !== null && <Fact label="Next reminder">{held.length ? 'Waits until you have looked at what came back' : <Day at={request.remindAt} />}</Fact>}
          {request.state === 'approved' && request.retryAt !== null && <Fact label="Goes on"><Day at={request.retryAt} /></Fact>}
          {open && <Fact label="Ends"><Day at={request.expiresAt} /></Fact>}
        </dl>
      )}
      {request.reason && request.state !== 'draft' && <p className={`${status.waits ? NOTE : 'text-sm text-muted-foreground'} ${WRAP}`}>{request.reason}</p>}

      {came.length > 0 && (
        <div className="grid gap-2">
          <h4 className="text-sm font-medium text-muted-foreground">What came back</h4>
          <ul className="grid gap-3">
            {came.map((item) => <li key={item.id}><Answer item={item} request={request} href={fileHref?.(item)} /></li>)}
          </ul>
        </div>
      )}

      {canWrite && unsure.map((message) => (
        <div key={message.key} className="grid gap-2 sm:flex sm:flex-wrap sm:items-center">
          <p className="text-sm text-foreground sm:mr-auto">Did the {message.reminder ? 'reminder' : 'message'} of <Day at={message.at} /> arrive?</p>
          {button(`yes:${message.key}`, 'It arrived', { do: 'settle', id: request.id, key: message.key, arrived: true })}
          {button(`no:${message.key}`, 'It did not', { do: 'settle', id: request.id, key: message.key, arrived: false })}
        </div>
      ))}

      {held.length > 0 && (
        <div className="grid gap-3">
          <h4 className="text-sm font-medium text-muted-foreground">{unread.length ? 'They wrote this since' : 'Waits for you'}</h4>
          {held.map(look)}
          {canWrite && unread.length > 0 && <p className="text-sm text-muted-foreground">{mustSay ? 'Nothing goes to them until you have said whether they want no more messages.' : draft?.state === 'draft' ? 'If this answers a question, file it first. Approving the message below settles the rest, but for what is about something else you asked.' : 'The approved message goes once this is settled.'}</p>}
        </div>
      )}

      {draft && !editing && (
        <div className="grid gap-3">
          {change && <h4 className="text-sm font-medium text-muted-foreground">{change.state === 'approved' ? 'The approved change, which has not gone yet' : 'The change. Until it goes, everything stays as it is'}</h4>}
          {change?.reason && <p className={`${change.state === 'failed' ? NOTE : 'text-sm text-muted-foreground'} ${WRAP}`}>{change.reason}</p>}
          <Covers request={draft} />
          {blocked && (
            <div className={`${NOTE} grid gap-2`}>
              <p className={WRAP}>{blocked.reason}</p>
              {canWrite && <div className="flex flex-wrap gap-2">{blocked.instead.map((channel) => <span key={channel}>{button(`by:${channel}`, `Use ${BY[channel]} instead`, { do: 'change', id: request.id, channel })}</span>)}</div>}
            </div>
          )}
        </div>
      )}
      {settled.length > 0 && (
        <details>
          <summary className="min-h-8 cursor-pointer text-sm font-medium text-muted-foreground hover:text-foreground">Already read ({settled.length})</summary>
          <div className="mt-2 grid gap-3">{settled.map(look)}</div>
        </details>
      )}

      {!draft && !editing && (
        <details className="group">
          <summary className="min-h-8 cursor-pointer text-sm font-medium text-muted-foreground hover:text-foreground">What was asked</summary>
          <div className="mt-2"><Covers request={request} /></div>
        </details>
      )}

      {editing && (
        <form className="grid gap-3" onSubmit={(event) => {
          event.preventDefault()
          void act('save', { do: 'change', id: request.id, words: editing.words, ...about.remind && about.channel !== 'link' && { remind: editing.remind } }).then((done) => { if (done) setEdit(null) })
        }}>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-words`}>The message</Label>
            <Textarea id={`${id}-words`} value={editing.words} rows={6} maxLength={4000} required disabled={busy !== null} onChange={(event) => setEdit({ ...editing, words: event.target.value })} />
            <p className="text-sm text-muted-foreground">{'{link}'} is where their private link goes.</p>
          </div>
          {about.remind && about.channel !== 'link' && (
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-remind`}>The reminder</Label>
              <Textarea id={`${id}-remind`} value={editing.remind} rows={4} maxLength={4000} required disabled={busy !== null} onChange={(event) => setEdit({ ...editing, remind: event.target.value })} />
            </div>
          )}
          <div className="grid gap-2 sm:flex">
            <Button type="submit" loading={busy === 'save'} disabled={busy !== null}>Save the draft</Button>
            <Button type="button" variant="outline" disabled={busy !== null} onClick={() => setEdit(null)}>Cancel</Button>
          </div>
        </form>
      )}

      {link && (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-link`}>The private link for {request.person.name}</Label>
          <div className="flex min-w-0 gap-2">
            <Input id={`${id}-link`} readOnly value={link} className="min-w-0 flex-1" onFocus={(event) => event.currentTarget.select()} />
            <CopyButton text={link} label="Copy" />
          </div>
          <p className="text-sm text-muted-foreground">Anyone who has it can answer, so send it only to them.</p>
        </div>
      )}
      <Problem>{error}</Problem>

      {canWrite && !editing && (
        <footer className="grid gap-2 sm:flex sm:flex-wrap">
          {approving && button('approve', draft.channel === 'link' ? 'Approve and get the link' : 'Approve and send', { do: 'approve', id: request.id, contentHash: draft.contentHash, read: unread.map((item) => item.id) }, 'default')}
          {stuck && button('take_over', 'File it as me', { do: 'take_over', id: request.id }, 'default')}
          {canChange && (draft || open || again) && <Button type="button" variant="outline" disabled={busy !== null} onClick={() => setEdit({ of: request.id, words: about.words, remind: about.remind?.words ?? '' })}>{again ? 'Ask again' : 'Change the words'}</Button>}
          {open && button('link', 'Copy the link', { do: 'link', id: request.id })}
          {change && button('drop', 'Drop the change', { do: 'drop', id: request.id })}
          {!hasEnded(request) && <Button type="button" variant="outline" disabled={busy !== null} onClick={() => setStopping(true)}>{open ? 'Stop asking' : 'Drop the draft'}</Button>}
        </footer>
      )}
      <ConfirmDialog
        open={stopping} destructive pending={busy === 'close'} error={error}
        title={open ? `Stop asking ${request.person.name}?` : 'Drop this draft?'}
        description={open ? `Their link closes and no reminder goes out. ${came.length ? 'What already came back is filed as all there is.' : 'Nothing has come back yet.'}` : 'It was never sent, so nobody notices.'}
        confirmLabel={open ? 'Stop asking' : 'Drop the draft'} cancelLabel="Keep it"
        onCancel={() => setStopping(false)}
        onConfirm={() => void act('close', { do: 'close', id: request.id }).then((done) => { if (done) setStopping(false) })}
      />
    </section>
  )
}

/** One thing that came back, under what it was asked for. The person's words are shown as text, never as markup. */
function Answer({ item, request, href }: { item: ReachReceived; request?: ReachRequest; href?: string }) {
  const ask = request?.asks.find((one) => one.id === item.askId), Icon = item.file ? FileText : CornerDownRight
  return (
    <div className="grid gap-1 text-sm">
      <p className={`text-muted-foreground ${WRAP}`}>{ask?.label ?? 'A note'} · <Day at={item.at} /></p>
      <p className={`flex items-start gap-2 whitespace-pre-wrap text-foreground ${WRAP}`}>
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0">
          {item.declined ? 'They do not have this.' : !item.file ? item.text : href && item.file.key ? <a href={href} target="_blank" rel="noreferrer" className="text-[var(--accent-text)] underline-offset-2 hover:underline">{item.file.name}</a> : item.file.name}
        </span>
      </p>
    </div>
  )
}
