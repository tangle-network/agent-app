/**
 * One person's sign-in to a vendor's plan, from the press to the connected row.
 *
 * The window opens inside the press, because a browser blocks one opened later.
 * The vendor's address comes from the server some seconds after, so the window
 * first holds one short line in the app's own colours.
 *
 * Nothing here trusts `window.closed`. Claude's and Tangle's sign-in pages send
 * `Cross-Origin-Opener-Policy: same-origin`, which cuts our handle the moment
 * they load, and a cut handle reads as closed while the window is still open.
 * So the row never says a window was closed. It says the sign-in is not
 * finished, and only once the person has been back on this page for a while.
 *
 * An answer or a key is sent once and kept nowhere: not in state, a log or an
 * error. The code a vendor asks the person to type is on screen by design.
 */

export type PlanSignInState = 'opening' | 'waiting' | 'checking' | 'connected' | 'failed' | 'expired'

/** What the one button after a problem does: start over, open the vendor again, bring the code again, or get a plan. */
export type PlanSignInNext = 'again' | 'open' | 'answer' | 'plan'

/** A vendor's own sign-in, which the server runs in a small sandbox made for that person. */
export interface PlanSignIn {
  id: string
  provider: string
  state: PlanSignInState
  open?: { url: string; code?: string; wantsAnswer?: boolean }
  connection?: { id: string }
  /** `label` names the link to `url` where it does not sell the vendor's plan, such as "Add credit". */
  problem?: { said: string; next?: PlanSignInNext; url?: string; label?: string }
  expiresAt?: string
}

/** The server refused a step. The message is its sentence, written for the person. */
export class PlanSignInError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'PlanSignInError'
  }
}

export interface PlanSignInClient {
  /** Answers the sign-in already open for this person and vendor, when there is one. With `connection` it renews that saved
   *  plan's login instead of adding another account. */
  start(provider: string, signal: AbortSignal, connection?: string): Promise<PlanSignIn>
  read(id: string, signal: AbortSignal): Promise<PlanSignIn>
  answer(id: string, text: string): Promise<PlanSignIn>
  cancel(id: string): Promise<void>
}

/** `check` asks the server again after the connection to it was lost. */
type PlanFix = PlanSignInNext | 'check'

export type PlanStep =
  | { at: 'idle' }
  /** The app's own consent is open in the window. */
  | { at: 'account'; blocked?: string; back?: boolean }
  /** `slow` once it takes longer than usual: the person can start it again. */
  | { at: 'opening'; slow?: boolean }
  | {
    at: 'waiting'
    code?: string
    copied?: boolean
    wantsAnswer?: boolean
    /** There is a page to open again. A vendor that only takes a key may have none. */
    opens?: boolean
    /** The browser refused the window: the address, for a link the person presses. */
    blocked?: string
    /** The person is back here and the sign-in is not finished. */
    back?: boolean
    /** The browser refused the clipboard, so the person pastes into a field. */
    field?: boolean
    /** What a press on "Paste and finish" found instead of a code. */
    note?: string
  }
  | { at: 'checking' }
  | { at: 'connected' }
  | { at: 'stopped'; said: string; fix: PlanFix; url?: string; label?: string }

/** `connection` is the saved plan whose login is being renewed. `how` is the way taken, where the vendor has two. */
interface PlanFlowSnapshot { provider: string | null; connection?: string; how?: PlanFlowProvider['how']; step: PlanStep }

export interface PlanFlowProvider { id: string; label: string; kind?: 'subscription' | 'api-key'; how?: 'sign-in' | 'key'; keyPage?: string }

/** With fields the window posts them, so the person skips a page whose only button does the same. */
interface PlanConsent { href: string; fields?: Record<string, string> }

export interface PlanFlowOptions {
  client: PlanSignInClient
  /** Saves a key the person copied from the vendor. Resolves with the refusal's sentence, or null once it is saved. */
  saveKey: (provider: string, key: string, connection?: string) => Promise<string | null>
  /**
   * The app's own consent, when it has to come first. `ready` answers null until it is done, then the plan as the server
   * lists it for this account: how it connects can depend on who asks.
   */
  account?: PlanConsent & { ready: (provider: PlanFlowProvider, signal: AbortSignal) => Promise<PlanFlowProvider | null> }
  onConnected: (provider: string, planId?: string) => void
}

