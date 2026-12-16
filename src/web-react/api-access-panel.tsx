import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CalendarClock, Check, Copy, Folder, KeyRound, Layers, LockKeyhole, ShieldCheck } from 'lucide-react'
import { Button, Checkbox, Input, Label, PageHeader, SegmentedControl, SettingsRow, SettingsSection } from '@tangle-network/ui/primitives'
import { ChoicePicker } from './agent-session-controls'

export interface ApiAccessKey {
  id: string
  name: string
  scopes: string[]
  expiresAt: string | Date | null
  /** Workspaces the key is limited to. Empty or absent: every workspace the account can open. */
  workspaceIds?: readonly string[] | null
}

/** A workspace a key can be limited to. */
export interface ApiAccessWorkspace {
  id: string
  name: string
}

export interface ApiAccessScope {
  scope: string
  label: string
  description: string
  requires?: readonly string[]
}

export interface ApiAccessPanelProps {
  keys: readonly ApiAccessKey[]
  access: readonly ApiAccessScope[]
  defaultScopes: readonly string[]
  baseUrl: string
  /** Use the surrounding settings pane's heading and width. */
  embedded?: boolean
  expiryDays?: readonly number[]
  defaultExpiryDays?: number
  accountHref?: string
  description?: string
  limitsDescription?: string
  /**
   * Workspaces a new key may be limited to. Supply it when the backend can bind
   * a key to workspaces; the form then offers "all" or one of them, and each
   * key says which it reaches. Omit it and every key reaches every workspace.
   */
  workspaces?: readonly ApiAccessWorkspace[]
  /** The product's words for one workspace and several. Defaults to workspace / workspaces. */
  workspaceNoun?: { singular: string; plural: string }
  /** `workspaceIds` is empty for a key that reaches every workspace. */
  /** Defaults to `POST /api/keys`, the route the shared key handlers serve. */
  onCreate?: (input: { name: string; scopes: string[]; expiresAt: string; workspaceIds: string[] }) => Promise<{ id: string; key: string }>
  /** Defaults to `DELETE /api/keys/:id`. */
  onRevoke?: (id: string) => Promise<void>
  onChanged: () => void
}

const defaultExpiryChoices = [1, 7, 30] as const

function pruneScopes(scopes: readonly string[], access: readonly ApiAccessScope[]): string[] {
  const offered = new Map(access.map(option => [option.scope, option]))
  const selected = new Set(scopes.filter(scope => offered.has(scope)))
  let changed = true
  while (changed) {
    changed = false
    for (const scope of selected) {
      if (offered.get(scope)?.requires?.some(required => !selected.has(required))) {
        selected.delete(scope)
        changed = true
      }
    }
  }
  return [...selected]
}

function expandScopes(scopes: readonly string[], access: readonly ApiAccessScope[]): string[] {
  const offered = new Map(access.map(option => [option.scope, option]))
  const selected = new Set<string>()
  for (const scope of scopes) {
    const closure = new Set([scope])
    let available = true
    for (const required of closure) {
      const option = offered.get(required)
      if (!option) {
        available = false
        break
      }
      for (const dependency of option.requires ?? []) closure.add(dependency)
    }
    if (available) for (const required of closure) selected.add(required)
  }
  return [...selected]
}

async function createKeyViaApi(input: { name: string; scopes: string[]; expiresAt: string; workspaceIds: string[] }) {
  const response = await fetch('/api/keys', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  })
  const result = await response.json() as { id?: string; key?: string; error?: string }
  if (!response.ok || !result.id || !result.key) throw new Error(result.error ?? 'Could not create key')
  return { id: result.id, key: result.key }
}

async function revokeKeyViaApi(id: string) {
  const response = await fetch(`/api/keys/${encodeURIComponent(id)}`, { method: 'DELETE' })
  const result = await response.json() as { deleted?: boolean; error?: string }
  if (!response.ok || result.deleted !== true) throw new Error(result.error ?? 'Could not revoke key')
}

