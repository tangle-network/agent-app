import { expect, it } from 'vitest'
import { maskSecrets, maskedString } from '../web-react/tool-renders/mask'
import { createSecretScanner } from '../workspace-export/secrets'
import { redactErrorMessage } from './index'
import { KEY_FORMATS, KEY_FORMATS_IN_BYTES } from './key-formats'

const toolView = (text: string) => maskedString(maskSecrets(text))
const exported = (text: string) => createSecretScanner().maskText(text).text

/** Made-up values, joined from parts so that no scanner takes this file for a leak. */
const tail = (length: number) => 'a1B2c3D4e5F6'.repeat(8).slice(0, length)
const upper = 'A1B2C3D4E5F6G7H8'
const formats: Array<[name: string, parts: string[]]> = [
  ['sk-', ['sk', '-', tail(24)]],
  ['sk-ant-', ['sk', '-ant-', 'api03-', tail(40)]],
  ['sk-proj-', ['sk', '-proj-', tail(40)]],
  ['sk_live_', ['sk', '_live_', tail(24)]],
  ['rk_test_', ['rk', '_test_', tail(24)]],
  ['pk_live_', ['pk', '_live_', tail(24)]],
  ['pk_', ['pk', '_', tail(24)]],
  ['tc_', ['tc', '_', tail(24)]],
  ['whsec_', ['whsec', '_', tail(32)]],
  ['ghp_', ['ghp', '_', tail(36)]],
  ['gho_', ['gho', '_', tail(16)]],
  ['ghs_', ['ghs', '_', tail(36)]],
  ['ghu_', ['ghu', '_', tail(36)]],
  ['ghr_', ['ghr', '_', tail(36)]],
  ['xoxp-', ['xoxp', '-', tail(24)]],
  ['xoxo-', ['xoxo', '-', tail(24)]],
  ['xoxr-', ['xoxr', '-', tail(24)]],
  ['xoxs-', ['xoxs', '-', tail(24)]],
  ['sk_test_', ['sk', '_test_', tail(24)]],
  ['sk_sb_', ['sk', '_sb_', tail(24)]],
  ['rk_live_', ['rk', '_live_', tail(24)]],
  ['rk_sb_', ['rk', '_sb_', tail(24)]],
  ['pk_test_', ['pk', '_test_', tail(24)]],
  ['pk_sb_', ['pk', '_sb_', tail(24)]],
  ['github_pat_', ['github', '_pat_', tail(22), '_', tail(59)]],
  ['xoxb-', ['xoxb', '-', '1234567890', '-', tail(24)]],
  ['xoxa-', ['xoxa', '-', tail(24)]],
  ['AKIA', ['AK', 'IA', upper]],
  ['AIza', ['AI', 'za', tail(35)]],
  ['ya29.', ['ya', '29.', tail(40)]],
  ['glpat-', ['glpat', '-', tail(20)]],
  ['npm_', ['npm', '_', tail(36)]],
  ['hf_', ['hf', '_', tail(34)]],
  ['r8_', ['r8', '_', tail(37)]],
  ['gsk_', ['gsk', '_', tail(52)]],
  ['xai-', ['xai', '-', tail(80)]],
  ['lak_', ['lak', '_', tail(32)]],
  ['JWT', ['ey', 'J', tail(20), '.ey', 'J', tail(30), '.', tail(43)]],
  ['private key', ['-----BEGIN ', 'PRIVATE KEY-----', '\n', tail(64), '\n', '-----END ', 'PRIVATE KEY-----']],
  ['EC private key', ['-----BEGIN ', 'EC PRIVATE KEY-----', '\n', tail(64), '\n', '-----END ', 'EC PRIVATE KEY-----']],
  ['OPENSSH private key', ['-----BEGIN ', 'OPENSSH PRIVATE KEY-----', '\n', tail(64), '\n', '-----END ', 'OPENSSH PRIVATE KEY-----']],
  ['ENCRYPTED private key', ['-----BEGIN ', 'ENCRYPTED PRIVATE KEY-----', '\n', tail(64), '\n', '-----END ', 'ENCRYPTED PRIVATE KEY-----']],
  ['DSA private key', ['-----BEGIN ', 'DSA PRIVATE KEY-----', '\n', tail(64), '\n', '-----END ', 'DSA PRIVATE KEY-----']],
  ['private key inside JSON', ['-----BEGIN ', 'RSA PRIVATE KEY-----', '\\n', tail(60), '\\u002B', tail(3), '\\n', '-----END ', 'RSA PRIVATE KEY-----']],
]
/** A private key whose end is missing. */
const cutKey = ['-----BEGIN ', 'PRIVATE KEY-----', '\n', tail(64)].join('')
const withCutKey: typeof formats = [...formats, ['cut private key', [cutKey]]]

