/** Saved connections, subscription choices and one API key field share a single sign-in flow. */
import { forwardRef, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentPropsWithoutRef, type FocusEvent, type FormEvent, type ReactNode } from 'react'
import {
  Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Input, Progress, Skeleton, Switch, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from '@tangle-network/ui/primitives'
import { ArrowUpRight, Check, ChevronDown, Copy, Plus, Unplug, X } from 'lucide-react'
import { planPage } from './plan-window'
import { OVERLAY_SHADOW, PopoverSurface, usePopover } from '../web-react/controls'
import { bindSearchPickerNavigation } from '../web-react/focus-navigation'
import { ProviderLogo } from '../web-react/provider-logo'
import { useAsyncResource } from '../web-react/async/use-async-resource'
import type { MutationOutcome } from '../web-react/async'
import { ConfirmAction } from './confirm-action'
import { providerMark } from './connection-editor'
import { PlanSignInFlow, vendorOf, type PlanFlowProvider, type PlanStep } from './plan-sign-in'
import type { ModelPlan, ModelPlanProvider, ModelPlansDocument, useModelPlans } from './model-plans'

type Plans = ReturnType<typeof useModelPlans>

/** Why the person came here, when something is waiting for a plan. */
export interface PlanErrand {
  /** One sentence: "“Tiny sailing” is waiting for a Claude plan." Unset where a title around the rows says it. */
  said?: string
  /** What else the press turns on, said before it: "Machinist’s plays can use this plan too." */
  note?: string
  /** The plans that end the wait. They come first, and the others fold away. */
  providers?: readonly string[]
  /** Shown once connected, while `done` runs: "Taking you back to your play…" Unset with `adding` where another list on the
   *  page shows the plan: its row here goes the moment that list has it, and what `done` says is only read aloud. */
  after?: string
  /** The button on a plan that is already connected: "Use this plan". */
  use?: string
  /** Resolves with a sentence to leave there, when the person stays on this page: "Disco can use it now." */
  done: (planId: string) => Promise<string | void>
}

export interface PlanApp { id: string; name: string; allowed: boolean }
/** Which of the person's apps may use a plan. Only the account that owns the plans can read or change it. */
export interface PlanApps {
  read: (planId: string, signal: AbortSignal) => Promise<PlanApp[]>
  set: (planId: string, appId: string, allowed: boolean) => Promise<MutationOutcome<unknown>>
}

const TEXT = 'min-w-0 text-sm leading-5 [overflow-wrap:anywhere]'
const TOUCH = 'pointer-coarse:min-h-11'
/** A button beside others in a row never gives up the width its words need. */
const PRESS = TOUCH + ' shrink-0 whitespace-nowrap'
const list = (names: string[]) => new Intl.ListFormat('en', { type: 'conjunction' }).format(names)

/** A model id as a person reads it: "GLM-5.4", "Sonnet". */
const modelName = (id: string) => id.replace(/^[a-z]{1,3}(?=-?\d)/, maker => maker.toUpperCase()).replace(/^[a-z]/, first => first.toUpperCase())

function runs(models: readonly string[] | undefined) {
  if (!models?.length) return ''
  const shown = models.slice(0, 3).map(modelName), more = models.length - shown.length
  return 'Runs ' + list(more ? [...shown, more + ' more'] : shown)
}

/** The plans most people have come first, unless the app sets the order. The others keep the server's order. */
const COMMON = [/^claude/, /^(?:chatgpt|codex|openai)/, /^kimi/, /^(?:grok|xai)/, /^(?:zai|glm)/, /copilot/, /gemini/, /^cursor/]
const rank = ({ id }: ModelPlanProvider) => { const at = COMMON.findIndex(vendor => vendor.test(id)); return at < 0 ? COMMON.length : at }

/** The logo as the model list shows it: 40px, on no tile. Its room is in pixels too, or an app with larger type would set the
 *  logo in from the edge and the name away from the names above it. */
function Mark({ provider, connected }: { provider: ModelPlanProvider; connected?: boolean }) {
  return <span aria-hidden className="relative grid size-[40px] shrink-0 place-items-center">
    <ProviderLogo provider={providerMark(provider.id)} size={40}/>
    {connected && <span className="absolute -bottom-1 -right-1 grid size-5 place-items-center rounded-full bg-[var(--surface-success-text)] text-card ring-2 ring-card">
      <Check className="size-3" strokeWidth={3}/>
    </span>}
  </span>
}

/** A hint opens on pointing, or on reaching its control with the keyboard. Focus the page puts there by itself, after Cancel or
 * as a dialog opens, opens none: the hint would cover what is beside it and take the Escape meant for the dialog. */
const hint = { onFocus: (event: FocusEvent<HTMLElement>) => { if (!event.currentTarget.matches(':focus-visible')) event.preventDefault() } }

/** An action whose name is its hint. */
const IconAction = forwardRef<HTMLButtonElement, { name: string; icon: ReactNode } & ComponentPropsWithoutRef<typeof Button>>(
  function IconAction({ name, icon, ...props }, ref) {
    return <Tooltip>
      <TooltipTrigger asChild {...hint}>
        <Button ref={ref} type="button" variant="ghost" size="icon" className="shrink-0 text-muted-foreground pointer-coarse:size-11" aria-label={name} {...props}>{icon}</Button>
      </TooltipTrigger>
      <TooltipContent>{name}</TooltipContent>
    </Tooltip>
  })

/** What the row says at each step. One short line. */
function lineOf(step: PlanStep, provider: ModelPlanProvider): string {
  switch (step.at) {
    case 'idle': return provider.first?.said ?? provider.account ?? ''
    case 'account': return step.blocked ? 'Your browser blocked the window.' : step.back ? 'Not finished yet.' : 'Allow it in the window that opened.'
    case 'opening': return step.slow ? 'This is taking longer than usual.' : 'Opening the sign-in…'
    case 'checking': return 'Checking your plan…'
    case 'connected': return 'Connected'
    case 'stopped': return step.said
    case 'waiting': {
      if (step.note) return step.note
      const code = step.code ? (step.copied ? 'Code copied. ' + vendorOf(provider) + ' asks for it' : vendorOf(provider) + ' asks for this code') + ' after you sign in.'
        : step.wantsAnswer && provider.how === 'sign-in' ? vendorOf(provider) + ' shows you a code. Copy it and paste it here.' : ''
      if (step.blocked) return ('Your browser blocked the window. ' + code).trim()
      if (code) return (step.back ? 'Not finished yet. ' : '') + code
      if (step.wantsAnswer) return provider.keyHint ? provider.keyHint + '. Copy it.'
        : step.opens ? 'Make a key in the window and copy it.' : `Copy your ${provider.label} key.`
      return step.back ? 'Not finished yet.' : 'Approve it in the window.'
    }
  }
}

/** The code or the key: read from the clipboard by the button, or brought to the field by hand. What is typed is kept nowhere. */
function PasteField({ provider, step, flow }: { provider: ModelPlanProvider; step: Extract<PlanStep, { at: 'waiting' }>; flow: PlanSignInFlow }) {
  const id = useId(), field = useRef<HTMLInputElement>(null), signsIn = provider.how === 'sign-in'
  const [typed, setTyped] = useState(false), byHand = typed || step.field
  // The browser refused the clipboard.
  useEffect(() => { if (step.field) field.current?.focus() }, [step.field])
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = field.current!.value
    if (!text.trim()) return step.field ? field.current!.focus() : void flow.paste()
    field.current!.value = ''
    setTyped(false)
    void flow.answer(text)
  }
  return <form method="post" autoComplete="off" onSubmit={submit} className="flex min-w-0 gap-2">
    <label htmlFor={id} className="sr-only">{signsIn ? 'Code from ' + provider.label : provider.label + ' key'}</label>
    <Input ref={field} id={id} name="answer" type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={8192}
      placeholder={signsIn ? 'Paste the code' : 'Paste the key'} className="min-w-0 flex-1" onInput={event => setTyped(!!event.currentTarget.value)}
      // A paste is the whole answer, so it needs no second press.
      onPaste={event => {
        const text = event.clipboardData.getData('text')
        if (!text.trim()) return
        event.preventDefault()
        void flow.answer(text)
      }}/>
    <Button type="submit" data-plan-first className={TOUCH + ' shrink-0'} variant={step.blocked ? 'outline' : 'default'}>{byHand ? 'Finish' : 'Paste and finish'}</Button>
  </form>
}