const WINDOW = { width: 520, height: 740 }
const CHANNEL = 'tangle-plan-window'
const POLL_MS = 1_500
/** The consent's last page says when it is there. This is for a browser that cannot hear it. */
const CONSENT_MS = 4_000
/** Long enough to read one line and a code before the vendor's page takes its place. */
const READ_MS = 1_400
/** A vendor's page can close some seconds before its command line has the login. */
const BACK_MS = 6_000
const LOST_AFTER = 5
/** A person who sees nothing move for longer than this closes the window. */
const SLOW_MS = 15_000
/** A read of a sign-in that is opening answers at once. One that hangs must not hold up the next. */
const OPENING_READ_MS = 10_000
/** The server may work inside any other request, so it gets longer than its own limits. */
const REQUEST_MS = 45_000
/** How long a new sign-in waits for the one before it to end. */
const CANCEL_MS = 5_000

const TIMED_OUT = 'That took too long, so the sign-in ran out.'
/** The server no longer has it: it ended, or another page started one for the same vendor. */
const OVER = 'That sign-in is over.'
const LOST = 'We lost touch with the sign-in.'
const UNREACHED = 'We couldn’t reach the server.'

const idle: PlanFlowSnapshot = { provider: null, step: { at: 'idle' } }

interface Run {
  provider: PlanFlowProvider
  connection?: string
  controller: AbortController
  window: Window | null
  /** Settles once: with the code to copy, or rejected when there is none. */
  code: { copied: Promise<boolean>; give: (code: string) => void; none: () => void }
  signIn?: PlanSignIn
  /** The address the window was sent to. */
  sentTo?: string
  /** Odd while an answer is on its way. A reply asked for before or during one is out of date. */
  turn: number
  /** The code is being copied and the window sent on. The row waits for the outcome. */
  sending?: boolean
  slow?: boolean
  following?: boolean
  /** The problem already on the row, so a later reply repeating it does not undo what the person did next. */
  told?: string
  /** This browser refused the clipboard once, so the person pastes into the field each time. */
  field?: boolean
  left: boolean
  returnedAt?: number
  /** The app's consent was in the window, which cut our handle to it. Its last page listens for where to go. */
  consented?: boolean
}

const ended = (signIn: PlanSignIn) => ['connected', 'failed', 'expired'].includes(signIn.state)
const gone = (error: unknown) => error instanceof PlanSignInError && (error.status === 404 || error.status === 410)

/** The address of a vendor's page, or null for anything a window must not be sent to. */
function planPage(address: string | undefined): string | null {
  if (!address || !URL.canParse(address)) return null
  const url = new URL(address)
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  return url.protocol === 'https:' || (url.protocol === 'http:' && loopback) ? url.href : null
}

/** Opens the small window. Only inside a press. Null when the browser refused it. */
function openWindow(words: string): Window | null {
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - WINDOW.width) / 2))
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - WINDOW.height) / 2))
  const opened = window.open('about:blank', '_blank', `popup=yes,width=${WINDOW.width},height=${WINDOW.height},left=${left},top=${top}`)
  if (!opened) return null
  try { opened.opener = null } catch { /* the vendor's page gets no way back to this one either way */ }
  hold(opened, words)
  return opened
}

