/**
 * One recorded journey through a running agent app: signed-in recorded
 * contexts, chapters, a person's pacing, desktop and phone screenshots,
 * measured chat turns, and a `finish()` that turns the recording into files
 * that are safe to copy off the host.
 *
 *     const j = await startJourney('core-path')            // reads journeys.config.mjs
 *     const page = await j.open('founder', 'member')       // recorded, already signed in
 *     await j.step('Founder opens the workspace', () => page.goto('/app'), page)
 *     await j.shot('home', page)                           // home-desktop.png + home-phone.png
 *     const turn = await j.sendNew(page, 'Research …', { from: `/app/${ws}/chat/new` })
 *     await j.finish()                                     // mp4s, srt, highlights, scrubbed trace, timings
 *
 * Output, all safe to copy (finish() refuses otherwise):
 *   <outDir>/<id>/video/<label>-full.mp4  <label>-highlights.mp4  <label>.srt  <label>-trace.zip
 *   <outDir>/<id>/<name>-desktop.png  <name>-phone.png  timings.json  chapters.json  turns/*.md
 *
 * A journey started with a `walk` also reads the screen every step ends on (`screen.ts`), at that walk's width and theme.
 * It keeps the picture, the seconds, the presses and each fault with its box, and one film with the readings cut out.
 *
 * Raw webm and unscrubbed traces stay in <stateDir>/raw on the host.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join, relative } from 'node:path'
import type { Browser, BrowserContext, Locator, Page } from 'playwright'
import { pruneJourneyArtifacts } from './artifacts.js'
import { loadJourneysConfig, resolveJourneysConfig, threadRouteIn, type JourneysConfig, type ResolvedJourneysConfig, type ThreadRoute } from './config.js'
import { newWords, promptHead, readChatPage } from './page-reading.js'
import { scoreTurn, turnLooksActive, TurnEvidence, type TranscriptSnapshot, type TurnOutcome } from './score.js'
import { checkScreen, screenMemory, settled, watchMotion, watchPress, type ScreenFinding } from './screen.js'
import { assertNoSecrets, blankError, blankFields, scrubTrace, SECRET_STYLE } from './scrub.js'
import { clickUntilSubmitted, composerText, createSubmissionTracker, settleText } from './send.js'
import { secretNeedles, storageStateFor } from './session.js'
import { filmWalk, postProcessVideo, type Chapter } from './video.js'
import { isPhone, SCREEN_RULER, slug, WALK_KINDS, walkTheme, type StepScreen, type Walk, type WalkKind } from './walk.js'

export const DESKTOP = { width: 1440, height: 900 }
export const PHONE = { width: 390, height: 844 }
/** One phone for recorded journeys and phone screenshots: a mobile Chrome on a 390x844 touch screen at 2x. */
const PHONE_CONTEXT = {
  viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
}
type JourneyDevice = 'desktop' | 'phone'
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const secs = (ms: number) => Math.round(ms / 100) / 10

/** A visible pointer so a viewer can follow clicks in a headless recording. Hidden for screenshots. */
const CURSOR_SCRIPT = `(() => {
  const install = () => {
    if (document.getElementById('__journey_cursor') || !document.body) return
    const dot = document.createElement('div')
    dot.id = '__journey_cursor'
    dot.setAttribute('aria-hidden', 'true')
    Object.assign(dot.style, { position: 'fixed', zIndex: '2147483647', width: '24px', height: '24px',
      margin: '-12px 0 0 -12px', borderRadius: '50%', background: 'rgba(255,72,48,.28)',
      border: '2px solid rgba(255,72,48,.95)', pointerEvents: 'none', left: (window.__jx ?? -100) + 'px',
      top: (window.__jy ?? -100) + 'px', transition: 'transform .12s ease-out' })
    document.body.appendChild(dot)
  }
  addEventListener('mousemove', (e) => { window.__jx = e.clientX; window.__jy = e.clientY
    const d = document.getElementById('__journey_cursor'); if (d) { d.style.left = e.clientX + 'px'; d.style.top = e.clientY + 'px' } }, true)
  addEventListener('mousedown', () => { const d = document.getElementById('__journey_cursor'); if (d) d.style.transform = 'scale(.55)' }, true)
  addEventListener('mouseup', () => { const d = document.getElementById('__journey_cursor'); if (d) d.style.transform = 'scale(1)' }, true)
  // After hydration, so the framework never meets a node it did not render.
  addEventListener('load', () => setTimeout(install, 1500))
  setInterval(install, 2000)
})()`

interface Recorded {
  label: string
  device: JourneyDevice
  /** The rendered video’s frame size before the caption bar. */
  size: { width: number; height: number }
  context: BrowserContext
  page: Page
  t0: number
  rawDir: string
  phone?: BrowserContext
  /** The parts of a walk's film a person should see, in seconds from its start. */
  shown: [number, number][]
  /** Errors and failed requests since the last step. */
  heard: ScreenFinding[]
  stopped?: { rawTrace: string; webm: string | null; endedAt: number }
}

export interface TurnRecord {
  label: string
  prompt: string
  threadId: string | null
  sentAt: string
  /** Seconds from the Send press. */
  firstProgressS: number | null
  firstProgressText: string | null
  firstTextS: number | null
  /** Seconds from Send to the first failure evidence on the page, if any appeared. */
  firstFailureS: number | null
  completeS: number | null
  outcome: TurnOutcome
  /** Plain words for what went wrong, or null for a completed turn. */
  error: string | null
  /** Every piece of failure evidence the turn added. */
  failures: string[]
  /** Where evidence was read: after the turn's own prompt, or the whole transcript when the page did not show the prompt. */
  evidenceScope: 'after-prompt' | 'whole-transcript' | null
  replyChars: number
  /** The new lines below the prompt, for a config with `wordsAfterPrompt`. */
  words?: string | null
  /** Distinct status lines the transcript showed, with when they appeared. */
  stages: { s: number; text: string }[]
  /** Seconds from Send at which the journey pressed Stop, if it did. */
  stopPressedS: number | null
  replyFile: string | null
}