/** What the row says under its name. One region for the whole wait: a reader hears each line as it changes. */
function StepLine({ step, provider, children }: { step: PlanStep; provider: ModelPlanProvider; children?: ReactNode }) {
  const stopped = step.at === 'stopped' || (step.at === 'waiting' && !!step.note)
  return <div role={stopped ? 'alert' : 'status'} className={TEXT + ' text-muted-foreground'}>{(step.at === 'idle' && children) || lineOf(step, provider)}</div>
}

/** What a step needs beside its line: the code to type, the field for one to paste, or a key where the vendor takes one too. */
function StepBody({ step, provider, flow, plan }: { step: PlanStep; provider: ModelPlanProvider; flow: PlanSignInFlow; plan?: ModelPlan }) {
  if (step.at !== 'waiting' && step.at !== 'stopped') return null
  const wait = step.at === 'waiting' ? step : undefined
  return <>
    {wait?.code && <div className={'col-span-full flex min-w-0 items-center gap-2' + INSET}>
      <code className="min-w-0 font-mono text-2xl tracking-wider text-foreground [overflow-wrap:anywhere]">{wait.code}</code>
      <IconAction name={wait.copied ? 'Copy again' : 'Copy the code'} icon={<Copy aria-hidden/>} onClick={() => void flow.copyCode()}/>
    </div>}
    {wait?.wantsAnswer && <div className={'col-span-full min-w-0' + INSET}><PasteField provider={provider} step={wait} flow={flow}/></div>}
    {provider.how === 'sign-in' && provider.keyPage && <div className={'col-span-full' + INSET}>
      <Button type="button" variant="link" size="sm" className={TOUCH + ' px-0 text-muted-foreground'} onClick={() => flow.connect({ ...provider, how: 'key' }, plan?.id)}>Use a key instead</Button>
    </div>}
  </>
}

/** The buttons that connect a plan, or renew the login of `plan`. The first stays the same element through every step, so
 *  focus stays too. */