/** One line in the app's colours while the window is still ours, and a button when there is something to press. The vendor's page replaces it. */
function hold(target: Window | null, words: string, code?: string, again?: () => void) {
  if (!target) return
  try {
    const page = target.document
    const look = getComputedStyle(document.body)
    const root = getComputedStyle(document.documentElement)
    const solid = [look.backgroundColor, root.backgroundColor].find(colour => colour && !/^(?:transparent|rgba\(.*, 0\))$/.test(colour))
    // Without it a phone lays the window out as wide as a desk and draws the words at half their size.
    const view = page.createElement('meta')
    view.name = 'viewport'
    view.content = 'width=device-width, initial-scale=1'
    page.head.replaceChildren(view)
    page.title = words
    page.documentElement.lang = document.documentElement.lang || 'en'
    page.documentElement.style.colorScheme = root.colorScheme
    Object.assign(page.body.style, {
      margin: '0', minHeight: '100vh', display: 'grid', placeContent: 'center', justifyItems: 'center', gap: '16px',
      padding: '24px', boxSizing: 'border-box', textAlign: 'center',
      background: solid ?? 'Canvas', color: look.color || 'CanvasText', fontFamily: look.fontFamily, fontSize: '17px', lineHeight: '1.5',
    })
    const line = page.createElement('p')
    line.setAttribute('role', 'status')
    line.style.margin = '0'
    line.textContent = words
    const shown: HTMLElement[] = [line]
    if (code) {
      const text = page.createElement('strong')
      text.textContent = code
      Object.assign(text.style, { fontFamily: 'ui-monospace, monospace', fontSize: '30px', letterSpacing: '.06em' })
      shown.push(text)
    }
    if (again) {
      const button = page.createElement('button')
      button.type = 'button'
      button.textContent = 'Try again'
      Object.assign(button.style, { font: 'inherit', color: 'inherit', background: 'transparent', border: '1px solid', cursor: 'pointer',
        borderRadius: root.getPropertyValue('--radius-md') || '10px', minHeight: '44px', padding: '0 20px' })
      button.addEventListener('click', again)
      shown.push(button)
    }
    page.body.replaceChildren(...shown)
  } catch { /* the vendor's page is already there */ }
}

/** The consent as a link, for a browser that refused the window. */
function consentLink({ href, fields }: PlanConsent) {
  const url = new URL(href)
  for (const [name, value] of Object.entries(fields ?? {})) url.searchParams.set(name, value)
  return url.href
}

/** Sends a window that still holds our own line to the app's consent. */
function askConsent(target: Window, { href, fields }: PlanConsent) {
  if (!fields) return target.location.replace(href)
  const page = target.document, form = page.createElement('form')
  form.method = 'post'
  form.action = href
  for (const [name, value] of Object.entries(fields)) {
    const field = page.createElement('input')
    Object.assign(field, { type: 'hidden', name, value })
    form.append(field)
  }
  page.body.append(form)
  form.submit()
}

const pause = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  if (signal.aborted) return resolve()
  const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
  const timer = setTimeout(done, ms)
  signal.addEventListener('abort', done)
})

/**
 * Starts a copy inside the press, for a code that arrives later. Safari and
 * Firefox let a page write the clipboard only in answer to a press, and take a
 * promise for the text. Rejecting the promise leaves the clipboard as it was.
 */
function copyLater(): Run['code'] {
  let give!: (code: string) => void, none!: () => void
  const text = new Promise<Blob>((resolve, reject) => {
    give = code => resolve(new Blob([code], { type: 'text/plain' }))
    none = () => reject(new Error('This vendor needs no code.'))
  })
  text.catch(() => undefined)
  let copied = Promise.resolve(false)
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write)
      copied = navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })]).then(() => true, () => false)
  } catch { /* the window or the row's own button copies it instead */ }
  return { copied, give, none }
}

/** Copies from one document. The one in front may, the one behind it may not. */
async function copyFrom(target: Window | null, code: string): Promise<boolean> {
  try {
    if (!target?.navigator.clipboard?.writeText) return false
    await target.navigator.clipboard.writeText(code)
    return true
  } catch { return false }
}

const codeLine = (copied: boolean) => copied ? 'Code copied. Paste it on the next page.' : 'Type this code on the next page.'

/** What the page behind tells a window it cannot reach: where to go and the code to copy, that it takes long, or that it is not needed. */
interface WindowNews { go?: string; code?: string; slow?: string; over?: true }

const openingWords = ({ label }: PlanFlowProvider) => `Opening ${label}…`
const within = (ms: number, signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(ms)])
const refusal = (error: unknown) => error instanceof PlanSignInError && error.message ? error.message : UNREACHED

/**
 * Runs one sign-in at a time. `connect`, `openAgain` and `paste` must be called
 * inside a press: each opens a window or uses the clipboard before it waits.
 */
export class PlanSignInFlow {
  private snapshot = idle
  private readonly listeners = new Set<() => void>()
  private run: Run | null = null
  private wake: (() => void) | null = null

  constructor(public options: PlanFlowOptions) {}