export interface StepRecord {
  caption: string
  label: string | null
  startS: number
  durationS: number
  ok: boolean
  error?: string
  /** The screen the step ended on, in a journey started with a `walk`. */
  screen?: StepScreen
}

export interface StepOptions {
  /** What on this screen is not the real thing. */
  standIn?: string
  /** How the person can still go on when the step cannot be done. Without one the failure is thrown. */
  detour?: string | false
  /** `false` when the screen is not the app's own: it is pictured and timed, and nothing on it is a fault. */
  check?: false
  /** The page the step ends on, when it is not the recorded one. */
  tab?: () => Page | undefined
}

export interface SendOptions {
  caption?: string
  timeoutMs?: number
  /** Keystroke delay for the prompt. */
  delay?: number
  /** Press Stop at first text, or this many seconds after Send. */
  stopAfter?: 'first-text' | number
  /** Type after what the composer already holds (mention pills, attachments)
   *  instead of replacing it. The default select-all-and-delete erased the
   *  `@agent` pills of GTM's first agent-mentions runs (2026-10-27). */
  keepDraft?: boolean
  /** The message box and its Send button, for an app whose composer the config does not describe. */
  input?: Locator
  send?: Locator
}

/** What the page shows right now, read in one evaluate. */
interface PageReading extends TranscriptSnapshot {
  status: string[]
  assistantChars: number
  transcriptChars: number
  stopVisible: boolean
}

export class Journey {
  readonly outDir: string
  readonly rawDir: string
  readonly chapters: Chapter[] = []
  readonly steps: StepRecord[] = []
  readonly turns: TurnRecord[] = []
  private recorded: Recorded[] = []
  private screenshots = new Set<string>()
  private memory = screenMemory()
  private presses = 0
  private lastPress = 0
  private pressed = ''
  /** One per press: what it found, once the page gave a sign or had time to. */
  private signs: Promise<ScreenFinding | null>[] = []
  private readonly startedAt = Date.now()

  constructor(readonly id: string, readonly config: ResolvedJourneysConfig, readonly browser: Browser, private readonly opts: { cursor: boolean; walk?: Walk; say?: (line: string) => void }) {
    this.outDir = join(config.outDir, id)
    this.rawDir = join(config.stateDir, 'raw', `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}`)
    mkdirSync(join(this.outDir, 'video'), { recursive: true })
    mkdirSync(join(this.outDir, 'turns'), { recursive: true })
    mkdirSync(this.rawDir, { recursive: true, mode: 0o700 })
  }

  /** One line of progress. A caller that must keep something out of the log passes its own `say`. */
  private say(line: string, warn = false): void {
    (this.opts.say ?? (warn ? console.warn : console.log))(line)
  }

  /** An error as it may be kept: the browser's own words repeat what was typed, passwords too. */
  private safe<T>(error: T): T {
    const { hard, soft } = secretNeedles(this.config)
    return blankError(error, [...hard, ...soft])
  }