function RowActions({ step, provider, flow, plan }: { step: PlanStep; provider: ModelPlanProvider; flow: PlanSignInFlow; plan?: ModelPlan }) {
  if (step.at === 'idle' && provider.first) return <Button asChild className={PRESS}>
    <a data-plan-first href={provider.first.href} target="_blank" rel="noreferrer">{provider.first.label}<ArrowUpRight aria-hidden/></a></Button>
  // The mark says it, until the list's next read puts the plan here.
  if (step.at === 'connected') return null
  const blocked = step.at === 'waiting' || step.at === 'account' ? step.blocked : undefined
  // The button beside the field comes first then.
  const answers = step.at === 'waiting' && !!step.wantsAnswer
  const credit = step.at === 'stopped' && step.fix === 'credit'
  const away = blocked ?? (step.at === 'stopped' && (step.fix === 'plan' || credit) ? step.url : undefined)
  const first: { label: string; quiet?: boolean; press?: () => void } =
    step.at === 'idle' ? { label: plan ? 'Reconnect' : 'Connect', press: () => flow.connect(provider, plan?.id) }
      : step.at === 'stopped' ? { label: { again: 'Try again', open: 'Open again', answer: 'Paste and finish', check: 'Check again', plan: 'Try again', credit: 'Try again' }[step.fix], press: flow.fix }
      : step.at === 'waiting' ? { label: 'Open again', quiet: answers || !step.back, press: flow.openAgain }
      : step.at === 'account' && step.back ? { label: 'Try again', press: flow.again }
      : step.at === 'opening' && step.slow ? { label: 'Try again', press: flow.retry }
      : { label: step.at === 'checking' ? 'Checking…' : 'Opening…', quiet: true }
  const name = first.label + (step.at === 'idle' ? ' ' + (plan?.displayName || provider.label) : '')
  return <>
    {away ? <Button asChild className={PRESS}><a data-plan-first href={away} target="_blank" rel="noreferrer">
      {blocked ? 'Open ' + provider.label : credit ? 'Add credit' : 'See plans'}<ArrowUpRight aria-hidden/></a></Button>
      // Another element once the field is what comes first, so focus goes there and not to a second look at the vendor's page.
      : (!answers || step.opens) && <Button key={answers ? 'again' : 'first'} type="button" data-plan-first={!answers || undefined} className={PRESS} variant={first.quiet ? 'outline' : 'default'} aria-label={name}
        aria-disabled={!first.press || undefined} onClick={first.press}>{first.label}</Button>}
    {credit && away && <Button type="button" className={PRESS} variant="outline" onClick={flow.fix}>Try again</Button>}
    {step.at !== 'idle' && <IconAction name="Cancel" icon={<X aria-hidden/>} onClick={flow.cancel}/>}
  </>
}

/** What is left, only when the vendor says so. */
function Left({ limits }: { limits: NonNullable<ModelPlan['limits']> }) {
  return <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5">
    {limits.map(limit => {
      const left = Math.max(0, Math.min(100, Math.round(100 - limit.usedPercent)))
      const reset = limit.resetsAt ? new Date(limit.resetsAt) : null
      const until = reset && !Number.isNaN(reset.getTime())
        ? ' Resets ' + reset.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) + '.' : ''
      return <li key={limit.label} className="flex items-center gap-2 text-sm text-muted-foreground" title={until.trim() || undefined}>
        <span className="w-16"><Progress value={left} aria-hidden className="h-1.5" tone={left <= 10 ? 'danger' : left <= 25 ? 'warning' : 'success'}/></span>
        <span className="tabular-nums">{left}% left {limit.label}<span className="sr-only">.{until}</span></span>
      </li>
    })}
  </ul>
}

function Apps({ plan, apps }: { plan: ModelPlan; apps: PlanApps }) {
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  // Kept here, so an app that was just switched off stays in view to be switched on again.
  const [changed, setChanged] = useState<Record<string, boolean>>({})
  const { read } = apps
  const state = useAsyncResource({ deps: [plan.id, read], isEmpty: () => false, load: ({ signal }) => read(plan.id, signal), errorMessage: () => 'Its apps didn’t load.' })
  async function change(app: PlanApp, allowed: boolean) {
    setPending(app.id)
    setError('')
    const result = await apps.set(plan.id, app.id, allowed)
    setPending('')
    if (result.succeeded) setChanged(before => ({ ...before, [app.id]: allowed }))
    else setError(result.message)
  }
  if (state.status === 'error') return <p role="alert" className={TEXT + ' text-muted-foreground'}>{state.message}{' '}
    <Button type="button" variant="link" size="sm" onClick={state.retry}>Try again</Button></p>
  if (state.status !== 'ready' || !state.value.length) return null
  return <div className="grid min-w-0 gap-1">
    <ul aria-label={'Apps that can use ' + plan.displayName} className="grid min-w-0">
      {state.value.map(app => {
        const id = plan.id + '-' + app.id
        return <li key={app.id} className="flex min-h-11 min-w-0 items-center justify-between gap-4">
          <label htmlFor={id} className={TEXT}>{app.name}</label>
          <Switch id={id} checked={changed[app.id] ?? app.allowed} disabled={pending === app.id} onCheckedChange={allowed => void change(app, allowed)}/>
        </li>
      })}
    </ul>
    {error && <p role="alert" className={TEXT + ' text-[color:var(--surface-danger-text)]'}>{error}</p>}
  </div>
}