  readonly get = () => this.snapshot
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Listens for the person leaving this page and coming back. Returns the stop, which also ends the run on screen. */
  readonly attach = () => {
    const left = () => { if (this.run) { this.run.left = true; this.run.returnedAt = undefined } }
    const back = () => {
      if (document.visibilityState === 'hidden') return left()
      if (this.run?.left && this.run.returnedAt === undefined) this.run.returnedAt = Date.now()
      this.wake?.()
    }
    window.addEventListener('blur', left)
    window.addEventListener('focus', back)
    document.addEventListener('visibilitychange', back)
    return () => {
      window.removeEventListener('blur', left)
      window.removeEventListener('focus', back)
      document.removeEventListener('visibilitychange', back)
      // The person may still be signing in at the vendor. Their next press answers with the same sign-in.
      this.leave()
    }
  }

  readonly connect = (provider: PlanFlowProvider, connection?: string) => {
    this.end()
    // The linked account holds plans. An API key is kept elsewhere, so it waits for no consent.
    const account = provider.kind === 'api-key' ? undefined : this.options.account, signsIn = provider.how === 'sign-in'
    const run: Run = {
      provider, connection, controller: new AbortController(), window: null, turn: 0, left: false,
      code: signsIn || account ? copyLater() : { copied: Promise.resolve(false), give() {}, none() {} },
    }
    this.run = run
    if (signsIn || account || planPage(provider.keyPage)) run.window = openWindow(account ? 'One moment…' : openingWords(provider))
    if (!account) return this.begin(run)
    if (run.window) askConsent(run.window, account)
    this.show(run, { at: 'account', ...(!run.window && { blocked: consentLink(account) }) })
    void this.afterConsent(run, account)
  }

  /** The vendor's sign-in, or its page for a key. */
  private begin(run: Run) {
    if (run.provider.how === 'sign-in') {
      this.show(run, { at: 'opening' })
      return void this.start(run)
    }
    run.code.none()
    const page = planPage(run.provider.keyPage)
    if (page && run.window) run.window.location.replace(page)
    else this.tellWindow(run, page ? { go: page } : { over: true })
    this.show(run, { at: 'waiting', wantsAnswer: true, opens: !!page, ...(page && !run.window && !run.consented && { blocked: page }) })
  }

  /** Ends a sign-in that does not open and starts a new one in the same window: a press in there cannot open another. */
  readonly retry = () => {
    const run = this.run
    // Once the vendor's page is known, the window goes there.
    if (!run?.slow || run.sentTo) return
    const { provider, connection, consented, code, left, signIn } = run, words = openingWords(provider)
    const held = consented || (run.window && !run.window.closed) ? run.window : openWindow(words)
    run.controller.abort()
    const next: Run = { provider, connection, consented, code, left, window: held, controller: new AbortController(), turn: 0 }
    this.run = next
    hold(held, words)
    this.show(next, { at: 'opening' })
    void this.start(next, signIn)
  }

  /** The vendor's page again, with its code copied again. */
  readonly openAgain = () => {
    const run = this.run, open = run?.signIn?.open
    const page = planPage(open?.url ?? run?.provider.keyPage)
    if (!run || !page) return
    const copying = open?.code ? copyFrom(window, open.code) : null
    const opened = openWindow(openingWords(run.provider))
    run.left = false
    run.returnedAt = undefined
    if (opened) { run.window = opened; opened.location.replace(page) }
    if (this.snapshot.step.at === 'stopped') this.show(run, this.waiting(run, false))
    this.patch(run, { back: false, blocked: opened ? undefined : page })
    void copying?.then(copied => { if (copied) this.patch(run, { copied }) })
  }

  /** The code, from the row's own button. */
  readonly copyCode = async () => {
    const run = this.run, code = run?.signIn?.open?.code
    if (run && code && await copyFrom(window, code)) this.patch(run, { copied: true })
  }

  /** Reads what the person copied at the vendor. A browser that refuses gets a field instead. */
  readonly paste = async () => {
    const run = this.run
    if (!run) return
    const field = () => {
      run.field = true
      this.show(run, { ...this.waiting(run, false), field: true })
    }
    if (!navigator.clipboard?.readText) return field()
    let text: string
    try { text = (await navigator.clipboard.readText()).trim() } catch { return field() }
    if (this.run !== run) return
    if (!text || text === run.signIn?.open?.code)
      return this.show(run, { ...this.waiting(run, false), note: 'Nothing is copied yet. Copy it there first.' })
    await this.answer(text)
  }

