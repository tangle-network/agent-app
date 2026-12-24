// @vitest-environment jsdom
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { ChatMessageSegment, ChatToolCallInfo } from '../chat-message-types'
import { maskSecrets, maskedString } from './mask'
import { shellHttpCalls, splitShellOutput } from './shell'
import { createToolRegistry, type ToolRenderer } from './registry'
import { nativeAliases, nativeTools, parseSkill } from './native-tools'
import { ActivityTimeline } from './activity-timeline'

afterEach(cleanup)

const TOKEN = 'dd1.Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5'
const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123'
const BASE = '/api/disco'
const WRAPPER = `disco() { curl -sS -w '\\nHTTP %{http_code}\\n' -H "Authorization: Bearer $DISCO_DIRECTOR_TOKEN" -H 'content-type: application/json' "$@"; }`

describe('maskSecrets', () => {
  it('masks a bearer header, Disco tokens, provider keys and secret-named JSON fields, and counts them', () => {
    const text = [
      `-H "Authorization: Bearer ${TOKEN}"`,
      `token in prose ${TOKEN}`,
      `export ANTHROPIC_API_KEY=${KEY}`,
      `{"api_key":"hunter2-hunter2","title":"kept"}`,
      `ghp_${'a'.repeat(36)}`,
    ].join('\n')
    const masked = maskSecrets(text)
    const shown = maskedString(masked)
    expect(shown).not.toContain(TOKEN)
    expect(shown).not.toContain(KEY)
    expect(shown).not.toContain('hunter2')
    expect(shown).not.toContain('ghp_aaaa')
    expect(shown).toContain('"title":"kept"')
    expect(masked.count).toBe(5)
    expect(new Set(masked.kinds)).toEqual(new Set(['bearer', 'token', 'secret', 'key']))
  })

  it('masks the header even when it names a variable, and keeps long ids readable', () => {
    const id = 'a7d4d2bb47dea7d580f8ca84d24c9a18'
    const masked = maskSecrets(`-H "Authorization: Bearer $DISCO_DIRECTOR_TOKEN" /sessions/${id}`)
    expect(maskedString(masked)).toBe(`-H "Authorization: Bearer [bearer token]" /sessions/${id}`)
    expect(masked.pieces.some((p) => p.kind === 'id' && p.id === id)).toBe(true)
  })

  it('cannot be fooled into a mask piece by sentinel characters in the input', () => {
    const masked = maskSecrets('plain \u0000key\u0001 text')
    expect(masked.count).toBe(0)
    expect(masked.pieces).toEqual([{ kind: 'text', text: 'plain key text' }])
  })
})

describe('shellHttpCalls', () => {
  it('reads each call to the app API in a command, with its method, query and inline body', () => {
    const command = `${WRAPPER}\ndisco -X PATCH "$DISCO_APP_URL/api/disco/sessions/abc" -d '{"title":"Mega-swarm magnetar"}'\n`
      + `disco "$DISCO_APP_URL/api/disco/knowledge?q=magnetar%20zkvm&kind=play"`
    const calls = shellHttpCalls(command, BASE, '{"thread":{"id":"abc"}}\nHTTP 200\n{"results":[]}\nHTTP 200\n')
    expect(calls.map((c) => [c.method, c.path, c.status])).toEqual([['PATCH', '/sessions/abc', 200], ['GET', '/knowledge', 200]])
    expect(calls[0]!.body).toEqual({ title: 'Mega-swarm magnetar' })
    expect(calls[1]!.query).toEqual({ q: 'magnetar zkvm', kind: 'play' })
    expect(calls[0]!.output).toBe('{"thread":{"id":"abc"}}')
    expect(calls[1]!.output).toBe('{"results":[]}')
  })

  it('gives each call its own status when the wrapper prints one per call', () => {
    const parts = splitShellOutput('{"error":"stakes too long"}\nHTTP 400\n{"pass":true}\nHTTP 200\n', 2)
    expect(parts).toEqual([{ output: '{"error":"stakes too long"}', status: 400 }, { output: '{"pass":true}', status: 200 }])
  })

  it('splits back-to-back JSON bodies when there are no status lines, and gives up on anything else', () => {
    expect(splitShellOutput('{"a":1}{"b":"}"}', 2)).toEqual([{ output: '{"a":1}' }, { output: '{"b":"}"}' }])
    expect(splitShellOutput('{"a":1} trailing words', 2)).toBeNull()
  })

  it('reads a -d @file body from a file the turn wrote, or from a heredoc in the same command', () => {
    const files = new Map([['/tmp/sig.json', { content: '{"title":"Q","stakes":"high"}', callId: 'w1' }]])
    const [fromWrite] = shellHttpCalls(`disco -X POST "$DISCO_APP_URL/api/disco/significance" -d @/tmp/sig.json`, BASE, undefined, files)
    expect(fromWrite).toMatchObject({ method: 'POST', path: '/significance', bodyFile: '/tmp/sig.json', bodyKnown: true, body: { title: 'Q', stakes: 'high' } })
    const heredoc = `cat > /tmp/p.json <<'EOF'\n{"plays":[{"title":"P"}]}\nEOF\ndisco "$DISCO_APP_URL/api/disco/sessions/t1/research" -d @/tmp/p.json`
    const [fromHeredoc] = shellHttpCalls(heredoc, BASE)
    expect(fromHeredoc).toMatchObject({ method: 'POST', path: '/sessions/t1/research', bodyKnown: true, body: { plays: [{ title: 'P' }] } })
  })

  it('finds nothing in a command that never calls the base', () => {
    expect(shellHttpCalls('git status && ls -la', BASE)).toEqual([])
  })
})