const LIST = 'grid min-w-0 gap-1'
/** No fill, at any step: logos, words and choices then start at one edge, the list's own, and nothing shifts as a plan connects. */
const ROW = 'grid min-w-0 scroll-my-20 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-[14px] gap-y-3 py-3 outline-none'
/** Below the words on a phone, from the logo's edge: beside them, the name and the buttons would both be cut. */
const BELOW = ' flex-wrap @max-[34rem]/plans:col-span-full @max-[34rem]/plans:justify-start'
const INSET = ' @min-[34rem]/plans:pl-[54px]'
/** There, the code or its field comes before the buttons that open the page again and give up. */
const below = (step: PlanStep) => BELOW + (step.at === 'waiting' && (step.code || step.wantsAnswer) ? ' @max-[34rem]/plans:order-last' : '')

const CHOICES = 'grid min-w-0 gap-x-5 @min-[38rem]/plans:grid-cols-2'
const CHOICE = 'flex h-auto min-h-12 w-full min-w-0 items-center gap-2 rounded-lg py-1 text-left whitespace-normal'
const kimi = (id: string) => id === 'kimi-code-global' || id === 'kimi-code'
const site = (id: string) => id === 'kimi-code-global' ? 'kimi.ai' : 'kimi.com'

/** A coding plan may take a key. OpenRouter signs in to issue an API key. */
const subscription = ({ id, how }: ModelPlanProvider) => id !== 'openrouter' &&
  (how === 'sign-in' || /(?:-coding-plan|-subscription|^kimi-code(?:-global)?|^opencode-go|^factory|^minimax|^amp|^codex|^grok|^github-copilot)$/.test(id))

function PlanChoice({ provider, flow, again, regions }: {
  provider: ModelPlanProvider; flow: PlanSignInFlow; again: boolean; regions?: ModelPlanProvider[]
}) {
  const [choosing, choose] = useState(false)
  const label = regions ? 'Kimi' : provider.label, more = [provider.account, provider.note].filter(Boolean)
  const button = <Button type="button" variant="bare" data-plan-first
    aria-expanded={regions ? choosing : undefined}
    aria-label={(again ? 'Add another ' : 'Connect ') + label + (provider.runs ? '. ' + provider.runs : '')}
    className={CHOICE + ' hover:bg-[var(--state-hover)] active:bg-[var(--state-pressed)]'}
    onClick={event => { if (event.detail < 2) regions ? choose(!choosing) : flow.connect(provider) }}>
    <ProviderLogo provider={providerMark(provider.id)} size={28}/>
    <span data-plan-name className="min-w-0 flex-1 text-sm font-medium">{label}
      {again && <span className="block text-muted-foreground">Connected</span>}</span>
    {(again || provider.runs) && <span className="max-w-[46%] text-right text-sm font-normal text-muted-foreground">{again ? 'Add another' : provider.runs}</span>}
  </Button>
  return <li data-plan={provider.id} className="min-w-0">
    {more.length && !regions ? <Tooltip><TooltipTrigger asChild {...hint}>{button}</TooltipTrigger>
      <TooltipContent>{more.map(line => <p key={line}>{line}</p>)}</TooltipContent></Tooltip> : button}
    {regions && choosing && <div className="grid gap-1 pb-2 text-sm">
      <p>Where is your account?</p>
      {regions.map(row => <Button key={row.id} type="button" variant="outline" className={TOUCH + ' h-auto whitespace-normal'}
        onClick={() => flow.connect(row)}>{site(row.id)} · {row.id === 'kimi-code-global' ? 'Outside mainland China' : 'Mainland China'}</Button>)}
      <p className="text-muted-foreground">Kimi allows personal, interactive use only.</p>
    </div>}
  </li>
}

/** Only the company leaves the field before submit. A shared prefix such as sk- is never enough. */
function suggestedCompany(value: string, choices: ModelPlanProvider[]) {
  const mark = value.startsWith('sk-ant-') ? 'anthropic' : value.startsWith('sk-or-') ? 'openrouter'
    : value.startsWith('xai-') ? 'xai' : value.startsWith('gsk_') ? 'groq' : value.startsWith('AIza') ? 'google' : null
  if (!mark) return
  const matches = choices.filter(({ id }) => providerMark(id) === mark || (mark === 'google' && id === 'gemini'))
  return matches.length === 1 ? matches[0]?.id : undefined
}