  readonly answer = async (text: string) => {
    const run = this.run
    if (!run || !text.trim()) return
    run.turn++
    run.told = undefined
    this.show(run, { at: 'checking' })
    try {
      if (run.provider.how !== 'sign-in') {
        const refused = await this.options.saveKey(run.provider.id, text.trim(), run.connection)
        if (this.run !== run) return
        if (refused === null) this.finish(run)
        else this.askAgain(run, refused)
        return
      }
      if (!run.signIn) return
      const next = await this.options.client.answer(run.signIn.id, text.trim())
      if (this.run === run) this.apply(run, next)
    } catch (error) {
      if (gone(error)) this.show(run, { at: 'stopped', said: OVER, fix: 'again' })
      else this.askAgain(run, refusal(error))
    } finally {
      run.turn++
      // An answer the vendor refused can have ended the watch. A second one starts it again.
      void this.follow(run)
    }
  }

  /** What the person brought was not it, such as part of the code. The sign-in still waits for the right one. */
  private askAgain(run: Run, said: string) {
    this.show(run, run.field ? { ...this.waiting(run, false), field: true, note: said } : { at: 'stopped', said, fix: 'answer' })
  }

  /** The person gave up. The server stops the vendor's command too. */
  readonly cancel = () => this.end()

  /** The one button after a problem. */
  readonly fix = () => {
    const run = this.run, { step } = this.snapshot
    if (!run || step.at !== 'stopped') return
    if (step.fix === 'answer') return void this.paste()
    if (step.fix === 'open' && run.signIn && !ended(run.signIn)) return this.openAgain()
    if (step.fix !== 'check') return this.again()
    this.show(run, { at: 'checking' })
    void this.follow(run)
  }

  /** The same press once more, from the start. */
  readonly again = () => { if (this.run) this.connect(this.run.provider, this.run.connection) }

  private show(run: Run, step: PlanStep) {
    if (this.run !== run) return
    this.snapshot = { provider: run.provider.id, connection: run.connection, how: run.provider.how, step }
    for (const listener of this.listeners) listener()
  }

  /** Changes a row that is waiting. Any other step has moved on. */
  private patch(run: Run, change: Partial<Extract<PlanStep, { at: 'waiting' }>>) {
    const { step } = this.snapshot
    if (this.run === run && (step.at === 'waiting' || step.at === 'account')) this.show(run, { ...step, ...change } as PlanStep)
  }

  private waiting(run: Run, copied: boolean): Extract<PlanStep, { at: 'waiting' }> {
    const open = run.signIn?.open
    return open ? { at: 'waiting', opens: true, code: open.code, wantsAnswer: open.wantsAnswer, copied }
      : { at: 'waiting', opens: !!planPage(run.provider.keyPage), wantsAnswer: true }
  }

  /** Stops following without telling the server. */
  private leave() {
    const run = this.run
    if (!run) return
    this.run = null
    run.controller.abort()
    run.code.none()
    this.snapshot = idle
    for (const listener of this.listeners) listener()
  }

  private end() {
    const run = this.run
    if (!run) return
    const { signIn } = run
    this.leave()
    closeWindow(run)
    if (signIn && !ended(signIn)) void this.options.client.cancel(signIn.id).catch(() => undefined)
  }