const title: ToolRenderer = {
  icon: null,
  summary: (calls) => ({ verb: 'Renamed this chat to', object: { kind: 'title', text: String(calls[0]!.args.title ?? '') } }),
}
const page: ToolRenderer = { icon: null, merge: true, summary: (calls) => ({ verb: `Read ${calls.length} plays` }) }
const save: ToolRenderer = { icon: null, fold: 'effect', summary: () => ({ verb: 'Saved a play to the plan' }) }

const registry = createToolRegistry({ ...nativeTools, disco_title: title, disco_page: page, disco_save_plays: save }, {
  base: BASE,
  aliases: nativeAliases,
  maskLabels: { bearer: 'director token' },
  routes: [
    { method: 'PATCH', path: /^\/sessions\/[^/]+$/, key: 'disco_title', args: (h) => ({ title: (h.body as { title?: string } | undefined)?.title }) },
    { method: 'GET', path: /^\/knowledge\/(.+)$/, key: 'disco_page', args: (_h, m) => ({ ref: m[1] }) },
    { method: 'POST', path: /^\/sessions\/[^/]+\/research$/, key: 'disco_save_plays' },
  ],
})

const call = (id: string, name: string, args: Record<string, unknown>, result?: unknown, status: ChatToolCallInfo['status'] = 'done'): ChatToolCallInfo =>
  ({ id, name, status, args, result })

describe('createToolRegistry', () => {
  it('resolves a typed tool and the curl that does the same thing to one key', () => {
    const turn = registry.resolveTurn([
      call('t1', 'disco_title', { title: 'Typed' }, '{"thread":{"title":"Typed"}}'),
      call('t2', 'bash', { command: `disco -X PATCH "$DISCO_APP_URL/api/disco/sessions/abc" -d '{"title":"Curl"}'` }, '{"thread":{}}\nHTTP 200\n'),
    ])
    expect(turn.calls.map((c) => [c.key, c.args.title, c.source.kind])).toEqual([['disco_title', 'Typed', 'typed'], ['disco_title', 'Curl', 'shell']])
  })

  it('merges several calls of a mergeable kind in one command into one row, each with its own result', () => {
    const command = ['play:a', 'play:b', 'play:c'].map((r) => `disco "$DISCO_APP_URL/api/disco/knowledge/${r}"`).join('; ')
    const turn = registry.resolveTurn([call('b1', 'bash', { command }, '{"id":"a"}\nHTTP 200\n{"id":"b"}\nHTTP 200\n{"error":"gone"}\nHTTP 404\n')])
    const rows = turn.rows.get('b1')!
    expect(rows).toHaveLength(1)
    expect(rows[0]!.map((c) => [c.args.ref, c.status, c.httpStatus])).toEqual([['play:a', 'done', 200], ['play:b', 'done', 200], ['play:c', 'error', 404]])
    expect(rows[0]![2]!.error).toBe('gone')
  })

  it('folds a write row into the later call that sends that file as its body', () => {
    const turn = registry.resolveTurn([
      call('w1', 'write', { filePath: '/tmp/plays.json', content: '{"plays":[]}' }, 'Wrote file'),
      call('b1', 'bash', { command: `disco -X POST "$DISCO_APP_URL/api/disco/sessions/t/research" -d @/tmp/plays.json` }, '{}\nHTTP 200\n'),
    ])
    expect(turn.hidden.has('w1')).toBe(true)
    expect(turn.calls[1]!.http?.bodyText).toBe('{"plays":[]}')
  })
})