function ApiKey({ choices, flow }: { choices: ModelPlanProvider[]; flow: PlanSignInFlow }) {
  const field = useRef<HTMLInputElement>(null), keyId = useId()
  const [company, select] = useState<string>(), manual = useRef(false)
  // A product may accept keys for the same vendor through two different services.
  const companies = choices.map(row => choices.some(other => row !== other && other.label === row.label)
    ? { ...row, label: row.label + ' · ' + (row.runs || row.account || row.id) } : row)
  const provider = companies.find(({ id }) => id === company)
  const [open, toggle] = useState(false), [query, search] = useState('')
  const panelId = useId(), find = useRef<HTMLInputElement>(null)
  const setOpen = useCallback((next: boolean) => {
    toggle(next)
    if (!next) search('')
  }, [])
  const { containerRef, triggerRef, panelRef, triggerProps } = usePopover(open, setOpen)
  useEffect(() => {
    const panel = panelRef.current
    if (!open || !panel) return
    find.current?.focus({ preventScroll: true })
    return bindSearchPickerNavigation({
      panel, input: () => find.current, trigger: () => triggerRef.current,
      onClose: () => setOpen(false), buttonSelector: 'button[aria-pressed]',
    })
  }, [open, panelRef, setOpen, triggerRef])
  const page = planPage(provider?.keyPage)
  const visible = companies.filter(row => row.label.toLowerCase().includes(query.trim().toLowerCase()))
  const needsLink = !!flow.options.account && provider?.kind !== 'api-key'
  function submit(event: FormEvent) {
    event.preventDefault()
    const input = field.current
    if (needsLink) return
    if (!provider || !input?.value.trim()) return input?.focus()
    const value = input.value
    input.value = ''
    // The key is already here. Do not open the page that makes another one.
    flow.connect({ ...provider, kind: 'api-key', how: 'key', keyPage: undefined })
    void flow.answer(value)
  }
  return <form method="post" autoComplete="off" className="grid min-w-0 gap-2" onSubmit={submit}>
    <label className="text-sm font-medium" htmlFor={keyId}>Or an API key</label>
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2">
      <Input id={keyId} ref={field} type="password" data-plan-first autoComplete="off" autoCapitalize="none" spellCheck={false}
        required maxLength={8192} placeholder="Paste key" className="h-10 min-w-0 text-base pointer-coarse:h-11"
        onPaste={event => {
          const input = event.currentTarget
          if (input.value && input.selectionStart === 0 && input.selectionEnd === input.value.length) manual.current = false
        }}
        onInput={event => {
          const text = event.currentTarget.value.trim()
          if (!text) manual.current = false
          if (!manual.current) select(suggestedCompany(text, choices))
        }}/>
      <div ref={containerRef} className="min-w-0">
        <Button type="button" variant="outline" {...triggerProps} aria-label={'Company: ' + (provider?.label ?? 'Choose company')}
          aria-haspopup="dialog" aria-controls={open ? panelId : undefined} onClick={() => setOpen(!open)}
          className="h-10 w-full min-w-0 justify-between px-2 pointer-coarse:h-11">
          <span className="truncate">{provider?.label ?? 'Company'}</span><ChevronDown aria-hidden/>
        </Button>
        <PopoverSurface open={open} triggerRef={triggerRef} panelRef={panelRef} id={panelId} role="dialog"
          aria-label="Company" align="end" side="below" contentKey={query}
          className={`grid w-72 max-h-[min(22rem,60dvh)] grid-rows-[auto_minmax(0,1fr)] gap-1 overflow-hidden rounded-xl border border-card-edge bg-popover p-2 text-foreground ${OVERLAY_SHADOW}`}>
          <Input ref={find} aria-label="Find company" placeholder="Find company" value={query} onChange={event => search(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }}/>
          <div className="overflow-y-auto">
            {visible.map(({ id, label }) => <Button key={id} type="button" variant="ghost" aria-pressed={company === id}
              className="h-auto min-h-11 w-full justify-start whitespace-normal text-left" onClick={() => {
                select(id)
                manual.current = true
                setOpen(false)
                triggerRef.current?.focus({ preventScroll: true })
              }}>
              <ProviderLogo provider={providerMark(id)} size={20}/>{label}</Button>)}
            {!visible.length && <p role="status" className="p-2 text-sm">No matches. Try another search.</p>}
          </div>
        </PopoverSurface>
      </div>
      <Button type="submit" className="h-10 pointer-coarse:h-11" disabled={!provider || !!needsLink}>Add</Button>
    </div>
    {provider && <div className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
      {provider.runs && <span>{provider.runs}</span>}
      {page && <a className="underline" href={page} target="_blank" rel="noreferrer">Get a {provider.label} key</a>}
      {(needsLink || provider.how === 'sign-in') && <Button type="button" variant="link" className={TOUCH + ' px-0'}
        onClick={() => flow.connect(provider)}>{needsLink ? 'Connect account' : 'Sign in to ' + provider.label}</Button>}
      {provider.note && <p className="w-full">{provider.note}</p>}
    </div>}
  </form>
}

function PlanChoices({ providers, flow, has, active }: {
  providers: ModelPlanProvider[]; flow: PlanSignInFlow; has: (id: string) => boolean; active: string | null
}) {
  const held = providers.filter(provider => provider.first), free = providers.filter(provider => !provider.first)
  const open = free.filter(({ off }) => !off), keys = open.filter(row => !subscription(row))
  const regions = open.filter(row => kimi(row.id)).sort((a, b) => site(a.id).localeCompare(site(b.id)))
  const plans = open.filter(row => subscription(row) && (!kimi(row.id) || (!kimi(active ?? '') && row === regions[0])))
  return <>
    {held.map(provider => <ul key={provider.id} className={LIST}><ConnectRow provider={provider} step={idleStep} flow={flow}/></ul>)}
    {!!plans.length && <div className="grid min-w-0 gap-1">
      <p aria-hidden className={TEXT + ' font-medium'}>Your subscription</p>
      <ul aria-label="Your subscription" className={CHOICES}>{plans.map(provider =>
        <PlanChoice key={provider.id} provider={provider} flow={flow}
          regions={kimi(provider.id) && regions.length > 1 ? regions : undefined}
          again={kimi(provider.id) ? regions.some(row => has(row.id)) : has(provider.id)}/>)}</ul>
    </div>}
    {/* Starting any other flow discards the uncontrolled field and its company together. */}
    {!!keys.length && <ApiKey key={active} choices={keys} flow={flow}/>}
    {[...new Set(free.flatMap(({ off }) => off ?? []))].map(label => <div key={label} className={TEXT + ' text-muted-foreground'}>
      <p>{label}</p>
      <ul aria-label={label} className="flex flex-wrap gap-x-4 gap-y-1">
        {free.filter(row => row.off === label).map(row => <li key={row.id} data-plan={row.id}>{row.label}</li>)}
      </ul>
    </div>)}
  </>
}