  private async afterConsent(run: Run, account: NonNullable<PlanFlowOptions['account']>) {
    const { signal } = run.controller
    const heard = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL)
    if (heard) heard.onmessage = () => this.wake?.()
    signal.addEventListener('abort', () => heard?.close(), { once: true })
    while (!signal.aborted) {
      await this.tick(run, CONSENT_MS)
      if (signal.aborted) return
      const provider = await account.ready(run.provider, signal).catch(() => null)
      if (signal.aborted) return
      if (provider) {
        run.provider = provider
        run.window = null
        run.consented = true
        heard?.close()
        return this.begin(run)
      }
      this.noticeReturn(run)
    }
  }

  /** `before` is one that did not open. While it is there, the server answers with it again. */
  private async start(run: Run, before?: PlanSignIn) {
    const { signal } = run.controller
    void pause(SLOW_MS, signal).then(() => this.saySlow(run))
    try {
      if (before && !ended(before)) {
        await Promise.race([this.options.client.cancel(before.id).catch(() => undefined), pause(CANCEL_MS, signal)])
        if (signal.aborted) return
      }
      const signIn = await this.options.client.start(run.provider.id, within(REQUEST_MS, signal), run.connection)
      if (signal.aborted) {
        // Cancelled while the server was starting it. A new try for the same plan is answered with this very one, so it stays.
        const now = this.run
        if (now?.provider.id !== run.provider.id || now.connection !== run.connection) void this.options.client.cancel(signIn.id).catch(() => undefined)
        return
      }
      this.apply(run, signIn)
      await this.follow(run)
    } catch (error) {
      if (signal.aborted) return
      closeWindow(run)
      this.tellWindow(run, { over: true })
      this.show(run, { at: 'stopped', said: refusal(error), fix: 'again' })
    }
  }

  /** Still opening: the row and the window both say so, and a press in either starts it again. */
  private saySlow(run: Run) {
    if (this.run !== run || run.sending || this.snapshot.step.at !== 'opening') return
    run.slow = true
    this.show(run, { at: 'opening', slow: true })
    const words = `${run.provider.label} is taking longer than usual.`
    hold(run.window, words, undefined, this.retry)
    this.tellWindow(run, { slow: words })
  }

  /** Waits for the next look, or for the person to come back. */
  private async tick(run: Run, ms = POLL_MS) {
    const waking = new AbortController(), wake = () => waking.abort()
    this.wake = wake
    await pause(ms, AbortSignal.any([run.controller.signal, waking.signal]))
    // A run that ended must not take the next one's.
    if (this.wake === wake) this.wake = null
  }

  /** Reads the sign-in until it ends. One watch for each run, whoever asks. */
  private async follow(run: Run) {
    if (run.following) return
    run.following = true
    try { await this.watch(run) } finally { run.following = false }
  }

  private async watch(run: Run) {
    const { signal } = run.controller
    let misses = 0
    while (!signal.aborted && run.signIn && !ended(run.signIn)) {
      await this.tick(run)
      if (signal.aborted) return
      const { turn } = run
      try {
        const next = await this.options.client.read(run.signIn.id, within(run.signIn.state === 'opening' ? OPENING_READ_MS : REQUEST_MS, signal))
        misses = 0
        if (turn !== run.turn || turn % 2) continue
        this.apply(run, next)
        this.noticeReturn(run)
      } catch (error) {
        if (signal.aborted) return
        if (gone(error)) {
          run.signIn = { ...run.signIn, state: 'expired' }
          this.show(run, { at: 'stopped', said: OVER, fix: 'again' })
        } else if (++misses >= LOST_AFTER) {
          this.show(run, { at: 'stopped', said: LOST, fix: 'check' })
          return
        }
      }
    }
  }

  private noticeReturn(run: Run) {
    if (run.returnedAt !== undefined && Date.now() - run.returnedAt >= BACK_MS && document.hasFocus()) this.patch(run, { back: true })
  }

  private apply(run: Run, signIn: PlanSignIn) {
    if (this.run !== run) return
    const before = run.signIn
    run.signIn = signIn
    const { state, open, problem } = signIn
    if (state === 'connected') return this.finish(run)
    if (state === 'failed' || state === 'expired') {
      closeWindow(run)
      this.show(run, { at: 'stopped', said: problem?.said || (state === 'expired' ? TIMED_OUT : 'That sign-in didn’t work.'),
        fix: problem?.next ?? 'again', url: planPage(problem?.url) ?? undefined, label: problem?.label })
      return
    }
    // The vendor refused something and still waits, such as for the right code. Said once: the person may be past it.
    if (problem && run.told !== problem.said) {
      run.told = problem.said
      if (problem.next === 'answer') return this.askAgain(run, problem.said)
      return this.show(run, { at: 'stopped', said: problem.said, fix: problem.next ?? 'open', url: planPage(problem.url) ?? undefined, label: problem.label })
    }
    if (problem || run.sending) return
    run.told = undefined
    if (state === 'checking') return this.show(run, { at: 'checking' })
    if (state !== 'waiting' || !open) return this.show(run, { at: 'opening', slow: run.slow })
    const page = planPage(open.url)
    if (!page) {
      closeWindow(run)
      return this.show(run, { at: 'stopped', said: 'The sign-in page didn’t open.', fix: 'again' })
    }
    if (run.sentTo !== page) return void this.send(run, page, open)
    const { step } = this.snapshot
    // The server says "waiting" while the person fetches the right code. The row keeps why it was refused.
    if (step.at === 'stopped' && step.fix === 'answer') return
    // Keep what the row already says: a copied code, the paste field, a note.
    if (step.at !== 'waiting' || before?.open?.code !== open.code) this.show(run, this.waiting(run, false))
  }

  /** Copies the code if there is one, then sends the window to the vendor. */
  private async send(run: Run, page: string, open: NonNullable<PlanSignIn['open']>) {
    run.sentTo = page
    run.sending = true
    const { signal } = run.controller
    let copied = false
    if (open.code) {
      run.code.give(open.code)
      copied = await Promise.race([run.code.copied, pause(500, signal).then(() => false)]) || await copyFrom(run.window, open.code)
      if (signal.aborted) return
      hold(run.window, codeLine(copied), open.code)
    } else run.code.none()
    run.sending = false
    this.show(run, { ...this.waiting(run, copied), ...(!run.window && !run.consented && { blocked: page }) })
    this.tellWindow(run, { go: page, code: open.code })
    if (open.code) await pause(READ_MS, signal)
    if (signal.aborted) return
    try { run.window?.location.replace(page) } catch { /* cut by the page that was there; the row's button opens it */ }
  }

  /** Reaches the window the app's consent ended in, through `continuePlanWindow` on its last page. */
  private tellWindow(run: Run, news: WindowNews) {
    if (!run.consented || typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel(CHANNEL)
    const tell = () => channel.postMessage(news)
    channel.onmessage = event => {
      const said = event.data as { ready?: unknown; copied?: unknown; again?: unknown } | null
      if (said?.ready === true) tell()
      else if (news.slow && said?.again === true) this.retry()
      else if (news.code && said?.copied === news.code) this.patch(run, { copied: true })
    }
    run.controller.signal.addEventListener('abort', () => channel.close(), { once: true })
    tell()
  }

  private finish(run: Run) {
    closeWindow(run)
    const { signIn, provider, connection } = run
    this.show(run, { at: 'connected' })
    run.controller.abort()
    run.code.none()
    this.options.onConnected(provider.id, signIn?.connection?.id ?? connection)
  }
}

