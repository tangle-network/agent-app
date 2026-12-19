/**
 * Settings › API access: connect an agent a person runs elsewhere by typing
 * the code it shows, and manage what each connected agent may do. Pairs with
 * `createAgentAccess` (`@tangle-network/agent-app/agent-access`) on the server.
 *
 * At rest the section is one sentence, one code field and the list of
 * connected agents; every decision lives in a sheet. No URL ever carries a code.
 */
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { Pencil } from 'lucide-react'
import {
  Button, CodeField, CopyButton, IconTile, Input, SettingsList, SettingsListItem, SettingsSection,
  Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle,
} from '@tangle-network/ui/primitives'
import { copyText } from '@tangle-network/ui/utils'
import type { AgentAccessRole } from '../agent-access/roles'
import { RoleSelect } from '../teams-react/components/RoleSelect'
import { confirmWrite } from '../web-react/async'
import { ConfirmAction } from './confirm-action'

/** One connected agent as `GET /api/agent-access` lists it. */
export interface AgentAccessConnection {
  id: string
  name: string
  role: string | null
  scopes: string[]
  source: 'code' | 'key' | 'api'
  place: string | null
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string | null
  pendingDrafts: number
}

interface PendingRequest { id: string; name: string; role: string; askedAt: string; place: string | null; sameNetwork: boolean }

export interface AgentAccessPanelProps {
  /** Cumulative, least access first; the last is never preselected. */
  roles: readonly AgentAccessRole[]
  productName: string
  /** The agent guide whose step 1 connects, e.g. https://disco.tangle.tools/agent-setup.md. */
  setupUrl: string
  /** Focus the code field on mount (the `/connect` way in). */
  focusCode?: boolean
  /** A scope whose loss deletes waiting drafts; a change or disconnect that drops it asks first. */
  draftScope?: string
  /** Where waiting drafts are reviewed, opened through `onNavigate`. */
  draftsHref?: string
  onNavigate?: (href: string) => void
  /** The product's toast. Without it, messages go to a polite live region. */
  notify?: (message: string) => void
  /** What no role can do, shown on the approval sheet. */
  neverLine?: string
  /** The variable a script stores a created key in. */
  keyEnv?: string
  /** Custom labels for a key whose scopes match no role, keyed by scope. */
  scopeLabels?: Record<string, string>
  connectPath?: string
  accessPath?: string
}

const WAITING_MS = 15 * 60_000
const DAY_MS = 86_400_000

function subscribeNarrow(callback: () => void) {
  const query = window.matchMedia?.('(max-width: 639px)')
  query?.addEventListener('change', callback)
  return () => query?.removeEventListener('change', callback)
}
function useNarrow() {
  return useSyncExternalStore(subscribeNarrow, () => Boolean(window.matchMedia?.('(max-width: 639px)').matches), () => false)
}

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
function ago(iso: string, now = Date.now()): string {
  const seconds = Math.round((Date.parse(iso) - now) / 1000)
  if (seconds > -45) return 'just now'
  for (const [unit, size] of [['day', 86_400], ['hour', 3_600], ['minute', 60]] as const) {
    if (-seconds >= size) return relative.format(Math.round(seconds / size), unit)
  }
  return 'just now'
}
const longDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const fullTime = (iso: string) => new Date(iso).toLocaleString()

function waiting(connection: AgentAccessConnection, now = Date.now()) {
  return connection.source === 'code' && !connection.lastUsedAt && now - Date.parse(connection.createdAt) < WAITING_MS
}