function ConnectRow({ provider, step, flow, other }: { provider: ModelPlanProvider; other?: ModelPlanProvider; step: PlanStep; flow: PlanSignInFlow }) {
  const active = step.at !== 'idle' && step.at !== 'connected'
  return <li data-plan={provider.id} data-active={active} data-step={step.at} tabIndex={-1} className={ROW}>
    <Mark provider={provider} connected={step.at === 'connected'}/>
    <div className="min-w-0">
      <h3 className="text-base font-semibold leading-6 text-foreground [overflow-wrap:anywhere]">{provider.label}</h3>
      <StepLine step={step} provider={provider}/>
      {step.at !== 'connected' && [provider.runs, provider.note].map(line => line && <p key={line} className={TEXT + ' text-muted-foreground'}>{line}</p>)}
    </div>
    <div className={'flex items-center justify-end gap-1.5' + (active ? below(step) : '')}>
      <RowActions step={step} provider={provider} flow={flow}/>
      {other && step.at === 'stopped' && step.fix === 'plan' && <Button type="button" variant="outline" className={PRESS}
        onClick={() => flow.connect(other)}>Try {site(other.id)}</Button>}
    </div>
    <StepBody step={step} provider={provider} flow={flow}/>
  </li>
}

/** `renew` is where its login can be renewed, when there is a reason to. */
function ConnectedRow({ provider, plan, plans, step, flow, apps, errand, onUse, renew }: {
  provider: ModelPlanProvider; plan: ModelPlan; plans: Plans; step: PlanStep; flow: PlanSignInFlow; apps?: PlanApps; errand?: PlanErrand; onUse: (planId: string) => void
  renew?: true | string
}) {
  // A named connection keeps its name. The rest go by the vendor's.
  const name = plan.displayName || provider.label, key = plan.kind === 'api-key'
  const works = !plan.unavailableReason, active = step.at !== 'idle' && step.at !== 'connected'
  const press = typeof renew === 'string' ? <Button asChild className={PRESS}>
      <a data-plan-first href={renew} target="_blank" rel="noreferrer" aria-label={'Reconnect ' + name}>Reconnect<ArrowUpRight aria-hidden/></a></Button>
    : active || renew ? <RowActions step={step} provider={provider} flow={flow} plan={plan}/>
    : works && errand?.use && <Button type="button" data-plan-first className={PRESS} onClick={() => onUse(plan.id)}>{errand.use}</Button>
  return <li data-plan={provider.id} data-connection={plan.id} data-active={active} data-step={step.at} tabIndex={-1} className={ROW}>
    <Mark provider={provider} connected={works || step.at === 'connected'}/>
    <div className="min-w-0">
      <h3 className="text-base font-semibold leading-6 text-foreground [overflow-wrap:anywhere]">{name}
        {plan.plan && !name.toLowerCase().includes(plan.plan.toLowerCase()) && <span className="font-normal text-muted-foreground"> {plan.plan}</span>}</h3>
      <StepLine step={step} provider={provider}>{plan.unavailableReason ?? (runs(plan.models ?? (plan.model ? [plan.model] : [])) || 'Connected')}</StepLine>
      {active && provider.note && <p className={TEXT + ' text-muted-foreground'}>{provider.note}</p>}
      {!!plan.limits?.length && works && <Left limits={plan.limits}/>}
    </div>
    <div className={'flex items-center justify-end gap-1.5' + (press ? below(step) : '')}>
      {press}
      {!active && plan.canRevoke && <ConfirmAction title={`Disconnect ${name}?`} consequence="Whatever uses it stops at its next step. You can connect it again."
        confirmLabel="Disconnect" trigger={<IconAction name="Disconnect" aria-label={'Disconnect ' + name} icon={<Unplug aria-hidden/>}/>}
        onConfirm={() => plans.revoke(plan.id)}/>}
    </div>
    <StepBody step={step} provider={provider} flow={flow} plan={plan}/>
    {apps && !key && <div className="col-span-full min-w-0 pl-[54px]"><Apps plan={plan} apps={apps}/></div>}
  </li>
}

const idleStep: PlanStep = { at: 'idle' }

/** One flow for the list. It belongs to the page: leaving the page stops the watch, not the sign-in. */
function usePlanFlow(plans: Plans, data: ModelPlansDocument, onConnected: (provider: string, planId?: string) => void) {
  const { personalSandbox } = data
  const href = personalSandbox?.connected === false ? personalSandbox.connectHref : undefined
  const consent = href && typeof window !== 'undefined' && URL.canParse(href, window.location.origin) ? new URL(href, window.location.origin) : null
  const options = {
    client: plans.signIn,
    async saveKey(provider: string, key: string, connection?: string) {
      const name = data.plans.find(({ id }) => id === connection)?.displayName ?? data.providers.find(item => item.id === provider)?.label ?? provider
      const result = await plans.connect(provider, name, key, undefined, connection)
      return result.succeeded ? null : result.message
    },
    ...(consent?.origin === (typeof window === 'undefined' ? '' : window.location.origin) && { account: {
      href: consent!.href, fields: personalSandbox?.connectFields,
      async ready(provider: PlanFlowProvider, signal: AbortSignal) {
        const now = await plans.read(signal)
        if (now.personalSandbox?.connected === false) return null
        // The page's own list learns it too, so the next press asks for nothing.
        plans.state.retry()
        return now.providers.find(item => item.id === provider.id) ?? provider
      },
    } }),
    onConnected(provider: string, planId?: string) { plans.state.retry(); onConnected(provider, planId) },
    ask: plans.windowAsk, creditHref: plans.creditHref,
  }
  const [flow] = useState(() => new PlanSignInFlow(options))
  flow.options = options
  useEffect(() => flow.attach(), [flow])
  const { provider, connection, how, step } = useSyncExternalStore(flow.subscribe, flow.get, flow.get)
  /** What is being connected says the way it is being connected. */
  const providers = data.providers.map(item => item.id === provider ? { ...item, how } : item)
  return { flow, active: provider, connection, step, providers }
}