function closeWindow(run: Run) {
  try { run.window?.close() } catch { /* cut by the vendor's page, which says it can be closed */ }
  run.window = null
}

/**
 * For the page an app's own consent returns to, inside the small window: waits
 * for the vendor's address from the page behind it, copies the vendor's code
 * when there is one, and goes there. `show` draws the one line, the code beside
 * it, and a "Try again" button when it gets `again`. Returns the stop.
 */
export function continuePlanWindow(show: (words: string, code?: string, again?: () => void) => void): () => void {
  const over = () => show('You can close this window.')
  if (typeof BroadcastChannel === 'undefined') { over(); return () => undefined }
  const channel = new BroadcastChannel(CHANNEL), leaving = new AbortController()
  // The page behind may be closed. A server can take a minute to start a vendor's command, so this waits longer.
  const wait = () => setTimeout(over, 90_000)
  let going = false, timer = wait()
  channel.onmessage = async event => {
    const news = event.data as WindowNews | null, page = planPage(news?.go)
    if (!going && news?.slow) {
      clearTimeout(timer)
      timer = wait()
      return show(news.slow, undefined, () => {
        show('One moment…')
        channel.postMessage({ again: true })
      })
    }
    if (going || (!page && !news?.over)) return
    clearTimeout(timer)
    if (!page) { over(); return window.close() }
    going = true
    if (news?.code) {
      const copied = await copyFrom(window, news.code)
      if (leaving.signal.aborted) return
      if (copied) channel.postMessage({ copied: news.code })
      show(codeLine(copied), news.code)
      await pause(READ_MS, leaving.signal)
    }
    if (!leaving.signal.aborted) window.location.replace(page)
  }
  channel.postMessage({ ready: true })
  return () => { clearTimeout(timer); leaving.abort(); channel.close() }
}
