/**
 * The small window of a sign-in, from the press until the vendor's page is in it.
 *
 * A phone can stop the page behind a window, and even end it. So the window asks the server itself when that page says
 * nothing: `planWindow` runs in there from its own source text, in a document that lives as long as the window does.
 * It may use only its arguments and what every browser has, never something from this module.
 *
 * The window has no address, so no link can open it: a sign-in starts only from a press in the app.
 */

import type { PlanSignIn } from './plan-sign-in'

export interface PlanWindowSetup {
  /** The one line to begin with. Alone, it is all the window does. */
  words: string
  look: { lang: string; scheme: string; background: string; color: string; fontFamily: string; radius: string }
  signIn?: {
    provider: string
    connection?: string
    /** "Claude" */
    vendor: string
    /** What the person has to bring back from the vendor's page. Said before that page is ready, it costs no time. */
    bring?: string
    /** What stands where the button will be. */
    busy: string
    /** Milliseconds until it says that this takes long. */
    slowMs: number
    /** The sign-in routes, for a window that may ask by itself. */
    ask?: { url: string; init: { credentials?: RequestCredentials; mode?: RequestMode; headers?: Record<string, string> } }
    /** Where a person adds credit, and the sentence before it. */
    credit?: { href: string; said: string }
    /** The page of the app this began on. */
    back: string
  }
}

/** The page behind. Any of these may go unanswered. */
export interface PlanWindowPage {
  /** Calls back if the page is running. */
  awake(answer: () => void): void
  /** The window learned this from the server itself. */
  heard(signIn: PlanSignIn): void
  copied(): void
  retry(): void
  /** The window's own press was answered after the person gave it up. The page ends it, unless their next press goes on with it. */
  late(signIn: PlanSignIn): void
}

export interface PlanWindow {
  page?: PlanWindowPage
  /** What the page behind knows. The window goes on by it once, whoever says it first. */
  tell(signIn: PlanSignIn): void
  /** The page behind starts another sign-in in this window. */
  renew(): void
  /** The person gave up, or it is done. Nothing starts here any more, and the window closes. */
  end(): void
}

/** The address of a vendor's page, or null for anything a window must not be sent to. */
export function planPage(address: string | undefined): string | null {
  if (!address || !URL.canParse(address)) return null
  const url = new URL(address)
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  return url.protocol === 'https:' || (url.protocol === 'http:' && loopback) ? url.href : null
}

/** Whether a sign-in stopped for want of credit. An older server without a code for it says so in its sentence alone. */
export function needsCredit(problem: PlanSignIn['problem']): boolean {
  return problem?.next === 'credit' || problem?.code === 'CREDIT_EXHAUSTED' || /\b(?:add|enough|needs) credits?\b|\bfunded balance\b/i.test(problem?.said ?? '')
}

type Target = Window & { planWindow?: PlanWindow }

