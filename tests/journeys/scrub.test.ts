import { mkdirSync, mkdtempSync, openSync, closeSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assertNoSecrets, blankError, blankFields, replaceNeedles, scrubJsonl, scrubTrace } from '../../src/journeys/scrub'
import { createZipWriter, inflateEntry, readCentralDirectory, readRaw } from '../../src/journeys/trace-zip'

const PASSWORD = 'correct-horse-battery-staple'
const COOKIE = 'sess_9f8e7d6c5b4a39281706f5e4d3c2b1a0'
const EMAIL = 'smoke@example.com'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'journeys-scrub-'))
  dirs.push(d)
  return d
}

function readZip(path: string): Map<string, string> {
  const fd = openSync(path, 'r')
  try {
    return new Map(readCentralDirectory(fd).map((e) => [e.name, inflateEntry(e, readRaw(fd, e)).toString('utf8')]))
  } finally {
    closeSync(fd)
  }
}

/** A trace shaped like Playwright's: events, network log, and stored bodies under resources/. */
function writeTrace(path: string, opts: { forceZip64?: boolean } = {}): void {
  const events = [
    { type: 'resource-snapshot', snapshot: {
      request: { url: 'https://app.example.com/api/auth/get-session', headers: [{ name: 'Cookie', value: `__Secure-session=${COOKIE}` }], cookies: [{ name: 's', value: COOKIE }] },
      response: { headers: [{ name: 'set-cookie', value: `__Secure-session=${COOKIE}` }], content: { _sha1: 'session-body.json' } },
    } },
    { type: 'resource-snapshot', snapshot: {
      request: { url: 'https://app.example.com/app/ws?token=abc123def&x=1', headers: [{ name: 'accept', value: 'text/html' }], queryString: [{ name: 'token', value: 'abc123def' }] },
      response: { headers: [], content: { _sha1: 'page.html' } },
    } },
    { type: 'context-options', options: { storageState: { cookies: [{ value: COOKIE }] } } },
  ]
  const w = createZipWriter(path, opts)
  w.add('trace.trace', Buffer.from(events.map((e) => JSON.stringify(e)).join('\n')))
  w.add('trace.network', Buffer.from(`not json ?access_token=zzz999 tail\n`))
  w.add('resources/session-body.json', Buffer.from(JSON.stringify({ user: { email: EMAIL }, session: { token: COOKIE } })))
  w.add('resources/page.html', Buffer.from(`<p>Signed in as ${EMAIL}</p>`))
  w.add('resources/frame.jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]))
  w.close()
}

describe('scrubTrace', () => {
  it('removes cookies, tokens, auth bodies and needles, and copies untouched entries as stored', () => {
    const dir = tempDir()
    const raw = join(dir, 'raw.zip')
    writeTrace(raw)
    const clean = join(dir, 'out', 'clean.zip')
    mkdirSync(join(dir, 'out'))
    const result = scrubTrace(raw, clean, [PASSWORD, COOKIE, EMAIL])
    expect(result).toEqual({ entries: 5, dropped: 1, rewritten: 3 })

    const entries = readZip(clean)
    expect([...entries.keys()]).toEqual(['trace.trace', 'trace.network', 'resources/page.html', 'resources/frame.jpeg'])
    const trace = entries.get('trace.trace')!
    expect(trace).not.toContain(COOKIE)
    expect(trace).not.toContain('abc123def')
    expect(trace).toContain('"storageState":null')
    expect(entries.get('trace.network')).toBe('not json ?access_token=REDACTED tail\n')
    expect(entries.get('resources/page.html')).toBe('<p>Signed in as REDACTED</p>')
    expect(assertNoSecrets(join(dir, 'out'), { hard: [PASSWORD, COOKIE], soft: [EMAIL] }).softHits).toEqual([])
    expect(() => assertNoSecrets(dir, { hard: [COOKIE], soft: [] })).toThrow(/REFUSING: secret material found in .*raw\.zip/)
  })

  it('reads and writes zip64 records, which an hour-long trace needs', () => {
    const dir = tempDir()
    const raw = join(dir, 'raw64.zip')
    writeTrace(raw, { forceZip64: true })
    const entries = readZip(raw)
    expect(entries.get('resources/page.html')).toBe(`<p>Signed in as ${EMAIL}</p>`)
    const clean = join(dir, 'clean64.zip')
    expect(scrubTrace(raw, clean, [COOKIE, EMAIL]).dropped).toBe(1)
    expect(readZip(clean).get('resources/page.html')).toBe('<p>Signed in as REDACTED</p>')
  })
})

describe('scrubJsonl and replaceNeedles', () => {
  it('drops the stored body of a sensitive call and blanks sensitive header keys', () => {
    const drop = new Set<string>()
    const out = scrubJsonl(JSON.stringify({ request: { url: 'https://x/oauth/callback?code=secretcode', postData: { text: 'p=1' } }, response: { content: { _file: 'resources/a.dat' } }, authorization: 'Bearer t' }), drop)
    expect([...drop]).toEqual(['a.dat'])
    expect(out).toContain('"text":"REDACTED"')
    expect(out).toContain('"authorization":"REDACTED"')
    expect(out).toContain('code=REDACTED')
  })

  it('replaces every occurrence and returns the same buffer when nothing matched', () => {
    const b = Buffer.from('a-NEEDLE-b-NEEDLE')
    expect(replaceNeedles(b, ['NEEDLE']).toString()).toBe('a-REDACTED-b-REDACTED')
    expect(replaceNeedles(b, ['absent'])).toBe(b)
  })
})

describe('blankError', () => {
  const typed = 'half of it ") is\nalready too much'
  /** The browser's own call log, with its colours and what it says about each field. */
  const log = [
    'locator.fill: Timeout 1500ms exceeded.', 'Call log:', "\u001b[2m  - waiting for getByLabel('Password')\u001b[22m",
    '\u001b[2m    - locator resolved to <input value="half of" type="password" name="password"/>\u001b[22m',
    '\u001b[2m    - locator resolved to <input type="text" id="x" value="half of it…/>\u001b[22m',
    `\u001b[2m  - elementHandle.type("${typed}")\u001b[22m`, `\u001b[2m    2 × fill("${typed}")\u001b[22m`,
    '\u001b[2m    - locator resolved to <div role="textbox" class="[&>p]:m-0" contenteditable="true">half of…</div>\u001b[22m',
    '\u001b[2m    - locator resolved to <textarea rows="2" name="q" class="wide…>half of</textarea>\u001b[22m',
    '\u001b[2m    - <div class="cover">Please wait</div> intercepts pointer events\u001b[22m',
  ].join('\n')

  it('takes typed text out of the message, the stack and the cause, and keeps what failed', () => {
    const cause = new Error(log), error = new Error(`Not signed in. ${log}`, { cause })
    expect(blankError(error)).toBe(error)
    for (const text of [error.message, error.stack!, cause.message, cause.stack!, blankError(log)]) {
      expect(text).not.toContain('half')
      expect(text).not.toContain('too much')
      for (const kept of ['Timeout 1500ms exceeded', "waiting for getByLabel('Password')", 'type("REDACTED")', '2 × fill("REDACTED")', 'type="password"', '<div class="cover">Please wait</div> intercepts']) expect(text).toContain(kept)
    }
    expect(error.stack).toContain('scrub.test.ts')
  })

  it('takes a password or cookie out wherever an error says it, the longer one whole', () => {
    expect(blankError(`${PASSWORD}-2 and ${COOKIE} were refused`, [PASSWORD, `${PASSWORD}-2`, COOKIE])).toBe('REDACTED and REDACTED were refused')
    expect(blankError(undefined)).toBeUndefined()
  })

  it('takes typed text out of an error in a trace', () => {
    const event = { type: 'after', callId: 'call@1', error: { name: 'TimeoutError', message: log, stack: log } }
    expect(scrubJsonl(JSON.stringify(event), new Set())).not.toContain('half')
  })
})

describe('a password field in a trace', () => {
  it('is empty whatever is in it, by its type, its purpose or the mark of the recorder', () => {
    const html = ['BODY', {}, ...[{ type: 'Password' }, { type: 'text', autocomplete: 'section-a new-password' }, { type: 'text', 'data-journey-secret': '' }].map((own) => ['INPUT', { ...own, value: 'half', __playwright_value_: 'half' }]), ['INPUT', { type: 'text', __playwright_value_: 'Elm Street' }]]
    const clean = scrubJsonl(JSON.stringify({ type: 'frame-snapshot', snapshot: { html } }), new Set())
    expect(clean).not.toContain('half')
    expect(clean).toContain('Elm Street')
  })
})

describe('blankFields', () => {
  it('empties the fields of a page and keeps everything else', () => {
    expect(blankFields(['- heading "Sign in" [level=1]', '- textbox "Email": a@b.test', '- \'textbox "Note: \\"x\\"" [active]\': half', '- textbox "Password":', '  - /placeholder: "8: letters"', '  - text: half', '- combobox "Plan":', '  - option "Small" [selected]', '- textbox "Empty"', '- text: half past two'].join('\n')))
      .toBe(['- heading "Sign in" [level=1]', '- textbox "Email": REDACTED', '- \'textbox "Note: \\"x\\"" [active]\': REDACTED', '- textbox "Password":', '  - /placeholder: "8: letters"', '- combobox "Plan":', '  - option "Small" [selected]', '- textbox "Empty"', '- text: half past two'].join('\n'))
  })
})
