import { useId, useState, type ReactNode } from 'react'
import { Check, KeyRound, Search, ShieldCheck, X } from 'lucide-react'
import { Button, Input, Label } from '@tangle-network/ui/primitives'
import { ChoicePicker } from '../web-react/agent-session-controls'
import { ProviderLogo } from '../web-react/provider-logo'

/** A connection is selected by its opaque ID, never by a provider label.
 * All content is public display metadata. */
export interface ConnectionSource {
  value: string
  label: string
  description: string
  icon: ReactNode
  group?: string
}

/** Compact containers get a picker above the fields. Wider ones keep the
 * directory visible so changing provider doesn't cover the credential field. */
export function ConnectionEditor({ label, value, sources, onChange, children, disabled, title }: {
  label: string
  value: string
  sources: readonly ConnectionSource[]
  onChange: (id: string) => void
  children: ReactNode
  disabled?: boolean
  title?: string
}) {
  const [filter, search] = useState('')
  const id = useId()
  const current = sources.find(item => item.value === value)
  const word = filter.toLowerCase().trim()
  const visible = sources.filter(item => [item.label, item.description, item.group].join(' ').toLowerCase().includes(word))
  return <div className="@container min-w-0">
    <div className="grid min-w-0 overflow-hidden rounded-xl border border-card-edge @min-[35rem]:grid-cols-[minmax(12rem,2fr)_minmax(0,3fr)]">
      <div className="grid min-w-0 gap-2 border-b border-card-edge bg-raised px-4 py-3 @min-[35rem]:hidden">
        <Label htmlFor={id}>{label}</Label>
        <ChoicePicker id={id} variant="field" aria-label={label} value={value} options={sources}
          onChange={onChange} disabled={disabled} placeholder="Choose a provider" fullWidth/>
        {current && title && <p className="text-sm leading-snug text-muted-foreground">{title}</p>}
      </div>
      <div role="group" aria-label={label} className="hidden min-w-0 flex-col gap-2 border-r border-card-edge bg-raised p-2 @min-[35rem]:flex">
        {sources.length > 6 && <div className="relative m-1">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"/>
          <Input value={filter} type="text" autoComplete="off" aria-label="Filter providers" placeholder="Find a provider"
            className="px-9" onChange={event => search(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape' && filter) { event.preventDefault(); event.stopPropagation(); search('') }
              if (event.key === 'Enter') { event.preventDefault(); if (visible.length === 1 && !disabled) onChange(visible[0]!.value) }
            }}/>
          {filter && <Button className="absolute right-0 top-1/2 -translate-y-1/2" type="button" variant="ghost" size="icon-sm"
            aria-label="Clear provider search" onClick={() => search('')}><X aria-hidden className="size-4"/></Button>}
        </div>}
        <div className="grid max-h-[29rem] min-w-0 content-start gap-1 overflow-y-auto overscroll-contain">
          {visible.map((item, index) => {
            const active = current?.value === item.value
            return <div key={item.value} className="min-w-0">
              {item.group && item.group !== visible[index - 1]?.group &&
                <p className="px-3 pb-1 pt-2 text-sm text-muted-foreground">{item.group}</p>}
              <Button type="button" size="lg" variant={active ? 'secondary' : 'ghost'} disabled={disabled}
                aria-pressed={active} onClick={() => onChange(item.value)}
                className="h-auto w-full min-w-0 justify-start gap-3 whitespace-normal px-3 py-2 text-left">
                <span aria-hidden className="grid size-6 shrink-0 place-items-center">{item.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium leading-snug [overflow-wrap:anywhere]">{item.label}</span>
                  {item.group !== item.description &&
                    <span className="block text-sm font-normal leading-snug text-muted-foreground">{item.description}</span>}
                </span>
                {active && <Check aria-hidden className="size-4 shrink-0 text-primary"/>}
              </Button>
            </div>
          })}
          {!visible.length && <p role="status" className="px-3 py-4 text-sm text-muted-foreground">No matching provider</p>}
        </div>
      </div>
      <div className="grid min-w-0 content-start gap-4 p-4 @min-[35rem]:p-6">
        {current && <div className="hidden min-w-0 items-center gap-3 @min-[35rem]:flex">
          <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-xl border border-card-edge bg-raised">{current.icon}</span>
          <div className="min-w-0">
            <p className="text-lg font-semibold leading-snug [overflow-wrap:anywhere]">{current.label}</p>
            <p className="text-sm text-muted-foreground">{title ?? current.description}</p>
          </div>
        </div>}
        {children}
      </div>
    </div>
  </div>
}

/** The artwork's name for a provider id, such as "claude" for "claude-subscription". */
export const providerMark = (id: string) => {
  const vendor = id.replace(/^key\//, '').replace(/-(?:coding-plan|subscription|plan|api)$/, '')
  return MARKS.find(([known]) => known.test(vendor))?.[1] ?? vendor
}
/** Plans that go by another name than the vendor whose logo they carry. */
const MARKS: [RegExp, string][] = [[/^kimi-code/, 'kimi-code'], [/^chatgpt/, 'openai'], [/^copilot/, 'github-copilot'], [/^opencode-/, 'opencode'], [/^vercel-/, 'vercel']]

export function providerSource(provider: { id: string; label: string; kind?: 'subscription' | 'api-key' }): ConnectionSource {
  const api = provider.kind === 'api-key'
  const vendor = providerMark(provider.id)
  const name = provider.label.replace(/\s+API key$/i, '')
  return {
    value: provider.id, label: name, description: api ? 'API key' : 'Subscription', group: api ? 'API key' : 'Subscription',
    icon: <span aria-hidden><ProviderLogo provider={vendor} size={22}/></span>,
  }
}

/** Credentials stay in a password input. Clearing is tied to the provider. */
export function ConnectionSecret({ name, label, disabled, hint, maxLength, minLength }: {
  name: string; label: string; disabled?: boolean; hint?: string; maxLength?: number; minLength?: number
}) {
  const id = useId()
  return <div className="grid min-w-0 gap-2">
    <Label htmlFor={id}>{label}</Label>
    <div className="relative">
      <KeyRound aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"/>
      <Input id={id} name={name} required type="password" autoComplete="new-password" spellCheck={false} autoCapitalize="none"
        placeholder="Paste key" className="pl-10" disabled={disabled} maxLength={maxLength} minLength={minLength} aria-describedby={id + '-hint'}/>
    </div>
    <div className="flex items-start gap-2 text-sm text-muted-foreground" id={id + '-hint'}>
      <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0"/>
      <p>{hint ?? 'Use a key from your provider. Never paste your password.'}</p>
    </div>
  </div>
}