  /**
   * A recorded, traced context: 1440x900, or with `device: 'phone'` a 390x844 touch phone. A config identity starts signed in
   * from the cached session (no login form is ever recorded); `'anon'` starts
   * signed out, for public pages. Close finished sessions before opening more.
   */
  async open(label: string, identity: string, opts: { fresh?: boolean; device?: JourneyDevice } = {}): Promise<Page> {
    if (this.recorded.some((r) => r.label === label)) throw new Error(`a context labelled ${label} is already open`)
    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(label)) throw new Error('context label: lowercase letters, digits and dashes')
    const storageState = identity === 'anon' ? undefined : (await storageStateFor(this.config, identity, opts)).path
    const rawDir = join(this.rawDir, label)
    const walk = this.opts.walk
    const device = opts.device ?? (walk && isPhone(walk.kind) ? 'phone' : 'desktop')
    // Playwright captures CSS pixels and pads oversized recordings with gray.
    // Render at 2x in video.ts so phone captions have the full width.
    const viewport = device === 'phone' ? PHONE : DESKTOP
    const size = device === 'phone' ? { width: PHONE.width * 2, height: PHONE.height * 2 } : DESKTOP
    const context = await this.browser.newContext({
      baseURL: this.config.baseUrl,
      storageState,
      ...(device === 'phone' ? PHONE_CONTEXT : { viewport }),
      recordVideo: { dir: rawDir, size: viewport },
      locale: 'en-US',
      timezoneId: 'America/Denver',
      ...(walk ? { colorScheme: walkTheme(walk.kind) } : {}),
    })
    if (walk) {
      await context.addInitScript(watchMotion)
      // The shared theme setting (`theme/dom.ts`). A page with no storage follows the browser.
      await context.addInitScript((theme) => { try { localStorage.setItem('theme', theme) } catch { /* no storage here */ } }, walkTheme(walk.kind))
    }
    // For the film. A constructed sheet, so a page's own content policy does not stop it.
    await context.addInitScript((css) => {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(css)
      document.adoptedStyleSheets.push(sheet)
    }, SECRET_STYLE)
    context.setDefaultTimeout(20_000)
    context.setDefaultNavigationTimeout(60_000)
    if (this.opts.cursor) await context.addInitScript(CURSOR_SCRIPT)
    if (process.env.JOURNEY_DEBUG_CLOCK === '1') {
      // Wall-clock seconds since recording start on every frame, for calibrating captions.
      await context.addInitScript((t0: number) => {
        setInterval(() => {
          let d = document.getElementById('__journey_clock')
          if (!d && document.body) {
            d = document.createElement('div')
            d.id = '__journey_clock'
            Object.assign(d.style, { position: 'fixed', left: '50%', top: '0', zIndex: '2147483647', font: 'bold 20px monospace', background: '#ff0', color: '#000', padding: '2px 6px', pointerEvents: 'none' })
            document.body.appendChild(d)
          }
          if (d) d.textContent = ((Date.now() - t0) / 1000).toFixed(1)
        }, 100)
      }, Date.now())
    }
    // No screencast in the trace: the video holds the pixels. Its frames were all but 1 MB of a 4.28 GB trace
    // (24,845 JPEGs in one journey); the DOM snapshots, network and actions stay.
    if (!walk) await context.tracing.start({ screenshots: false, snapshots: true, title: `${this.id} ${label}` })
    const page = await context.newPage()
    const r: Recorded = { label, device, size: walk ? viewport : size, context, page, t0: Date.now(), rawDir, shown: [], heard: [] }
    this.recorded.push(r)
    if (walk) {
      const { origin } = new URL(this.config.baseUrl)
      page.on('pageerror', (error) => r.heard.push({ rule: 'script-error', detail: `The page threw “${oneLine(this.safe(error).message, 120)}”` }))
      page.on('response', (response) => {
        const { origin: from, pathname } = new URL(response.url())
        if (response.status() < 400 || from !== origin) return
        r.heard.push({ rule: response.status() >= 500 ? 'server-error' : 'refused', detail: `${response.request().method()} ${pathname} answered ${response.status()}` })
      })
    }
    return page
  }

  private recordedFor(page?: Page): Recorded {
    const r = page ? this.recorded.find((x) => x.page === page) : this.recorded[0]
    if (!r) throw new Error('no recorded context for that page; call open() first')
    return r
  }

  /** A chapter at this instant: one plain line, shown in the caption bar and the .srt. */
  mark(caption: string, page?: Page): void {
    const label = page ? this.recordedFor(page).label : null
    this.chapters.push({ at: Date.now(), caption, label, kind: 'step' })
    this.say(`[${secs(Date.now() - this.startedAt).toFixed(1)}s] ${label ? `${label}: ` : ''}${caption}`)
  }

  /**
   * A timed step with its own chapter. A failure is recorded, captioned, then rethrown, unless a `detour` says how the
   * person goes on. In a walk, the step ends with a picture and a reading of the screen.
   */
  async step<T>(caption: string, work: () => Promise<T>, page?: Page, opts?: StepOptions & { detour?: undefined }): Promise<T>
  async step<T>(caption: string, work: () => Promise<T>, page: Page | undefined, opts: StepOptions): Promise<T | undefined>
  async step<T>(caption: string, work: () => Promise<T>, page?: Page, opts: StepOptions = {}): Promise<T | undefined> {
    this.mark(caption, page)
    const start = Date.now()
    const entry: StepRecord = { caption, label: page ? this.recordedFor(page).label : null, startS: secs(start - this.startedAt), durationS: 0, ok: true }
    this.steps.push(entry)
    this.presses = 0
    this.lastPress = start
    this.signs = []
    let failure: unknown
    try {
      return await work()
    } catch (error) {
      failure = this.safe(error)
      entry.ok = false
      entry.error = String((failure as Error)?.message ?? failure).slice(0, 400)
      this.mark(`Step failed: ${caption}`, page)
      if (!opts.detour) throw failure
      return undefined
    } finally {
      entry.durationS = secs(Date.now() - start)
      if (this.opts.walk) await this.look(entry, start, opts, page).catch((error) => this.say(`${caption}: the screen was not read: ${this.safe(error)}`, true))
      else if (failure && opts.detour) this.say(`  goes on: ${opts.detour}`)
    }
  }

  /** The picture of the screen a step ended on, and everything the checks read from it. */
  private async look(entry: StepRecord, start: number, opts: StepOptions, page?: Page): Promise<void> {
    const r = this.recordedFor(page)
    const ready = Date.now()
    const shown = (entry.ok && opts.tab?.()) || r.page
    const { presses, lastPress, pressed } = this
    const before = r.shown.reduce((n, [a, b]) => n + b - a, 0)
    // What is still coming in belongs in the picture. A person sees it before they can move on.
    await sleep(900)
    await shown.evaluate(() => document.fonts.ready.then(() => undefined)).catch(() => {})
    await settled(shown).catch(() => {})
    const at = (ms: number) => Math.max(0, (ms - r.t0) / 1000)
    r.shown.push([at(start), at(Date.now())])
    const name = `${String(this.steps.length).padStart(2, '0')}-${slug(entry.caption)}`
    const picture = `${name}-${r.device}.png`
    if (shown === r.page) await this.shot(name, r.page, { phone: false })
    else {
      await shown.screenshot({ path: join(this.outDir, picture), style: SECRET_STYLE })
      this.screenshots.add(join(this.outDir, picture))
    }
    const { width, height } = shown.viewportSize() ?? DESKTOP
    const screen: StepScreen = {
      presses, waitS: entry.ok ? secs(ready - lastPress) : null, picture, width, height,
      address: shown.url().replace(new URL(this.config.baseUrl).origin, ''), filmS: secs(before * 1000), findings: [], counts: {}, facts: null,
      ...(presses === 1 && pressed ? { pressed } : {}), ...(opts.standIn ? { standIn: opts.standIn } : {}), ...(!entry.ok && opts.detour ? { detour: opts.detour } : {}),
    }
    entry.screen = screen
    // Before the checks, which change the page for a moment.
    const signs = (await Promise.all(this.signs)).filter((sign) => sign !== null)
    if (opts.check === false) return void r.heard.splice(0)
    const read = await checkScreen(shown, { memory: this.memory })
    const heard = [...signs, ...r.heard.splice(0)]
    for (const { rule } of heard) read.counts[rule] = (read.counts[rule] ?? 0) + 1
    Object.assign(screen, read, { findings: [...read.findings, ...heard.filter((f, i) => heard.findIndex((g) => g.detail === f.detail) === i)] })
    if (!entry.ok) writeFileSync(join(this.outDir, `${name}.txt`), await shown.locator('body').ariaSnapshot().then(blankFields, () => 'No page'))
  }

  /** Reads every letter and button again, after the page was changed on purpose. */
  forget(): void {
    this.memory = screenMemory()
  }

  /** Something wrong on the last screen that no check can see, and the element it is about. */
  async fault(detail: string, at?: Locator): Promise<void> {
    const finding: ScreenFinding = { rule: 'noted', detail }
    this.steps.at(-1)?.screen?.findings.push(finding)
    const r = await at?.boundingBox({ timeout: 1_000 }).catch(() => null)
    if (r) finding.box = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }
  }

  /** A waiting span: real speed in the full video, sped up and labelled in the highlights. */
  async wait<T>(caption: string, work: () => Promise<T>, page?: Page): Promise<T> {
    const label = page ? this.recordedFor(page).label : null
    const chapter: Chapter = { at: Date.now(), caption, label, kind: 'wait', until: Date.now() }
    this.chapters.push(chapter)
    this.say(`[${secs(Date.now() - this.startedAt).toFixed(1)}s] ${label ? `${label}: ` : ''}(wait) ${caption}`)
    try {
      return await work()
    } finally {
      chapter.until = Date.now()
    }
  }

  pause(ms = 700): Promise<void> {
    return sleep(ms)
  }

  /** Move the visible pointer there, pause, click, pause. In a walk, a press that changes nothing is a fault. */
  async click(target: Locator, opts: { pauseAfter?: number } = {}): Promise<void> {
    const walk = this.opts.walk
    if (walk) await this.inSight(target)
    // A page that draws itself again takes the element away for a moment. The click below waits for the new one.
    await target.scrollIntoViewIfNeeded().catch((error: unknown) => { if (!/not attached/.test(String(error))) throw error })
    const box = await target.boundingBox()
    if (box) await target.page().mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 14 })
    const sign = walk ? await watchPress(target) : await sleep(250)
    await target.click()
    this.lastPress = Date.now()
    this.pressed = sign ? sign.name : ''
    const mine = this.presses += 1
    if (sign) this.signs.push(sign.seen(() => this.presses !== mine))
    await sleep(opts.pauseAfter ?? (walk ? 0 : 600))
  }

  /** A button the person has to scroll a dialog to find was missing from the screen before this one. */
  private async inSight(target: Locator): Promise<void> {
    const last = this.steps.at(-2)?.screen
    const out = last && !this.presses && await target.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const side = r.bottom > innerHeight + 1 ? 'below' : r.top < -1 ? 'above' : null
      if (!side || !el.closest('[role=dialog], dialog')) return null
      const name = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 44)
      return { detail: `“${name}” is ${side} the edge of the screen`, box: { x: Math.round(r.x), y: side === 'below' ? innerHeight - 10 : 0, width: Math.round(r.width), height: 10 } }
    }).catch(() => null)
    if (out) last!.findings.push({ rule: 'out-of-sight', ...out })
  }

  /** Type at a readable pace into an input or textarea. */
  async type(target: Locator, text: string, opts: { delay?: number } = {}): Promise<void> {
    await this.click(target, { pauseAfter: 200 })
    // Before the first letter: typing can stop halfway, and the app can show what is there.
    if (secretNeedles(this.config).hard.some((secret) => text.includes(secret))) await target.evaluate((el) => el.setAttribute('data-journey-secret', ''))
    const delay = opts.delay ?? 28
    await target.pressSequentially(text, { delay, timeout: 30_000 + text.length * (delay + 60) }).catch((error) => { throw this.safe(error) })
    await sleep(400)
    this.lastPress = Date.now()
  }

  /** The composer's message input. */
  composerInput(page: Page): Locator {
    return page.locator(this.config.chat.composer).getByRole('textbox', { name: this.config.chat.inputName })
  }

  private composerButton(page: Page, name: string): Locator {
    return page.locator(this.config.chat.composer).getByRole('button', { name, exact: true })
  }

  /**
   * Type into the chat composer at a readable pace. A line break is typed as
   * Shift+Enter, because Enter sends. Retries fast when hydration dropped
   * keystrokes. Never `fill()` a rich-text composer.
   */
  async typePrompt(page: Page, prompt: string, opts: Pick<SendOptions, 'delay' | 'keepDraft' | 'input'> = {}): Promise<void> {
    const box = opts.input ?? this.composerInput(page)
    await box.waitFor({ state: 'visible', timeout: 30_000 })
    await sleep(1_200)
    const delay = opts.delay ?? (prompt.length > 400 ? 8 : 22)
    const want = prompt.replace(/\s+/g, ' ').trim().slice(0, 80)
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await this.click(box, { pauseAfter: 150 })
      if (opts.keepDraft) {
        await box.press('ControlOrMeta+End')
      } else {
        await box.press('ControlOrMeta+a')
        await box.press('Backspace')
      }
      const lines = prompt.split('\n')
      for (let i = 0; i < lines.length; i += 1) {
        if (i > 0) await box.press('Shift+Enter')
        // Sized by length: a loaded host types slower than the context's 20 s default allows.
        const line = lines[i]!
        if (line) await box.pressSequentially(line, { delay: attempt === 0 ? delay : 0, timeout: 30_000 + line.length * (delay + 60) }).catch((error) => { throw this.safe(error) })
      }
      const text = (await composerText(box).catch(() => '')).replace(/\s+/g, ' ').trim()
      if (text.includes(want)) return
      await sleep(1_000)
    }
    throw new Error('the composer never held the prompt')
  }

  /**
   * Which parts of the chat contract this page shows, without sending
   * anything. Run it on a second app before trusting turn timings there.
   */
  async checkChatContract(page: Page): Promise<Record<'transcript' | 'composer' | 'input' | 'send', boolean>> {
    const visible = (l: Locator) => l.first().isVisible().catch(() => false)
    return {
      transcript: await visible(page.locator(this.config.chat.transcript)),
      composer: await visible(page.locator(this.config.chat.composer)),
      input: await visible(this.composerInput(page)),
      send: await visible(this.composerButton(page, threadRouteIn(page.url(), this.config)
        ? this.config.chat.sendName
        : this.config.chat.newSendName ?? this.config.chat.sendName)),
    }
  }

  /**
   * Desktop screenshot of the recorded page, then the same URL in a phone
   * context (390x844, same identity). Look at both before judging the screen.
   */
  async shot(name: string, page?: Page, opts: { phone?: boolean; fullPage?: boolean; phoneUrl?: string } = {}): Promise<{ desktop?: string; phone?: string }> {
    const r = this.recordedFor(page)
    const slug = name.replace(/[^a-z0-9-]+/gi, '-').toLowerCase()
    const own = join(this.outDir, `${slug}-${r.device}.png`)
    const cursor = (display: string) => r.page.evaluate((d) => { const c = document.getElementById('__journey_cursor'); if (c) c.style.display = d }, display).catch(() => {})
    await cursor('none')
    await r.page.screenshot({ path: own, fullPage: opts.fullPage ?? false, style: SECRET_STYLE })
    this.screenshots.add(own)
    await cursor('')
    // A recorded phone is its own phone screenshot.
    if (r.device === 'phone') return { phone: own }
    const desktop = own
    if (opts.phone === false) return { desktop }
    const phonePath = join(this.outDir, `${slug}-phone.png`)
    if (!r.phone) {
      // A fresh visit can have a different signed-in user from a cached state
      // with the same label. Carry just this visit's cookies, never local drafts.
      const storageState = { cookies: await r.context.cookies(), origins: [] }
      r.phone = await this.browser.newContext({ baseURL: this.config.baseUrl, storageState, ...PHONE_CONTEXT, locale: 'en-US', timezoneId: 'America/Denver' })
    }
    const phone = await r.phone.newPage()
    try {
      await phone.goto(opts.phoneUrl ?? r.page.url(), { waitUntil: 'load' })
      await phone.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {})
      await sleep(1_500)
      await phone.screenshot({ path: phonePath, fullPage: opts.fullPage ?? false, style: SECRET_STYLE })
      this.screenshots.add(phonePath)
    } finally {
      await phone.close()
    }
    return { desktop, phone: phonePath }
  }

  private budgetTurn(): void {
    if (this.turns.length >= this.config.maxTurns) {
      throw new Error(`this journey already sent ${this.turns.length} chat turns, its budget (maxTurns ${this.config.maxTurns})`)
    }
  }

  /**
   * Start a new thread: open `from` when given, type the prompt, press Send
   * like a person (again only while the page has not submitted; never deletes
   * a duplicate), wait for the thread, then measure the turn.
   */
  async sendNew(page: Page, prompt: string, opts: SendOptions & { from?: string } = {}): Promise<TurnRecord> {
    this.budgetTurn()
    if (opts.from && !page.url().startsWith(new URL(opts.from, this.config.baseUrl).href)) await page.goto(opts.from)
    await this.typePrompt(page, prompt, { delay: opts.delay, keepDraft: opts.keepDraft })
    const send = this.composerButton(page, this.config.chat.newSendName ?? this.config.chat.sendName)
    await send.waitFor({ state: 'visible' })
    const box = await send.boundingBox()
    if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 14 })
    await sleep(400)
    const before = await this.read(page, prompt)
    const evidence = new TurnEvidence(this.patterns(), prompt)
    evidence.begin(before)
    const tracker = createSubmissionTracker(page.url(), this.config.chat.sendPaths)
    const count = (request: { method(): string; url(): string }) => tracker.observe(request.method(), request.url())
    page.on('request', count)
    this.mark(opts.caption ?? `Sends: "${oneLine(prompt, 90)}"`, page)
    const sentAt = Date.now()
    const onThread = () => threadRouteIn(page.url(), this.config) !== null
    try {
      await clickUntilSubmitted({
        landed: () => tracker.count > 0 || onThread(),
        ready: () => send.click({ trial: true, timeout: 5_000 }),
        click: () => send.click({ timeout: 5_000 }),
        wait: () => page.waitForRequest((r) => tracker.matches(r.method(), r.url()), { timeout: 1_000 }).then(() => undefined).catch(() => undefined),
        attempts: 15,
      })
      if (this.config.chat.threadPath || this.config.chat.threadQuery) await page.waitForURL((url) => threadRouteIn(url.href, this.config) !== null, { timeout: 45_000 })
    } catch (error) {
      return this.notSent(page, prompt, sentAt, this.safe(error as Error).message.slice(0, 300))
    } finally {
      page.off('request', count)
    }
    if (tracker.count > 1) this.say(`the composer submitted ${tracker.count} times; a duplicate thread may exist (left in place)`, true)
    return this.measureTurn(page, prompt, sentAt, evidence, before, 0, opts)
  }

  /** A follow-up in the open thread: type, one Send press, measure. */
  async sendInThread(page: Page, prompt: string, opts: SendOptions = {}): Promise<TurnRecord> {
    this.budgetTurn()
    await this.typePrompt(page, prompt, opts)
    const send = opts.send ?? this.composerButton(page, this.config.chat.sendName)
    const before = await this.read(page, prompt)
    const evidence = new TurnEvidence(this.patterns(), prompt)
    evidence.begin(before)
    const tracker = createSubmissionTracker(page.url(), this.config.chat.sendPaths)
    const posted = page.waitForRequest((r) => tracker.matches(r.method(), r.url()), { timeout: 30_000 })
    this.mark(opts.caption ?? `Follows up: "${oneLine(prompt, 90)}"`, page)
    const sentAt = Date.now()
    await this.click(send, { pauseAfter: 0 })
    const sent = await posted.then(() => true).catch(() => false)
    if (!sent) return this.notSent(page, prompt, sentAt, 'no chat request within 30 s of pressing Send')
    return this.measureTurn(page, prompt, sentAt, evidence, before, Math.max(0, before.assistantChars), opts)
  }

  private patterns() {
    return { failure: this.config.chat.failureText, stopped: this.config.chat.stoppedText }
  }

  private blankTurn(page: Page, prompt: string, sentAt: number): TurnRecord {
    return {
      label: this.recordedFor(page).label, prompt, threadId: threadRouteIn(page.url(), this.config)?.threadId ?? null,
      sentAt: new Date(sentAt).toISOString(), firstProgressS: null, firstProgressText: null, firstTextS: null, firstFailureS: null, completeS: null,
      outcome: 'timeout', error: null, failures: [], evidenceScope: null, replyChars: 0, words: null, stages: [], stopPressedS: null, replyFile: null,
    }
  }

  private notSent(page: Page, prompt: string, sentAt: number, why: string): TurnRecord {
    const t = { ...this.blankTurn(page, prompt, sentAt), ...scoreTurn({ notSent: why, timedOut: false, evidence: { failures: [], stopped: [], retryAppeared: false }, replyChars: 0, stopPressed: false }) }
    this.turns.push(t)
    this.mark(`Turn not sent: ${oneLine(why, 90)}`, page)
    return t
  }

  /** One read of the transcript, composer and failure marks; with a prompt, the evidence that follows it. */
  private async read(page: Page, prompt: string | null = null): Promise<PageReading> {
    const c = this.config.chat
    const { assistant, ...reading } = await page.evaluate(readChatPage, {
      transcript: c.transcript, status: c.status, failureNodes: c.failureNodes, retrySource: c.retryName.source, retryFlags: c.retryName.flags,
      assistant: c.assistant, composer: c.composer, stopName: c.stopName, promptHead: prompt === null ? null : promptHead(prompt),
    })
    return { ...reading, assistantChars: assistant }
  }

  private async runningTurns(page: Page, route: ThreadRoute | null): Promise<string[] | null> {
    if (!route || !this.config.chat.runningTurns) return null
    const res = await page.request.get(this.config.chat.runningTurns(route))
    if (!res.ok()) throw new Error(`running turns answered ${res.status()}`)
    const body = (await res.json()) as { running?: unknown }
    if (!Array.isArray(body.running)) throw new Error('running turns returned no `running` array')
    return body.running.map(String)
  }

  /**
   * Time to first visible progress (a new status line or reply text), first
   * reply text, and the turn's end, polled every 300 ms. Failure evidence is
   * read after the turn's own prompt when the page shows it. The turn has ended
   * when, for two reads in a row, {@link turnLooksActive} is false and, where
   * the app lists running turns, the server lists none. Status lines already
   * on the page before Send are not progress. The outcome comes from
   * {@link scoreTurn}.
   */
  private async measureTurn(page: Page, prompt: string, sentAt: number, evidence: TurnEvidence, before: PageReading, baselineChars: number, opts: SendOptions): Promise<TurnRecord> {
    const t = this.blankTurn(page, prompt, sentAt)
    this.turns.push(t)
    const route = threadRouteIn(page.url(), this.config)
    t.threadId = route?.threadId ?? null
    const timeoutMs = opts.timeoutMs ?? 15 * 60_000
    const since = () => secs(Date.now() - sentAt)
    const standingStatus = new Set(before.status)
    // Without an assistant selector, reply text is transcript growth from the
    // first read after Send (the person's own message is on the page by then).
    let growthBase: number | null = null
    let growth = 0
    let sawActive = false
    let quiet = 0
    let lastServerCheck = 0
    let serverRunning: string[] | null = null
    let lastStage = ''
    let lastStatus = ''
    let statusChangedAt = Date.now()
    let finished = false
    await this.wait('Waiting for the agent', async () => {
      while (Date.now() - sentAt < timeoutMs) {
        const s = await this.read(page, prompt).catch(() => null)
        if (s) {
          t.evidenceScope = s.anchored ? 'after-prompt' : 'whole-transcript'
          const shown = evidence.observe(s)
          if (shown.length) {
            t.firstFailureS ??= since()
            this.mark(`Failure shown after ${since()} s: ${oneLine(shown[0]!, 90)}`, page)
          }
          const status = s.status.filter((line) => !standingStatus.has(line))
          growthBase ??= s.transcriptChars
          const chars = this.config.chat.wordsAfterPrompt ? newWords(s, before).length : s.assistantChars >= 0 ? s.assistantChars - baselineChars : s.transcriptChars - growthBase - status.join(' ').length
          growth = Math.max(growth, chars)
          const stage = status.join(' | ').replace(/\b\d+(\.\d+)?\s?s\b/g, '').trim()
          if (stage && stage !== lastStage) {
            t.stages.push({ s: since(), text: status.join(' | ').slice(0, 160) })
            lastStage = stage
          }
          // Raw text, timers included: a ticking "Preparing your workspace… 31s" is changing.
          if (status.join(' | ') !== lastStatus) {
            lastStatus = status.join(' | ')
            statusChangedAt = Date.now()
          }
          if (t.firstProgressS === null && (status.length || chars > 0)) {
            t.firstProgressS = since()
            t.firstProgressText = status[0] ?? 'reply text'
            this.mark(`First visible progress after ${t.firstProgressS} s: ${oneLine(t.firstProgressText, 70)}`, page)
          }
          if (t.firstTextS === null && chars > 0) {
            t.firstTextS = since()
            this.mark(`First text after ${t.firstTextS} s`, page)
          }
          const stopDue = opts.stopAfter === 'first-text' ? t.firstTextS !== null : typeof opts.stopAfter === 'number' && since() >= opts.stopAfter
          if (t.stopPressedS === null && stopDue && s.stopVisible) {
            t.stopPressedS = since()
            this.mark(`Presses Stop after ${t.stopPressedS} s`, page)
            await this.click(this.composerButton(page, this.config.chat.stopName), { pauseAfter: 200 }).catch((e) => this.say(`Stop press failed: ${this.safe(e)}`, true))
          }
          if (status.length > 0) sawActive = true
          const active = turnLooksActive({ stopVisible: s.stopVisible, statusLines: status.length, msSinceStatusChanged: Date.now() - statusChangedAt })
          quiet = active ? 0 : quiet + 1
        }
        if (route && this.config.chat.runningTurns && Date.now() - lastServerCheck > 2_000) {
          lastServerCheck = Date.now()
          // A failed read never implies the turn ended.
          serverRunning = await this.runningTurns(page, route).catch(() => serverRunning)
          if (serverRunning?.length) sawActive = true
        }
        const started = sawActive || t.firstTextS !== null || Date.now() - sentAt > 45_000
        const serverDone = !this.config.chat.runningTurns || !route || serverRunning?.length === 0
        if (started && quiet >= 2 && serverDone) {
          finished = true
          return
        }
        await sleep(300)
      }
    }, page)
    t.completeS = finished ? since() : null
    // Render lag only: the turn has ended, so wait for the transcript to stop changing before judging it.
    await settleText(() => this.read(page, prompt).then((r) => `${r.transcriptChars}:${r.failureNodes.length}:${r.retryButtons}`))
    const last = await this.read(page, prompt)
    t.evidenceScope = last.anchored ? 'after-prompt' : 'whole-transcript'
    evidence.observe(last)
    if (this.config.chat.wordsAfterPrompt) t.words = newWords(last, before)
    const finalText = this.config.chat.assistant ? await this.replyText(page) : ''
    t.replyChars = this.config.chat.assistant ? Math.max(0, finalText.length - baselineChars) : Math.max(0, growth)
    Object.assign(t, scoreTurn({ timedOut: !finished, evidence: evidence.added(), replyChars: t.replyChars, stopPressed: t.stopPressedS !== null }))
    const n = this.turns.length
    t.replyFile = join('turns', `${String(n).padStart(2, '0')}-${t.label}.md`)
    const reply = t.words ?? (this.config.chat.assistant ? finalText.slice(baselineChars).trim() : '(this app configures no assistant selector; read the reply in the video or the trace)')
    const failures = t.failures.length ? `\n\n## Failure evidence\n\n${t.failures.map((f) => `- ${f}`).join('\n')}` : ''
    writeFileSync(join(this.outDir, t.replyFile), `# Turn ${n} (${t.label})\n\n## Prompt\n\n${prompt}\n\n## Reply (${t.outcome})\n\n${reply}${failures}\n`)
    this.mark(
      t.outcome === 'completed'
        ? `Turn complete after ${t.completeS} s (${t.replyChars} chars)`
        : `Turn ${t.outcome.toUpperCase()} after ${t.completeS ?? since()} s${t.error ? `: ${oneLine(t.error, 80)}` : ''}`,
      page,
    )
    return t
  }

  private async replyText(page: Page): Promise<string> {
    const sel = this.config.chat.assistant
    if (!sel) return ''
    return settleText(async () => (await page.locator(sel).allInnerTexts()).join('\n').trim())
  }

  /** End one browser session now. Its trace and film are processed once by finish(). */
  async close(page: Page): Promise<void> {
    const r = this.recordedFor(page)
    if (r.stopped) return
    await r.phone?.close().catch(() => {})
    const endedAt = Date.now()
    const rawTrace = join(r.rawDir, 'trace.raw.zip')
    if (!this.opts.walk) await r.context.tracing.stop({ path: rawTrace }).catch((e) => this.say(`tracing.stop failed for ${r.label}: ${this.safe(e)}`, true))
    const video = r.page.video()
    await r.context.close()
    r.stopped = { rawTrace, webm: video ? await video.path().catch(() => null) : null, endedAt }
  }

  /**
   * Close everything, then per context: a captioned full .mp4, a highlights cut
   * (at most 178 s, long waits sped up and labelled), an .srt and a scrubbed
   * trace.zip; plus timings.json and chapters.json. The WebM option keeps the
   * browser's film and separate captions without an encoder or highlights cut.
   * Refuses output that still holds a password or cookie value.
   *
   * A walk leaves one film, `video/<label>-walk.mp4`, with only what the person did, and no trace. `stopped` is why it
   * ended early. `film: false` leaves the pictures alone.
   */
  async finish(opts: { speedup2x?: boolean; format?: 'mp4' | 'webm'; stopped?: unknown; film?: boolean } = {}): Promise<{ outDir: string; files: string[] }> {
    const files: string[] = []
    // Stop every recording first, so one context's video does not run on through another's processing.
    try {
      for (const r of this.recorded) await this.close(r.page)
    } finally {
      await this.browser.close()
    }
    const needles = secretNeedles(this.config)
    const stopped = this.safe(opts.stopped)
    const { walk } = this.opts
    let film: string | null = null
    for (const r of this.recorded) {
      const { rawTrace, webm, endedAt } = r.stopped!
      if (walk) {
        if (!webm || !r.shown.length || opts.film === false) continue
        film = filmWalk(webm, join(this.outDir, 'video', `${r.label}-walk.mp4`), r.shown)
        files.push(film)
        continue
      }
      if (!webm && opts.format === 'webm') throw new Error(`Missing native recording for ${r.label}`)
      if (webm) {
        files.push(...postProcessVideo({
          webm, workDir: r.rawDir, videoDir: join(this.outDir, 'video'), label: r.label, t0: r.t0, size: r.size,
          wallSeconds: (endedAt - r.t0) / 1000, chapters: this.chapters.filter((c) => c.label === null || c.label === r.label),
          speedup2x: opts.speedup2x ?? false, format: opts.format,
        }))
      }
      try {
        const clean = join(this.outDir, 'video', `${r.label}-trace.zip`)
        const result = scrubTrace(rawTrace, clean, [...needles.hard, ...needles.soft])
        this.say(`trace ${r.label}: ${result.entries} entries, ${result.dropped} sensitive bodies dropped, ${result.rewritten} rewritten`)
        files.push(clean)
      } catch (error) {
        this.say(`trace ${r.label} not written: ${this.safe(error as Error).message}`, true)
      }
    }
    writeFileSync(join(this.outDir, 'chapters.json'), JSON.stringify(this.chapters.map((c) => ({ ...c, at: new Date(c.at).toISOString(), until: c.until ? new Date(c.until).toISOString() : undefined, offsetS: secs(c.at - this.startedAt) })), null, 2))
    writeFileSync(join(this.outDir, 'timings.json'), JSON.stringify({ journey: this.id, app: this.config.app, base: this.config.baseUrl, startedAt: new Date(this.startedAt).toISOString(), wallS: secs(Date.now() - this.startedAt), steps: this.steps, turns: this.turns,
      ...(walk ? { walk: { ...walk, ruler: SCREEN_RULER, film: film && relative(this.outDir, film), stopped: stopped ? oneLine(String((stopped as Error).message ?? stopped), 400) : null } } : {}) }, null, 2))
    assertNoSecrets(this.outDir, needles)
    pruneJourneyArtifacts(this.outDir, new Set([
      ...files,
      ...this.screenshots,
      ...this.turns.flatMap((turn) => turn.replyFile ? [join(this.outDir, turn.replyFile)] : []),
    ]))
    this.say(`\n${this.id}: ${this.steps.length} steps, ${this.turns.length} turns, wall ${secs(Date.now() - this.startedAt)} s`)
    for (const t of this.turns) {
      this.say(`  turn[${t.label}] ${t.outcome}: progress ${t.firstProgressS ?? '-'} s, first text ${t.firstTextS ?? '-'} s, end ${t.completeS ?? '-'} s, ${t.replyChars} chars${t.error ? ` | ${oneLine(t.error, 100)}` : ''}`)
    }
    const host = process.env.JOURNEYS_HOST_ALIAS ?? hostname()
    this.say(`output: ${this.outDir}\ncopy it (run where you will watch it):\n  rsync -a ${host}:${this.outDir}/ "<dest>/${this.id}/"`)
    return { outDir: this.outDir, files }
  }
}