it.each(formats)('hides a %s value in the tool view, an error and an export', (_name, parts) => {
  const key = parts.join('')
  const text = `before ${key} after`
  expect(toolView(text)).toBe('before [API key] after')
  expect(redactErrorMessage(text)).toBe('before [REDACTED:credential] after')
  expect(exported(text)).toBe('before [redacted] after')

  // Quoted JSON puts the letter of an escaped line break right before the key.
  const escaped = `"before\\n${key}"`
  for (const hide of [toolView, redactErrorMessage, exported]) expect(hide(escaped)).not.toContain(key)

  // A key inside a named field does not leave the rest of the field's value readable.
  const field = `{"access_token":"account-7 ${key.replaceAll('\n', '\\n')} rest"}`
  expect(toolView(field)).toBe('{"access_token":"[secret]"}')
})

it.each(withCutKey)('leaves JSON inside JSON readable around a %s value', (_name, parts) => {
  const nested = JSON.stringify({ log: JSON.stringify({ line: `before\n${parts.join('')}`, kept: 'yes' }) })
  const { log } = JSON.parse(exported(nested)) as { log: string }
  expect(JSON.parse(log)).toEqual({ line: 'before\n[redacted]', kept: 'yes' })
})

it.each(['...', '.', '_', '-x'])('hides a private key that is cut short before %s', (rest) => {
  expect(toolView(`before ${cutKey}${rest}`)).toBe(`before [API key]${rest}`)
  expect(redactErrorMessage(`before ${cutKey}${rest}`)).toBe(`before [REDACTED:credential]${rest}`)
  expect(exported(`before ${cutKey}${rest}`)).toBe(`before [redacted]${rest}`)
})

/** What a line of a private key can begin with too: such a value is hidden as part of the private key. */
const alsoALine = ['AKIA', 'AIza']

it.each(formats.filter(([name]) => !alsoALine.includes(name)))('hides a %s value on the line after a private key that is cut short', (_name, parts) => {
  const text = `${cutKey}\n${parts.join('')} after`
  expect(toolView(text)).toBe('[API key]\n[API key] after')
  expect(redactErrorMessage(text)).toBe('[REDACTED:credential]\n[REDACTED:credential] after')
  expect(exported(text)).toBe('[redacted]\n[redacted] after')
})

/** Lines of a private key that begin as each format does. Without its "-", "_" or "." a prefix is a valid line. */
const prefixes = [...new Set(formats.filter(([name]) => !name.includes('private')).map(([, parts]) => parts.join('').slice(0, 12)))]
const line = (start: string) => (start + tail(64)).slice(0, 64)
const breaks: Array<[name: string, lineBreak: string]> = [['\\n', '\n'], ['\\r\\n', '\r\n'], ['an escaped \\n', '\\n'], ['an escaped \\r\\n', '\\r\\n']]

it.each(breaks)('hides a whole private key whatever its lines begin with, broken by %s', async (_name, lineBreak) => {
  for (const prefix of [...prefixes, ...prefixes.map((p) => p.replace(/[-_.].*/, '')), 'Proc-Type: 4,ENCRYPTED']) {
    const key = [['-----BEGIN ', 'PRIVATE KEY-----'].join(''), line(''), line(prefix), line('Q'), ['-----END ', 'PRIVATE KEY-----'].join('')].join(lineBreak)
    expect(toolView(`before ${key} after`)).toBe('before [API key] after')
    expect(redactErrorMessage(`before ${key} after`)).toBe('before [REDACTED:credential] after')
    expect(exported(`before ${key} after`)).toBe('before [redacted] after')

    // The same in a file, with the end of one block of bytes in the middle of the key.
    const filler = '.'.repeat(256 * 1024 - 150)
    const file = new Blob([filler + key, ' after']).stream().pipeThrough(createSecretScanner().maskBytes(() => {}))
    expect((await new Response(file).text()).slice(filler.length)).toBe(`${'*'.repeat(key.length)} after`)
  }
})