export function ApiAccessPanel({ keys, access, defaultScopes, baseUrl, accountHref, description, embedded = false,
  limitsDescription, expiryDays = defaultExpiryChoices, defaultExpiryDays = 7,
  workspaces, workspaceNoun = { singular: 'workspace', plural: 'workspaces' },
  onCreate = createKeyViaApi, onRevoke = revokeKeyViaApi, onChanged }: ApiAccessPanelProps) {
  const [name, setName] = useState('')
  const [reach, setReach] = useState('')
  // Losing a chosen workspace must never turn a limited key into an account-wide key.
  const missingWorkspace = !!reach && !workspaces?.some(workspace => workspace.id === reach)
  const workspaceChoices = [
    { value: '', label: `All ${workspaceNoun.plural}`, description: `Includes new ${workspaceNoun.plural}`, icon: <Layers aria-hidden size={16}/> },
    ...(workspaces ?? []).filter(workspace => workspace.id).map(workspace => ({
      value: workspace.id, label: workspace.name, icon: <Folder aria-hidden size={16}/>,
    })),
  ]
  const workspaceName = (id: string) => workspaces?.find(workspace => workspace.id === id)?.name ?? `A removed ${workspaceNoun.singular}`
  const allowedDays = [...new Set(expiryDays)].filter(days => days > 0
    && Number.isFinite(new Date(Date.now() + days * 86_400_000).getTime()))
  const fallbackDays = allowedDays.includes(defaultExpiryDays) ? defaultExpiryDays : allowedDays[0]
  const [days, setDays] = useState<number | undefined>(fallbackDays)
  const selectedDays = days === undefined ? fallbackDays : allowedDays.includes(days) ? days : undefined
  const durations = allowedDays.map(d => ({ value: String(d), label: d === 1 ? '1 day' : `${d} days` }))
  const duration = selectedDays === undefined ? '' : String(selectedDays)
  const [scopes, setScopes] = useState<string[]>(() => expandScopes(defaultScopes, access))
  const [creating, setCreating] = useState(false)
  const [revoking, setRevoking] = useState<string | null>(null)
  const [created, setCreated] = useState<{ id: string; key: string } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const keyHeading = useRef<HTMLHeadingElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const keyWasShown = useRef(false)
  const selectedScopes = pruneScopes(scopes, access)
  const ready = !!name.trim() && selectedScopes.length > 0 && !missingWorkspace && selectedDays !== undefined
  const Frame = embedded ? 'section' : 'main'

  useEffect(() => {
    setScopes(current => {
      const next = pruneScopes(current, access)
      return next.length === current.length ? current : next
    })
  }, [access])

  useEffect(() => {
    if (created) {
      keyHeading.current?.focus()
      keyWasShown.current = true
    } else if (keyWasShown.current) {
      nameInput.current?.focus()
      keyWasShown.current = false
    }
  }, [created])

  async function createKey(event: FormEvent) {
    event.preventDefault()
    const requestedScopes = pruneScopes(scopes, access)
    if (!ready || !requestedScopes.length || selectedDays === undefined || creating || created) return
    setCreating(true)
    setError(null)
    try {
      const result = await onCreate({ name: name.trim(), scopes: requestedScopes,
        expiresAt: new Date(Date.now() + selectedDays * 86_400_000).toISOString(),
        workspaceIds: reach ? [reach] : [] })
      if (!result.id || !result.key) throw new Error('Could not create key')
      setCreated({ id: result.id, key: result.key })
      setName('')
      onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create key')
    } finally {
      setCreating(false)
    }
  }

  async function revokeKey(id: string) {
    setRevoking(id)
    setError(null)
    try {
      await onRevoke(id)
      if (created?.id === id) setCreated(null)
      onChanged()
      setNotice('Key revoked')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not revoke key')
    } finally {
      setRevoking(null)
    }
  }

  return (
    <Frame className={embedded ? 'min-w-0' : 'flex-1 overflow-y-auto'} aria-label={embedded ? 'API access' : undefined}>
      <div className={embedded ? 'grid min-w-0 gap-4' : 'mx-auto grid max-w-2xl gap-5 px-4 py-6 sm:px-8'}>
        {!embedded && <div className="space-y-2">
          {accountHref && <a href={accountHref} className="text-sm text-muted-foreground hover:text-foreground">Account</a>}
          <PageHeader
            className="mb-0"
            title="API access"
            description={description ?? 'Connect a client to your account. Each key acts with your permissions and only the access you choose.'}
          />
        </div>}

        {error && <p role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}

        {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}

        {created ? (
          <section aria-labelledby="save-api-key" className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5">
            <h2 ref={keyHeading} tabIndex={-1} id="save-api-key" className="font-medium outline-none">Save your key</h2>
            <p className="text-sm text-muted-foreground">
              Copy this key to your client’s secret storage now. You can only see it once.
              Keep it out of chat messages and prompts.
            </p>
            <div className="flex flex-wrap gap-2">
              <Input size="lg" aria-label="New API key" type="password" value={created.key} readOnly autoComplete="off" className="min-w-0 flex-1 basis-32 font-mono" />
              <Button onClick={async () => {
                try {
                  await navigator.clipboard.writeText(created.key)
                  setNotice('Key copied')
                } catch {
                  setError('Clipboard unavailable. Select the key field and copy it manually.')
                }
              }}>{notice === 'Key copied' ? <Check aria-hidden size={16}/> : <Copy aria-hidden size={16}/>}Copy key</Button>
            </div>
            <Button variant="outline" onClick={() => { setCreated(null); setNotice(null) }}>I’ve saved it</Button>
          </section>
        ) : (
          <form onSubmit={createKey} aria-label="Create an API key" className="min-w-0">
            <SettingsSection id="new-key" title="Create a key" description={embedded ? description : undefined}
              footer={<div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-3">
                <span className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
                  <ShieldCheck aria-hidden size={16} className="shrink-0"/>
                  {selectedScopes.length === 0 ? 'Choose a permission' : `${selectedScopes.length} of ${access.length} permissions`}
                </span>
                <Button type="submit" disabled={creating || !ready}>
                  <KeyRound aria-hidden size={16}/>{creating ? 'Creating…' : 'Create key'}
                </Button>
              </div>}>
              <fieldset className="grid min-w-0 gap-4 px-4 pb-4 @min-[34rem]/settings-section:grid-cols-[minmax(0,1fr)_auto] @min-[34rem]/settings-section:px-5" disabled={creating}>
                <div className="grid min-w-0 content-start gap-2">
                  <Label htmlFor="key-name">Name</Label>
                  <Input size="lg" ref={nameInput} id="key-name" value={name} onChange={event => setName(event.target.value)}
                    placeholder="Research assistant" maxLength={100} required autoComplete="off" />
                </div>
                <div className="grid min-w-0 content-start gap-2">
                  <span className="text-sm font-medium leading-5" id="key-expiry-label">Expires in</span>
                  {durations.length > 1 && durations.length <= 3 && durations.every(d => d.label.length < 9) && selectedDays !== undefined
                    ? <SegmentedControl value={duration} onValueChange={next => setDays(Number(next))} options={durations} aria-labelledby="key-expiry-label"/>
                    : <ChoicePicker variant="field" fullWidth aria-label="Expires in" placeholder={durations.length ? 'Choose a duration' : 'No duration available'}
                        value={duration} disabled={creating || durations.length === 0} onChange={next => setDays(Number(next))}
                        options={durations.map(entry => ({ ...entry, icon: <CalendarClock aria-hidden size={16}/> }))}/>}
                </div>
              </fieldset>
              {(workspaceChoices.length > 1 || missingWorkspace) && (
                <SettingsRow label="Reaches" htmlFor="key-reach"
                  description={reach ? `Only this ${workspaceNoun.singular}` : `Includes new ${workspaceNoun.plural}`}
                  error={missingWorkspace ? `That ${workspaceNoun.singular} is no longer available. Choose access again.` : undefined}>
                  <ChoicePicker id="key-reach" variant="field" fullWidth value={reach} onChange={setReach}
                    placeholder="Choose access" aria-label="Reaches" options={workspaceChoices} disabled={creating}/>
                </SettingsRow>
              )}
              <fieldset className="min-w-0">
                <legend className="w-full border-y border-card-edge bg-raised px-4 py-2 text-sm font-medium @min-[34rem]/settings-section:px-5">Permissions</legend>
                {access.map((option, index) => {
                  const unavailable = !expandScopes([option.scope], access).includes(option.scope)
                  const required = (option.requires ?? []).map(scope => access.find(parent => parent.scope === scope)?.label).filter(Boolean)
                  const id = `key-permission-${index}`
                  return <SettingsRow key={option.scope} layout="compact" label={option.label} htmlFor={id}
                    description={<>{option.description}{required.length > 0 && <span className="mt-1 flex items-center gap-1.5">
                      <LockKeyhole aria-hidden size={13} className="shrink-0"/>Includes {required.join(', ')}
                    </span>}</>}
                    disabledReason={unavailable ? 'Required permission unavailable.' : undefined}>
                    <Checkbox id={id} checked={selectedScopes.includes(option.scope)} disabled={creating || unavailable}
                      onCheckedChange={checked => setScopes(current => checked === true
                        ? expandScopes([...current, option.scope], access)
                        : pruneScopes(current.filter(scope => scope !== option.scope), access))}/>
                  </SettingsRow>
                })}
              </fieldset>
              {limitsDescription && <p className="px-4 pb-4 text-sm leading-5 text-muted-foreground @min-[34rem]/settings-section:px-5">{limitsDescription}</p>}
            </SettingsSection>
          </form>
        )}

        <section aria-labelledby="existing-keys" className="min-w-0 space-y-3 rounded-xl border border-border bg-card p-4 sm:p-5">
          <h2 id="existing-keys" className="font-medium">Your keys</h2>
          {keys.length === 0 ? <p className="text-sm text-muted-foreground">No keys yet.</p> : (
            <ul className="divide-y divide-border">
              {keys.map(key => (
                <li key={key.id} className="flex items-start justify-between gap-3 py-4">
                  <div className="min-w-0 space-y-1">
                    <p className="text-sm font-medium [overflow-wrap:anywhere]">{key.name}</p>
                    <p className="text-sm text-muted-foreground">
                      {key.expiresAt ? `${new Date(key.expiresAt).getTime() <= Date.now() ? 'Expired' : 'Expires'} ${new Date(key.expiresAt).toLocaleDateString()}` : 'No expiry'}
                    </p>
                    <p className="text-sm text-muted-foreground">{key.scopes.map(scope => access.find(access => access.scope === scope)?.label ?? scope).join(' · ')}</p>
                    {workspaces && (
                      <p className="text-sm text-muted-foreground">
                        {key.workspaceIds?.length ? `Only ${key.workspaceIds.map(workspaceName).join(', ')}` : `All ${workspaceNoun.plural}`}
                      </p>
                    )}
                  </div>
                  <Button variant="outline" disabled={revoking !== null} onClick={() => revokeKey(key.id)} aria-label={`Revoke ${key.name}`}>
                    {revoking === key.id ? 'Revoking…' : 'Revoke'}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <p className="text-sm text-muted-foreground">
          Send the key as a Bearer token to <code className="text-sm text-foreground [overflow-wrap:anywhere]">{baseUrl}</code>.
        </p>
      </div>
    </Frame>
  )
}