async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ ok: boolean; status: number; body: T }> {
  const response = await fetch(path, {
    method: init.method ?? 'GET', credentials: 'same-origin',
    headers: init.body === undefined ? undefined : { 'content-type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const text = await response.text()
  return { ok: response.ok, status: response.status, body: (text ? JSON.parse(text) : null) as T }
}

function lookupError(status: number, body: { retryAfter?: number } | null): string {
  if (status === 404) return 'That code doesn’t match an agent that’s waiting. Check it, or ask your agent for a new one.'
  if (status === 429) return body?.retryAfter === 3600 ? 'Too many tries. Try again in an hour.' : 'Too many tries. Wait a minute and try again.'
  return 'Couldn’t check the code. Try again.'
}

function AgentTile({ name, size = 'md' }: { name: string; size?: 'md' | 'lg' }) {
  // Agents are square, people round.
  return <IconTile name={name} size={size} className="rounded-md" />
}

export function AgentAccessPanel(props: AgentAccessPanelProps) {
  const { roles, productName, setupUrl, focusCode, connectPath = '/api/connect', accessPath = '/api/agent-access' } = props
  const [connections, setConnections] = useState<AgentAccessConnection[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [request, setRequest] = useState<PendingRequest | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const notify = useCallback((message: string) => { if (props.notify) props.notify(message); else setAnnouncement(message) }, [props.notify])

  const load = useCallback(async () => {
    try {
      const res = await api<{ connections: AgentAccessConnection[] }>(accessPath)
      if (!res.ok) throw new Error(String(res.status))
      setConnections(res.body.connections)
      setLoadFailed(false)
    } catch { setLoadFailed(true) }
  }, [accessPath])

  useEffect(() => { void load() }, [load])
  useEffect(() => { if (focusCode) field.current?.focus() }, [focusCode])
  // While an agent is waiting to make its first call, re-read the list so its row turns to "Used just now".
  const anyWaiting = connections?.some(connection => waiting(connection)) ?? false
  useEffect(() => {
    if (!anyWaiting) return
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load() }, 5_000)
    return () => clearInterval(timer)
  }, [anyWaiting, load])

  async function lookup(value: string) {
    setBusy(true)
    setError(null)
    try {
      const res = await api<PendingRequest & { retryAfter?: number }>(`${connectPath}/lookup`, { method: 'POST', body: { code: value } })
      if (res.ok) setRequest(res.body)
      else setError(lookupError(res.status, res.body))
    } catch { setError(lookupError(0, null)) } finally { setBusy(false) }
  }

  async function copyPrompt() {
    const copied = await copyText(`Connect to my ${productName} account. Read ${setupUrl} and follow step 1.`)
    notify(copied ? 'Copied. Paste it into your agent.' : `Couldn’t copy. Tell your agent to read ${setupUrl} and follow step 1.`)
  }

  const open = connections?.find(connection => connection.id === openId) ?? null
  return (
    <SettingsSection
      id="agents" title="API access" description={`Let an agent you run, like Claude Code, use ${productName} for you.`}
      footer={<Button type="button" variant="ghost" onClick={() => setCreating(true)}>Create a key</Button>}
    >
      <div className="space-y-2 px-5 py-4">
        <label className="block text-sm font-medium" htmlFor={`${errorId}-code`}>Code from your agent</label>
        <CodeField
          ref={field} id={`${errorId}-code`} aria-label="Code from your agent" value={code} busy={busy} invalid={!!error}
          aria-describedby={error ? errorId : undefined} onChange={value => { setCode(value); if (error) setError(null) }} onComplete={lookup}
        />
        {error && <p id={errorId} role="alert" className="text-sm text-destructive">{error}</p>}
        <p className="text-sm text-muted-foreground">
          No code yet? <Button type="button" variant="link" className="h-auto p-0" onClick={() => void copyPrompt()}>Copy prompt</Button>
        </p>
      </div>
      <ConnectionList
        connections={connections} failed={loadFailed} roles={roles} onRetry={() => void load()} onOpen={setOpenId}
      />
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
      {request && (
        <ApprovalSheet
          request={request} roles={roles} connectPath={connectPath} neverLine={props.neverLine}
          onClose={() => { setRequest(null); setCode('') }}
          onDone={(message) => { setRequest(null); setCode(''); notify(message); void load() }}
        />
      )}
      {open && (
        <ConnectionSheet
          connection={open} {...props} accessPath={accessPath} notify={notify}
          onClose={() => setOpenId(null)} onChanged={() => void load()}
        />
      )}
      {creating && (
        <CreateKeySheet roles={roles} accessPath={accessPath} keyEnv={props.keyEnv} onClose={() => { setCreating(false); void load() }} />
      )}
    </SettingsSection>
  )
}

function ConnectionList({ connections, failed, roles, onRetry, onOpen }: {
  connections: AgentAccessConnection[] | null; failed: boolean; roles: readonly AgentAccessRole[]
  onRetry: () => void; onOpen: (id: string) => void
}) {
  if (failed && !connections) {
    return (
      <div role="alert" className="flex items-center gap-3 px-5 py-4 text-sm">
        Couldn’t load your connected agents. <Button type="button" variant="outline" size="sm" onClick={onRetry}>Retry</Button>
      </div>
    )
  }
  if (!connections) {
    return <div aria-busy className="space-y-3 px-5 py-4">{[0, 1].map(i => <div key={i} className="h-10 animate-pulse rounded-md bg-muted" />)}</div>
  }
  if (!connections.length) return null
  return (
    <div className="pt-2">
      <h3 className="px-5 pb-1 text-sm font-medium text-muted-foreground">Connected</h3>
      <SettingsList columns={{ leading: '36px', status: '6rem' }} aria-label="Connected agents">
        {connections.map(connection => {
          const role = roles.find(item => item.id === connection.role)
          const used = connection.lastUsedAt
            ? <span title={fullTime(connection.lastUsedAt)}>Used {ago(connection.lastUsedAt)}</span>
            : waiting(connection) ? 'Waiting for the agent' : 'Not used yet'
          return (
            <SettingsListItem
              key={connection.id}
              leading={<AgentTile name={connection.name} />}
              title={<button type="button" className="text-left font-medium hover:underline" onClick={() => onOpen(connection.id)}>{connection.name}</button>}
              meta={<>{role?.label ?? 'Custom access'} · {used}</>}
              status={connection.pendingDrafts ? `${connection.pendingDrafts} draft${connection.pendingDrafts === 1 ? '' : 's'}` : undefined}
            />
          )
        })}
      </SettingsList>
    </div>
  )
}

function ApprovalSheet({ request, roles, connectPath, neverLine, onClose, onDone }: {
  request: PendingRequest; roles: readonly AgentAccessRole[]; connectPath: string; neverLine?: string
  onClose: () => void; onDone: (message: string) => void
}) {
  const narrow = useNarrow()
  const title = useRef<HTMLHeadingElement>(null)
  const asked = Math.max(0, roles.findIndex(role => role.id === request.role))
  // The most powerful role is never preselected, and a request from another network starts at the least.
  const preselected = request.sameNetwork ? Math.min(asked, Math.max(0, roles.length - 2)) : 0
  const [roleId, setRoleId] = useState(roles[preselected]?.id ?? '')
  const [refusal, setRefusal] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const role = roles.find(item => item.id === roleId)
  const meta = request.place
    ? `Asked ${ago(request.askedAt)} from ${request.place}${request.sameNetwork ? '' : ', on another network'}.`
    : `Asked ${ago(request.askedAt)}.`

  async function decide(approve: boolean) {
    setPending(true)
    try {
      const res = await api<{ error?: string }>(`${connectPath}/${approve ? 'approve' : 'deny'}`, {
        method: 'POST', body: approve ? { id: request.id, role: roleId } : { id: request.id },
      })
      if (res.ok) return onDone(approve ? `${request.name} is connected.` : `${request.name} was not connected.`)
      setRefusal(res.body?.error === 'too_many_connections'
        ? 'You have 25 connected agents. Disconnect one to connect another.'
        : res.status === 409 ? 'This request is no longer waiting. Ask your agent for a new code.' : 'Couldn’t save your choice. Try again.')
    } catch { setRefusal('Couldn’t save your choice. Try again.') } finally { setPending(false) }
  }

  return (
    <Sheet open onOpenChange={next => { if (!next) onClose() }}>
      <SheetContent side={narrow ? 'bottom' : 'right'} onOpenAutoFocus={event => { event.preventDefault(); title.current?.focus() }}>
        <SheetHeader>
          <SheetTitle ref={title} tabIndex={-1}>Connect {request.name}?</SheetTitle>
          <SheetDescription>{meta}</SheetDescription>
        </SheetHeader>
        <div className="space-y-4 px-4 py-2 text-sm">
          <div className="space-y-1.5">
            <span className="block font-medium" id="agent-access-role">Access</span>
            <RoleSelect roles={roles} value={roleId} onChange={setRoleId} ariaLabel="Access" />
            {asked > preselected && <p className="text-muted-foreground">Asked for {roles[asked]?.label}.</p>}
          </div>
          {role && <p>{role.card}</p>}
          {neverLine && <p className="text-muted-foreground">{neverLine}</p>}
          <p className="text-muted-foreground">Access ends after 30 days without use. Connect only if you just asked this agent to connect.</p>
          {refusal && <p role="alert" className="text-destructive">{refusal}</p>}
        </div>
        <SheetFooter>
          {refusal
            ? <Button type="button" variant="outline" onClick={onClose}>Close</Button>
            : <>
                <Button type="button" variant="outline" disabled={pending} onClick={() => void decide(false)}>Deny</Button>
                <Button type="button" disabled={pending} onClick={() => void decide(true)}>Connect</Button>
              </>}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

function ConnectionSheet({ connection, roles, accessPath, draftScope, draftsHref, onNavigate, notify, scopeLabels, onClose, onChanged }: {
  connection: AgentAccessConnection; roles: readonly AgentAccessRole[]; accessPath: string; draftScope?: string
  draftsHref?: string; onNavigate?: (href: string) => void; notify: (message: string) => void
  scopeLabels?: Record<string, string>; onClose: () => void; onChanged: () => void
}) {
  const narrow = useNarrow()
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(connection.name)
  const [confirm, setConfirm] = useState<{ kind: 'disconnect' } | { kind: 'role'; role: AgentAccessRole } | null>(null)
  const drafts = connection.pendingDrafts
  const loses = (role: AgentAccessRole | null) => !!draftScope && drafts > 0 && connection.scopes.includes(draftScope) && !role?.scopes.includes(draftScope)
  const path = `${accessPath}/${connection.id}`

  async function patch(changes: { name?: string; role?: string }) {
    const res = await api<unknown>(path, { method: 'PATCH', body: changes })
    if (!res.ok) throw new Error('Couldn’t save the change. Try again.')
    onChanged()
  }
  async function setRole(role: AgentAccessRole) {
    await patch({ role: role.id })
    notify(`Access changed to ${role.label}.`)
  }
  async function disconnect() {
    const res = await api<unknown>(path, { method: 'DELETE' })
    if (!res.ok) throw new Error('Couldn’t disconnect. Try again.')
    notify(`${connection.name} is disconnected.`)
    onChanged()
    onClose()
  }
  function chooseRole(id: string) {
    const role = roles.find(item => item.id === id)
    if (!role) return
    if (loses(role)) setConfirm({ kind: 'role', role })
    else void setRole(role).catch((error: Error) => notify(error.message))
  }

  const capped = connection.expiresAt && Date.parse(connection.expiresAt) >= Date.parse(connection.createdAt) + 364 * DAY_MS
  const custom = !connection.role && connection.scopes.map(scope => scopeLabels?.[scope] ?? scope).join(' · ')
  const connected = longDate(connection.createdAt) + (connection.source === 'code'
    ? (connection.place ? ` from ${connection.place}` : '') : connection.source === 'key' ? ' with a key' : ' by a script')
  const plural = drafts === 1 ? 'draft is' : 'drafts are'
  return (
    <Sheet open onOpenChange={next => { if (!next) onClose() }}>
      <SheetContent side={narrow ? 'bottom' : 'right'}>
        <SheetHeader>
          <div className="flex items-center gap-3">
            <AgentTile name={connection.name} size="lg" />
            {renaming
              ? <Input aria-label="Name" value={name} maxLength={64} autoFocus onChange={event => setName(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Escape') { event.preventDefault(); setName(connection.name); setRenaming(false) }
                    if (event.key === 'Enter' && name.trim()) void patch({ name: name.trim() }).then(() => setRenaming(false), (error: Error) => notify(error.message))
                  }} />
              : <SheetTitle className="min-w-0 truncate">{connection.name}</SheetTitle>}
            {!renaming && <Button type="button" variant="ghost" size="icon" aria-label="Rename" onClick={() => setRenaming(true)}><Pencil className="size-4" /></Button>}
          </div>
          <SheetDescription className="sr-only">What {connection.name} can do</SheetDescription>
        </SheetHeader>
        <dl className="space-y-4 px-4 py-2 text-sm">
          <div className="space-y-1.5">
            <dt className="font-medium">Access</dt>
            <dd><RoleSelect roles={roles} value={connection.role ?? ''} onChange={chooseRole} ariaLabel="Access" /></dd>
            {custom && <dd className="text-muted-foreground">Custom: {custom}</dd>}
          </div>
          <div><dt className="font-medium">Last used</dt>
            <dd title={connection.lastUsedAt ? fullTime(connection.lastUsedAt) : undefined}>{connection.lastUsedAt ? ago(connection.lastUsedAt) : 'Not used yet'}</dd></div>
          <div><dt className="font-medium">Connected</dt><dd>{connected}</dd></div>
          {connection.expiresAt && <div><dt className="font-medium">Ends</dt>
            <dd>{longDate(connection.expiresAt)}{capped ? '' : ' if not used'}</dd></div>}
          {drafts > 0 && <div className="space-y-1.5"><dd>{drafts} {plural} waiting for your review.</dd>
            {draftsHref && <dd><Button type="button" variant="ghost" size="sm" onClick={() => onNavigate?.(draftsHref)}>Review drafts</Button></dd>}</div>}
        </dl>
        <SheetFooter>
          <Button type="button" variant="outline" className="text-destructive"
            onClick={() => { if (loses(null)) setConfirm({ kind: 'disconnect' }); else void disconnect().catch((error: Error) => notify(error.message)) }}>
            Disconnect
          </Button>
        </SheetFooter>
        {confirm && (
          <ConfirmAction
            open onOpenChange={next => { if (!next) setConfirm(null) }} tone="danger"
            title={confirm.kind === 'disconnect' ? `Disconnect ${connection.name}?` : `Change ${connection.name} to ${confirm.role.label}?`}
            consequence={`Its ${drafts} ${drafts === 1 ? 'draft' : 'drafts'} waiting for review will be deleted.`}
            confirmLabel={confirm.kind === 'disconnect' ? 'Disconnect' : 'Change'}
            onConfirm={async () => {
              if (confirm.kind === 'disconnect') await disconnect()
              else await setRole(confirm.role)
              return confirmWrite(undefined)
            }}
            onConfirmed={() => setConfirm(null)}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

function CreateKeySheet({ roles, accessPath, keyEnv = 'API_KEY', onClose }: {
  roles: readonly AgentAccessRole[]; accessPath: string; keyEnv?: string; onClose: () => void
}) {
  const narrow = useNarrow()
  const [name, setName] = useState('')
  const [roleId, setRoleId] = useState(roles[0]?.id ?? '')
  const [key, setKey] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const nameId = useId()

  async function create() {
    setPending(true)
    setFailure(null)
    try {
      const res = await api<{ key?: string; error?: string }>(`${accessPath}/keys`, { method: 'POST', body: { name: name.trim(), role: roleId } })
      if (res.ok && res.body.key) setKey(res.body.key)
      else setFailure(res.body?.error === 'too_many_connections'
        ? 'You have 25 connected agents. Disconnect one to create a key.' : 'Couldn’t create the key. Try again.')
    } catch { setFailure('Couldn’t create the key. Try again.') } finally { setPending(false) }
  }

  return (
    <Sheet open onOpenChange={next => { if (!next) onClose() }}>
      <SheetContent side={narrow ? 'bottom' : 'right'}>
        {key === null ? <>
          <SheetHeader>
            <SheetTitle>Create a key</SheetTitle>
            <SheetDescription>For a script or server that can’t show a code.</SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-4 py-2 text-sm">
            <div className="space-y-1.5">
              <label className="block font-medium" htmlFor={nameId}>Name</label>
              <Input id={nameId} value={name} maxLength={64} placeholder="Nightly digest" onChange={event => setName(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <span className="block font-medium">Access</span>
              <RoleSelect roles={roles} value={roleId} onChange={setRoleId} ariaLabel="Access" />
            </div>
            {failure && <p role="alert" className="text-destructive">{failure}</p>}
          </div>
          <SheetFooter>
            <Button type="button" disabled={pending || !name.trim()} onClick={() => void create()}>Create key</Button>
          </SheetFooter>
        </> : <>
          <SheetHeader>
            <SheetTitle>Copy your key</SheetTitle>
            <SheetDescription>Store it as {keyEnv} in your script’s secrets. You won’t see it again.</SheetDescription>
          </SheetHeader>
          <div className="flex gap-2 px-4 py-2">
            <Input type="password" readOnly value={key} aria-label="Key" className="font-mono" />
            <CopyButton text={key} label="Copy" />
          </div>
          <SheetFooter><Button type="button" onClick={onClose}>Done</Button></SheetFooter>
        </>}
      </SheetContent>
    </Sheet>
  )
}