export function oneLine(text: string, max: number): string {
  const s = text.replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

/**
 * Open a journey. Without `config`, reads `journeys.config.mjs` from the working directory. With a `walk`, or run by
 * `agent-app-journeys walk`, it reads every screen at that walk's width and in its theme.
 */
export async function startJourney(id: string, opts: { config?: JourneysConfig | ResolvedJourneysConfig; cursor?: boolean; headless?: boolean; say?: (line: string) => void; walk?: Partial<Walk> & { kind: WalkKind } } = {}): Promise<Journey> {
  if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(id)) throw new Error('journey id: lowercase letters, digits and dashes')
  const config = opts.config ? resolveJourneysConfig(opts.config) : await loadJourneysConfig()
  const kind = opts.walk?.kind ?? process.env.JOURNEYS_WALK as WalkKind | undefined
  if (kind && !WALK_KINDS.includes(kind)) throw new Error(`a walk is one of ${WALK_KINDS.join(', ')}`)
  const walk = kind && { path: id, title: id, candidate: process.env.JOURNEYS_CANDIDATE ?? 'working-copy', harness: config.app, ...opts.walk, kind }
  let chromium
  try {
    chromium = (await import('playwright')).chromium
  } catch {
    throw new Error('journeys need the optional `playwright` peer: install playwright in the app that runs them')
  }
  const browser = await chromium.launch({ headless: opts.headless ?? true })
  return new Journey(walk ? `${id}-${walk.kind}` : id, config, browser, { cursor: opts.cursor ?? true, say: opts.say, ...(walk ? { walk } : {}) })
}