export function PlanRows({ plans, data, apps, errand, adding, only, keepOrder }: {
  plans: Plans; data: ModelPlansDocument; apps?: PlanApps; errand?: PlanErrand
  /** Shows only what can be added. Whatever is added ends the errand. */
  adding?: boolean
  /** Shows only this saved plan, with Reconnect even while it works. */
  only?: string
  /** Leaves the choices in the order of `data.providers`. */
  keepOrder?: boolean
}) {
  const root = useRef<HTMLDivElement>(null)
  /** What is said while the errand ends and after it, or why it did not. */
  const [ending, setEnding] = useState<{ said: string; failed?: boolean }>()
  /** What was just connected, and the plans there were before it. */
  const [joined, setJoined] = useState<{ provider: string; planId?: string; before: ModelPlan[] }>()
  const ending_ = useRef(false)
  const { flow, active, connection, step, providers } = usePlanFlow(plans, data, (provider, planId) => setJoined({ provider, planId, before: data.plans }))
  const done = errand?.done, after = errand?.after ?? ''
  /** Another list on the page shows the plan and the person stays, so nothing of it is left here. */
  const handsOver = adding && errand?.after === undefined
  const end = useCallback(async (planId: string) => {
    if (!done || ending_.current) return
    ending_.current = true
    setEnding({ said: after })
    try {
      const said = await done(planId)
      // Unset, the page is leaving, and says so until it has.
      if (said || adding) setEnding(said ? { said } : undefined)
    } catch (error) { setEnding({ said: error instanceof Error && error.message ? error.message : 'That didn’t work.', failed: true }) }
    finally {
      ending_.current = false
      // The other list shows the plan from here on, so its row goes and focus stays with this one. A row handed over is gone
      // by now, and the next plan may be on its way.
      if (adding && !handsOver) {
        const held = document.activeElement === document.body || root.current?.contains(document.activeElement)
        flow.cancel()
        if (held) root.current?.focus({ preventScroll: true })
      }
    }
  }, [done, after, adding, handsOver, flow])
  // A plan that was just connected ends the wait by itself, once the list confirms it.
  // The list from before may hold another account at the same vendor, so only the next one can name the new plan.
  const read = joined && joined.before !== data.plans ? data.plans : [], theirs = read.filter(plan => plan.provider === joined?.provider)
  const joinedPlan = joined?.planId ? read.find(plan => plan.id === joined.planId)
    : theirs.find(plan => !joined?.before.some(({ id }) => id === plan.id)) ?? theirs[0]
  const fits = adding || !errand?.providers || (!!joined && errand.providers.includes(joined.provider))
  const joinedId = joinedPlan?.id
  // The list has the plan, so its sign-in is over and its row gives way before either is painted. In a dialog that only adds, `end` says when.
  useLayoutEffect(() => { if (joinedId && (!adding || handsOver)) flow.cancel() }, [joinedId, adding, handsOver, flow])
  useEffect(() => {
    if (!joinedId || !done || !fits) return
    // Long enough to see the plan connected before the page moves on.
    const timer = setTimeout(() => {
      setJoined(undefined)
      void end(joinedId)
    }, handsOver ? 0 : 900)
    return () => clearTimeout(timer)
  }, [joinedId, done, fits, handsOver, end])
  // A step can take away the button that had focus. Hand it to the row's next one, or back to the choice once it is over.
  const stepKey = [active, providers.find(({ id }) => id === active)?.how, step.at, step.at === 'waiting' && [step.blocked, step.back, step.field], joinedId].join()
  const last = useRef<{ active: string | null; connection?: string }>({ active: null })
  useEffect(() => {
    const now = active ? { active, connection } : last.current, started = !!active && active !== last.current.active
    last.current = { active, connection }
    if (!now.active) return
    const find = (which: string) => root.current?.querySelector<HTMLElement>(which), plan = `[data-plan="${CSS.escape(now.active)}"]`
    const saved = now.connection ?? (adding ? undefined : joinedId)
    const row = (saved && find(`[data-connection="${CSS.escape(saved)}"]`)) || find(plan + '[data-active=true]') || find(plan) || (kimi(now.active) ? find('[data-plan="kimi-code-global"]') : find('[aria-label^="Company: "]')?.closest('form'))
    // The choice may be far below the row it became.
    if (started) row?.scrollIntoView({ block: 'nearest' })
    if (document.activeElement === document.body) (row?.querySelector<HTMLElement>('[data-plan-first]') ?? row ?? root.current)?.focus({ preventScroll: true })
  }, [stepKey, active, connection, joinedId, adding])

  /** The step of a saved plan's row, or of the vendor's own while a new one is connected. */
  const stepOf = (id: string, planId?: string) => active === id && connection === planId ? step : idleStep
  /** Whether the person has this one. A plan that stopped and can't be renewed is connected anew. */
  const has = (id: string) => data.plans.some(plan => plan.provider === id && !(plan.unavailableReason && !plan.reconnect))
  const isWanted = (id: string) => !!errand?.providers?.includes(id)
  // Another list on the page shows what is connected when this one only adds. What waits for a plan that stopped waits for
  // that very one, so it is renewed here too.
  const connected = data.plans.filter(plan => only ? plan.id === only
    : !adding || plan.id === connection || (isWanted(plan.provider) && !!plan.unavailableReason && !!plan.reconnect))
  const vendors = only ? [] : providers
  const asked = vendors.filter(({ id }) => isWanted(id) && !(adding ? connected.some(plan => plan.provider === id) : has(id)))
  // What is being connected is the last row, until the list has the plan there. A login is renewed in its plan's own row.
  const going = connection ? undefined : vendors.find(provider => provider.id === active && !asked.includes(provider))
  const narrowed = !!asked.length || connected.some(plan => isWanted(plan.provider))
  const shown = narrowed ? connected.filter(plan => isWanted(plan.provider)) : connected, folded = connected.filter(plan => !shown.includes(plan))
  // One they have already can be added once more. Beside the list of what is connected, only where it is another account.
  const addable = vendors.filter(provider => provider !== going && !asked.includes(provider) &&
    (has(provider.id) ? !provider.first && (adding || (provider.kind !== 'api-key' && provider.how === 'sign-in')) : !isWanted(provider.id)))
  const choices = keepOrder ? addable : addable.sort((one, other) => rank(one) - rank(other))
  const rowOf = (plan: ModelPlan) => <ConnectedRow key={plan.id} plan={plan} plans={plans} step={stepOf(plan.provider, plan.id)} flow={flow} apps={apps}
    // A plan whose vendor left the list is still the person's to see and disconnect.
    provider={providers.find(({ id }) => id === plan.provider) ?? { id: plan.provider, label: plan.displayName, kind: plan.kind }}
    // Shown alone, a plan that works can be renewed too, once: that is what its row was opened for.
    renew={plan.unavailableReason || (only && !joinedId) ? plan.reconnect : undefined}
    errand={errand && (!errand.providers || isWanted(plan.provider)) ? errand : undefined} onUse={id => void end(id)}/>
  const other = active && kimi(active) ? vendors.find(row => kimi(row.id) && row.id !== active && row.how === 'sign-in' && !row.first && !row.off) : undefined
  const connect = !!choices.length && <PlanChoices providers={choices} active={active} flow={flow} has={has}/>
  // The line for a screen reader stands inside this box. Measured against the page, it made a phone scroll the whole screen.
  return <TooltipProvider><div ref={root} tabIndex={-1} className="@container/plans relative grid min-w-0 gap-3 outline-none">
    {(errand?.said || errand?.note) && <div role="note" className="grid gap-0.5">
      {errand.said && <p className="text-base leading-6 text-foreground [overflow-wrap:anywhere]">{errand.said}</p>}
      {errand.note && <p className={TEXT + ' text-muted-foreground'}>{errand.note}</p>}
    </div>}
    <p role="status" className={ending && !ending.failed && !handsOver ? 'text-sm text-foreground' : 'sr-only'}>
      {ending && !ending.failed ? ending.said : joinedPlan ? joinedPlan.displayName + ' is connected.' : ''}</p>
    {ending?.failed && <p role="alert" className="text-sm text-[color:var(--surface-danger-text)]">{ending.said}</p>}
    {(!!shown.length || !!asked.length || going) && <ul aria-label="Your plans" className={LIST}>
      {asked.map(provider => <ConnectRow key={provider.id} provider={provider} other={other} step={stepOf(provider.id)} flow={flow}/>)}
      {shown.map(rowOf)}
      {going && <ConnectRow key={going.id} provider={going} other={other} step={step} flow={flow}/>}
    </ul>}
    {!narrowed && connect}
    {narrowed && !!(folded.length + choices.length) && <Fold label="Other plans">
      {!!folded.length && <ul aria-label="Other plans" className={LIST}>{folded.map(rowOf)}</ul>}
      {connect}
    </Fold>}
  </div></TooltipProvider>
}

function Fold({ label, children }: { label: string; children: ReactNode }) {
  return <Collapsible>
    <CollapsibleTrigger asChild>
      <Button type="button" variant="ghost" className={TOUCH + ' group -ml-4 px-4 text-muted-foreground'}>
        <Plus aria-hidden className="transition-transform group-data-[state=open]:rotate-45 motion-reduce:transition-none"/>{label}</Button>
    </CollapsibleTrigger>
    <CollapsibleContent><div className="grid min-w-0 gap-3 pt-1">{children}</div></CollapsibleContent>
  </Collapsible>
}

export function PlanRowsLoading() {
  return <div role="status" aria-label="Loading your plans" className="@container/plans"><div className={CHOICES}>
    {[0, 1, 2, 3, 4, 5].map(tile => <Skeleton key={tile} className="h-12 rounded-lg"/>)}
  </div></div>
}