describe('parseSkill', () => {
  it('reads a skill’s title, description and section headings with their lines', () => {
    const parsed = parseSkill('<skill_content name="disco-director">\n# Skill: Disco director\n\nRun research for the person.\n\n## Format a response\ntext\n## Deliver the original file\n</skill_content>')
    expect(parsed.title).toBe('Disco director')
    expect(parsed.description).toBe('Run research for the person.')
    expect(parsed.sections).toEqual([{ title: 'Format a response', line: 5 }, { title: 'Deliver the original file', line: 7 }])
  })
})

const timeline = (segments: ChatMessageSegment[], streaming = false) => render(
  <ActivityTimeline segments={segments} streaming={streaming} registry={registry}
    renderText={(content) => <p>{content}</p>} renderNotice={(s) => <p>{s.content}</p>} />,
)

describe('ActivityTimeline', () => {
  it('masks every secret before anything renders, in the row, the card and Details', () => {
    const command = `curl -sS -X PATCH "$DISCO_APP_URL/api/disco/sessions/abc" -H "Authorization: Bearer ${TOKEN}" -d '{"title":"Q ${KEY}"}'`
    const output = `{"thread":{"title":"Q"},"token":"${TOKEN}"}\nHTTP 200\n`
    const { container, getByRole } = timeline([{ kind: 'tool', call: call('c1', 'bash', { command }, output) }])
    expect(container.innerHTML).not.toContain(TOKEN)
    expect(container.innerHTML).not.toContain(KEY)
    fireEvent.click(getByRole('button', { name: /Renamed this chat to/ }))
    fireEvent.click(getByRole('button', { name: /Details/ }))
    const html = container.innerHTML
    expect(html).not.toContain(TOKEN)
    expect(html).not.toContain(KEY)
    expect(container.querySelectorAll('[data-masked]').length).toBeGreaterThanOrEqual(2)
    expect(container.textContent).toContain('director token')
    expect(container.querySelector('[data-source="shell"]')?.textContent).toBe('curl in bash')
    expect(container.querySelector('[data-masked-count]')?.getAttribute('data-masked-count')).toBe('3')
  })

  it('shows every step while the turn runs, then folds reads under one line and keeps the effect in view', () => {
    const segments: ChatMessageSegment[] = [
      { kind: 'reasoning', content: 'Title the chat first.', startedAt: 1_000, endedAt: 2_000 },
      { kind: 'tool', call: call('s1', 'skill', { name: 'disco-director' }, '# Skill: Director\n## A\n') },
      { kind: 'tool', call: call('t1', 'disco_title', { title: 'Magnetar' }, '{}') },
      { kind: 'tool', call: call('p1', 'disco_save_plays', { plays: [] }, '{}') },
      { kind: 'text', content: 'Saved.' },
    ]
    const live = timeline(segments, true)
    expect(live.container.querySelectorAll('[data-activity-row]').length).toBe(3)
    expect(live.container.querySelector('[data-work-summary]')).toBeNull()
    cleanup()
    const settled = timeline(segments)
    const summary = settled.container.querySelector('[data-work-summary]')
    expect(summary?.textContent).toContain('3 steps')
    expect(summary?.textContent).toContain('Loaded the disco-director skill')
    // The effect stays outside the fold; the reads are inside it and closed.
    const visible = [...settled.container.querySelectorAll('[data-activity-row]')].map((r) => r.getAttribute('data-activity-row'))
    expect(visible).toEqual(['disco_save_plays'])
    expect(settled.container.textContent).toContain('Saved.')
    // The sentence and the header are the same disclosure, including on touch screens.
    fireEvent.click(settled.getByText(/Loaded the disco-director skill/))
    expect(summary?.querySelector('button')?.getAttribute('aria-expanded')).toBe('true')
    expect(settled.container.querySelectorAll('[data-activity-row]')).toHaveLength(3)
  })
})

describe('tool render tokens', () => {
  // A custom property an app never defines paints nothing: score bars without a fill, a running row without its
  // progress bar, a code pane with a white border. Every var() read without a fallback must be defined by this
  // package's tokens or by Brand's tokens.css, which is what Sandbox UI loads (not Brand's system.css).
  it('reads only defined tokens, or gives a fallback', () => {
    const defined = (file: string) => new Set([...readFileSync(file, 'utf8').matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]))
    const tokens = new Set([
      ...defined(join(__dirname, '../../theme/tokens.css')),
      ...defined(join(__dirname, '../../../node_modules/@tangle-network/brand/src/styles/tokens.css')),
    ])
    const undefinedReads = readdirSync(__dirname).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.')).flatMap((file) =>
      [...readFileSync(join(__dirname, file), 'utf8').matchAll(/var\((--[a-z0-9-]+)\)/g)]
        .map((m) => m[1]!).filter((name) => !tokens.has(name)).map((name) => `${file}: ${name}`))
    expect(tokens.size).toBeGreaterThan(100)
    expect(undefinedReads).toEqual([])
  })
})