it.each(breaks)('hides a private key that is cut short whatever its lines begin with, broken by %s', (_name, lineBreak) => {
  for (const prefix of prefixes.map((p) => p.replace(/[-_.].*/, ''))) {
    const key = [cutKey.split('\n')[0], line(''), line(prefix), line('Q'), line(prefix).slice(0, 30)].join(lineBreak)
    expect(toolView(`before ${key}...`)).toBe('before [API key]...')
    expect(redactErrorMessage(`before ${key}...`)).toBe('before [REDACTED:credential]...')
    expect(exported(`before ${key}...`)).toBe('before [redacted]...')
  }
})

it.each([
  ...formats.filter(([name]) => ['sk-', 'sk_live_', 'rk_live_', 'rk_test_', 'JWT'].includes(name)),
  // The first part holds another token start near its end.
  ['JWT with a start inside', ['ey', 'J', tail(36), 'ey', 'J', 'AifQ.ey', 'J', tail(30), '.', tail(43)]] satisfies (typeof formats)[number],
  // About as long as a header that carries a certificate chain.
  ['long JWT', ['ey', 'J', tail(12).repeat(250), '.ey', 'J', tail(30), '.', tail(43)]] satisfies (typeof formats)[number],
])('finds a %s value glued to a letter in an export, as in a database file', (_name, parts) => {
  expect(exported(`production${parts.join('')}`)).toBe('production[redacted]')
})

it.each([
  'ALTER TABLE customers ADD CONSTRAINT pk_customers_region_and_year PRIMARY KEY (id)',
  'ALTER TABLE memberships ADD CONSTRAINT pk_organizationmemberships PRIMARY KEY (id)',
  'cp etc_nginx_sites_available_2024 /srv',
])('leaves ordinary names alone in the tool view and an export: %s', (text) => {
  expect(toolView(text)).toBe(text)
  expect(exported(text)).toBe(text)
})

it('leaves a task id alone in the tool view', () => {
  expect(toolView('task-3f2b8c1e-9d0a-4c55-8e21-77aa01bc22dd')).toBe('task-3f2b8c1e-9d0a-4c55-8e21-77aa01bc22dd')
})

it('leaves the style names of a notebook alone in an export', () => {
  expect(exported('<div class="sk-toggleable__content">')).toBe('<div class="sk-toggleable__content">')
})

it('still hides a short sk- value in the tool view', () => {
  expect(toolView(`before ${['sk', '-', tail(16)].join('')} after`)).toBe('before [API key] after')
})

const headers = ['Proc-Type: 4,ENCRYPTED', 'DEK-Info: AES-256-CBC,0A0B0C0D', '']
/** A private key as an app or a log prints it: whole or cut short, plain or encrypted. */
const printed = (lineBreak: string) => [[], headers].flatMap((extra) => {
  const start = [['-----BEGIN ', 'RSA PRIVATE KEY-----'].join(''), ...extra, tail(64), tail(64)]
  return [[...start, ['-----END ', 'RSA PRIVATE KEY-----'].join('')], start].map((lines) => lines.join(lineBreak))
})

const fields = ['APP_SECRET=', 'Authorization: Bearer ', 'secret:', 'secret: ', 'password=', 'cookie: ', 'Set-Cookie: a=b; ', 'GH_TOKEN=', 'APP_SECRET="', 'APP_SECRET=abcdefghijk']
const befores: Array<[name: string, before: string]> = [...fields.map((field): [string, string] => [field, field]), ['another key', ['sk', '-', tail(24)].join('')]]

it.each(befores)('hides a private key right after %s', (_name, before) => {
  for (const lineBreak of ['\n', '\r\n', '\\n']) {
    for (const key of printed(lineBreak)) {
      for (const hide of [toolView, redactErrorMessage, exported]) expect(hide(`${before}${key}\nnext line`)).not.toContain(tail(12))
    }
  }
})

it.each(breaks)('hides an encrypted private key that is cut short, broken by %s', (_name, lineBreak) => {
  const key = printed(lineBreak).at(-1)!
  expect(toolView(`before ${key}...`)).toBe('before [API key]...')
  expect(redactErrorMessage(`before ${key}...`)).toBe('before [REDACTED:credential]...')
  expect(exported(`before ${key}...`)).toBe('before [redacted]...')
})