/** Runs the window. Only its arguments: see the top of this file. */
function planWindow(target: Window, { words, look, signIn: asks }: PlanWindowSetup, pageOf: typeof planPage, lacksCredit: typeof needsCredit): PlanWindow {
  type Button = { label: string; href?: string; press?: () => void }
  const doc = target.document
  /** Without news for this long, the window asks. The page behind asks more often. */
  const QUIET_MS = 3_500
  /** A repeat of the press is answered with the sign-in it started. After this long nobody is waiting for it. */
  const STARTS = 2, START_MS = 60_000
  let known: PlanSignIn | undefined, drawn = '', since = Date.now(), heardAt = since, starts = 0
  let asking: Promise<unknown> | undefined, offered = false, stopped = false, over = false
  /** The code the browser would not copy. */
  let uncopied = ''
  const ended = (item = known) => !!item && ['connected', 'failed', 'expired'].includes(item.state)
  const own: PlanWindow = { tell(next) { heardAt = Date.now(); take(next) }, renew, end }

  function draw(line: string, { code, busy, button }: { code?: string; busy?: string; button?: Button } = {}) {
    const now = JSON.stringify([line, code, busy, button])
    if (now === drawn) return
    drawn = now
    // Without it a phone lays the window out as wide as a desk and draws the words at half their size.
    const view = doc.createElement('meta')
    view.name = 'viewport'
    view.content = 'width=device-width, initial-scale=1'
    doc.head.replaceChildren(view)
    doc.title = line
    doc.documentElement.lang = look.lang
    doc.documentElement.style.colorScheme = look.scheme
    Object.assign(doc.body.style, {
      margin: '0', minHeight: '100vh', display: 'grid', placeContent: 'center', justifyItems: 'center', gap: '16px',
      padding: '24px', boxSizing: 'border-box', textAlign: 'center',
      background: look.background, color: look.color, fontFamily: look.fontFamily, fontSize: '17px', lineHeight: '1.5',
    })
    const said = doc.createElement('p')
    said.setAttribute('role', 'status')
    Object.assign(said.style, { margin: '0', maxWidth: '20em', textWrap: 'balance' })
    said.textContent = line
    const shown: HTMLElement[] = [said]
    if (code) {
      const text = doc.createElement('strong')
      text.textContent = code
      Object.assign(text.style, { fontFamily: 'ui-monospace, monospace', fontSize: '30px', letterSpacing: '.06em' })
      shown.push(text)
    }
    // One height for both, so the words above stay where they are while the person reads them.
    const slot = { display: 'grid', placeItems: 'center', minHeight: '44px', boxSizing: 'border-box' }
    if (busy) {
      const wait = doc.createElement('span')
      wait.textContent = busy
      Object.assign(wait.style, slot, { opacity: '.7' })
      shown.push(wait)
    }
    if (button) {
      const { label, href, press } = button, item = doc.createElement(href ? 'a' : 'button')
      if (href) Object.assign(item, { href, rel: 'noreferrer' })
      else Object.assign(item, { type: 'button' })
      item.textContent = label
      Object.assign(item.style, slot, { font: 'inherit', fontWeight: '500', border: '1px solid', cursor: 'pointer', textDecoration: 'none', padding: '0 20px',
        borderRadius: look.radius, color: href ? look.background : 'inherit', background: href ? look.color : 'transparent', borderColor: look.color })
      if (press) item.addEventListener('click', event => { event.preventDefault(); press() })
      shown.push(item)
    }
    doc.body.replaceChildren(...shown)
    if (button) shown[shown.length - 1]!.focus()
  }

  function opening() {
    if (asks?.bring) draw(asks.bring, { busy: asks.busy })
    else draw(asks?.busy ?? words)
  }

  function leave(href: string) {
    stopped = true
    target.location.replace(href)
  }

  /** What the server says now, from the page behind or from the window's own look. */
  function take(next: PlanSignIn) {
    if (stopped || !asks) return
    known = next
    const { state, open, problem } = next, { vendor, bring } = asks
    if (state === 'failed' || state === 'expired') {
      const said = problem?.said || (state === 'expired' ? 'That took too long, so the sign-in ran out.' : 'That sign-in didn’t work.'), plans = problem?.next === 'plan' && pageOf(problem.url)
      if (asks.credit && lacksCredit(problem)) return draw(asks.credit.said, { button: { label: 'Add credit', href: asks.credit.href } })
      return draw(said, { button: plans ? { label: 'See plans', href: plans } : { label: 'Try again', press: again } })
    }
    const href = state === 'waiting' ? pageOf(open?.url) : null
    if (!open || !href) return
    offered = true
    const label = 'Continue to ' + vendor, on = { label, href, press: () => leave(href) }, { code } = open
    if (!code) return open.wantsAnswer ? draw(bring ?? vendor + ' shows you a code. Copy it and come back here.', { button: on }) : leave(href)
    const wants = vendor + ' asks for this code after you sign in.', kept = () => { uncopied = code; draw('The code wasn’t copied. ' + wants, { code, button: on }) }
    if (uncopied === code) return kept()
    draw(wants, { code, button: { label: 'Copy code and continue', href, press() {
      const board = target.navigator.clipboard as Clipboard | undefined
      if (!board?.writeText) return kept()
      board.writeText(code).then(() => {
        try { own.page?.copied() } catch { /* the page behind is gone */ }
        leave(href)
      }, kept)
    } } })
  }

  function ask(method: string, path = '', body?: unknown) {
    const { url, init } = asks!.ask!
    return target.fetch(url + path, { ...init, method, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
      headers: { ...init.headers, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
    }).then(response => response.json().catch(() => null).then(answer => ({ ok: response.ok, status: response.status, answer })))
  }

  /** Takes an answer to the window's own question, and shows it to the page behind. */
  function heard(next: PlanSignIn) {
    take(next)
    try { own.page?.heard(next) } catch { /* the page behind is gone */ }
  }

  function start(): Promise<unknown> {
    starts++
    return ask('POST', '', { provider: asks!.provider, ...(asks!.connection ? { connection: asks!.connection } : {}) }).then(({ ok, status, answer }) => {
      const signIn = answer as PlanSignIn | null
      if (ok && signIn?.id) {
        if (over) return own.page?.late(signIn)
        // The page behind was faster, or it knows a newer one.
        if (!known) heard(signIn)
        return
      }
      const said: unknown = answer?.error?.message ?? answer?.error
      if (!known && (status < 500 || starts >= STARTS)) take({ id: '', provider: asks!.provider, state: 'failed', problem: { said: typeof said === 'string' ? said : 'That sign-in didn’t work.' } })
    }, () => {
      if (!known && starts >= STARTS) take({ id: '', provider: asks!.provider, state: 'failed', problem: { said: 'We couldn’t reach the server.' } })
    })
  }

  function read() {
    const { id } = known!
    return ask('GET', '/' + encodeURIComponent(id)).then(({ ok, status, answer }) => {
      if (known?.id !== id) return
      if (ok && answer?.id === id) return heard(answer)
      if (status !== 404 && status !== 410) return
      stopped = true
      draw('That sign-in is over.', { button: { label: 'Start again', href: asks!.back } })
    }).catch(() => undefined)
  }

  function beat() {
    if (stopped) return
    target.setTimeout(beat, 1_000)
    const now = Date.now()
    if (ended()) return
    if (!offered && now - since > asks!.slowMs) draw(asks!.vendor + ' is taking longer than usual.', { button: { label: 'Try again', press: again } })
    if (!asks!.ask || asking || now - heardAt < QUIET_MS) return
    // It starts only what the press in the app began and nobody has heard of: never one that was given up or has ended.
    if (!known && (starts >= STARTS || now - since > START_MS)) return
    heardAt = now
    asking = (known ? read() : start()).finally(() => { asking = undefined })
  }

  function renew() {
    known = undefined
    since = Date.now()
    // The page behind ends the one before first.
    heardAt = since + 5_000
    starts = 0
    offered = false
    opening()
  }

  /** The person pressed "Try again" here. The page behind does it, if it is running. */
  function again() {
    const before = known && !ended() ? known.id : '', { page } = own
    let answered = false
    renew()
    if (asks!.ask) starts = STARTS
    const byItself = () => {
      if (answered) return
      answered = true
      if (!asks!.ask) return
      const end = before ? ask('DELETE', '/' + encodeURIComponent(before)).catch(() => undefined) : Promise.resolve()
      asking = end.then(() => { starts = 0; return start() }).finally(() => { asking = undefined })
    }
    target.setTimeout(byItself, 600)
    try { page?.awake(() => { if (!answered) { answered = true; page.retry() } }) } catch { byItself() }
  }

  function end() {
    over = stopped = true
    // An answer still on its way may name a sign-in that has to end too.
    if (asking && !known) void asking.finally(() => target.close())
    else target.close()
  }

  if (!asks) draw(words)
  else { opening(); target.setTimeout(beat, 1_000) }
  return own
}

/** Fills a window that was opened inside a press and still belongs to the app. False when the browser keeps us out of it. */
export function runPlanWindow(target: Window, setup: PlanWindowSetup, page?: PlanWindowPage): boolean {
  try {
    const opened = target as Target, script = target.document.createElement('script')
    // `__name` is what some bundlers write around a function.
    script.textContent = `(()=>{const __name=f=>f;window.planWindow=(${planWindow})(window,${JSON.stringify(setup)},${planPage},${needsCredit})})()`
    target.document.head.append(script)
    // A content policy can refuse the script. The page behind runs it then, for as long as it runs itself.
    opened.planWindow ??= planWindow(target, setup, planPage, needsCredit)
    opened.planWindow.page = page
    return true
  } catch { return false }
}

/** The window as long as it holds our own words. A vendor's page cuts it off, or belongs to somebody else. */
export function planWindowOf(target: Window | null | undefined): PlanWindow | undefined {
  try { return target && !target.closed ? (target as Target).planWindow : undefined } catch { return undefined }
}