const inFile = async (...parts: string[]) =>
  new Response(new Blob(parts).stream().pipeThrough(createSecretScanner().maskBytes(() => {}))).text()

it('hides a private key of many lines in a file that is read in two parts', async () => {
  for (const extra of [[], headers]) {
    const key = [['-----BEGIN ', 'RSA PRIVATE KEY-----'].join(''), ...extra, ...Array.from({ length: 200 }, () => tail(64)), ['-----END ', 'RSA PRIVATE KEY-----'].join('')].join('\n')
    const filler = '.'.repeat(256 * 1024 - 11_000)
    expect((await inFile(filler + key, ' after')).slice(filler.length)).toBe(`${'*'.repeat(key.length)} after`)
  }
})

it('leaves the JSON values around a private key that is cut short as they are', async () => {
  const record = { a: { b: ['-----BEGIN ', 'PRIVATE KEY-----', '\nAAAA'].join('') }, c: ['tail -----END ', 'PRIVATE KEY-----'].join(''), kept: [1, 2] }
  const lines = [{ text: record.a.b }, { kept: 1 }, { text: record.c }].map((line) => JSON.stringify(line)).join('\n')
  // A whole key inside one value, with quotes around it, is hidden to its end.
  const quoted = { text: `say "hi" ${printed('\n')[0]} "bye"`, kept: true }
  for (const hide of [toolView, exported, inFile]) {
    const { a, ...rest } = JSON.parse(await hide(JSON.stringify(record))) as typeof record
    expect(rest).toEqual({ c: record.c, kept: record.kept })
    expect(a.b).not.toContain('AAAA')
    expect((JSON.parse((JSON.parse(await hide(JSON.stringify({ log: JSON.stringify(record) }))) as { log: string }).log) as typeof record).kept).toEqual([1, 2])
    expect((await hide(lines)).split('\n').map((line) => Object.keys(JSON.parse(line) as object))).toEqual([['text'], ['kept'], ['text']])
    const value = JSON.parse(await hide(JSON.stringify(quoted))) as typeof quoted
    expect(value.kept).toBe(true)
    expect(value.text).toMatch(/^say "hi" .* "bye"$/)
    expect(value.text).not.toContain(tail(12))
  }
})

it('has no rule that looks back over a whole run of letters from every one of them', () => {
  // Safari does that unless the rule first looks ahead for its own first letters. Node does not show it.
  for (const formats of [KEY_FORMATS, KEY_FORMATS_IN_BYTES]) {
    const lookBehinds = [...formats.matchAll(/(.{0,7})\(\?<[!=][^)]*[*+]/g)]
    expect(lookBehinds.length).toBeGreaterThan(0)
    for (const [, before] of lookBehinds) expect(before).toBe('(?=eyJ)')
  }
})

it.each([['the tool view', toolView], ['an export', exported]] as const)('reads 1 MB without a space in time that grows with its length in %s', (_name, hide) => {
  for (const run of ['abcdefghij', '0123456789abcdef', 'eyJ', '.']) {
    const time = (length: number) => {
      const text = run.repeat(length / run.length)
      const start = process.cpuUsage()
      hide(text)
      const { user, system } = process.cpuUsage(start)
      return user + system
    }
    time(100_000)
    // Ten times the text: about 10 times as long, and about 100 times when it follows the square.
    expect(time(1_000_000) / Math.max(time(100_000), 1_000)).toBeLessThan(40)
  }
}, 60_000)

it.each([['the tool view', toolView], ['an export', exported]] as const)('reads a long run of token starts in time that grows with its length in %s', (_name, hide) => {
  // Processor time of this process, which a busy machine does not stretch; the best of three.
  const time = (repeats: number) => Math.min(...Array.from({ length: 3 }, () => {
    const text = 'eyJ'.repeat(repeats)
    const start = process.cpuUsage()
    for (let i = 0; i < 5; i++) hide(text)
    const { user, system } = process.cpuUsage(start)
    return user + system
  }))
  time(2_000)
  const growth = time(8_000) / time(2_000)
  // Four times the text takes about 4 times as long when the time follows the length, and about 16 times when it follows its square.
  expect(growth).toBeLessThan(9)
})
