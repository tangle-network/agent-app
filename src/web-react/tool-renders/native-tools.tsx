/**
 * Renderers for the tools a coding harness gives every agent (OpenCode and Claude Code names), plus the fallback for
 * an unknown tool and for an app route no product renderer claims. Each one says what happened in words, names its
 * object, and opens to a card made for its kind.
 */
import {
  ArrowUpRightGlyph, BookGlyph, BotGlyph, FilePenGlyph, FileTextGlyph, FolderSearchGlyph, GlobeGlyph, ListChecksGlyph,
  ListTreeGlyph, PencilGlyph, TelescopeGlyph, TerminalGlyph, WrenchGlyph,
} from './glyphs'
import { SearchGlyph } from '../control-glyphs'
import {
  ChecklistCard, DiffCard, FileGrid, FilePreviewCard, KeyValueCard, ResultList, SkillCard, SourceList, SubagentCard, TerminalCard,
  type ChecklistStatus,
} from './cards'
import { maskInline } from './mask'
import { baseName, plural } from './parts'
import { groupStatus, str, toolOutput, type ResolvedCall, type ToolRenderer } from './registry'

const running = (calls: readonly ResolvedCall[]) => groupStatus(calls) === 'running'
const failed = (calls: readonly ResolvedCall[]) => groupStatus(calls) === 'error'
const lines = (text: string | undefined) => (text ? text.replace(/\n$/, '').split('\n').length : 0)

/** Humanize a tool name: `get_credit_balance` → "Get credit balance". */
export function humanizeTool(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name
}

/** A loaded skill's parts: its name, one-line description, section headings with the line each starts on, length. */
export function parseSkill(text: string | undefined): { title?: string; description?: string; sections: Array<{ title: string; line: number }>; lineCount: number } {
  const body = (text ?? '').replace(/^<skill_content[^>]*>\n?/, '').replace(/<\/skill_content>\s*$/, '')
  const all = body.split('\n')
  const sections: Array<{ title: string; line: number }> = []
  let title: string | undefined
  let description = /^description:\s*(.+)$/m.exec(body)?.[1]?.trim()
  all.forEach((line, i) => {
    const h = /^(#{1,3})\s+(.+?)\s*#*$/.exec(line)
    if (!h) return
    if (h[1] === '#' && !title) title = h[2]!.replace(/^Skill:\s*/i, '')
    else if (h[1] !== '#') sections.push({ title: h[2]!, line: i + 1 })
  })
  if (!description) {
    const firstPara = all.find((l) => l.trim() && !l.startsWith('#') && !l.startsWith('---') && !/^\w+:\s/.test(l))
    description = firstPara?.trim()
  }
  return { title, description: description && description.length > 280 ? `${description.slice(0, 279)}…` : description, sections, lineCount: all.length }
}

/** A loaded skill. `label` turns its name into words ("disco-director" → "director"). */
export function skillRenderer(label: (name: string) => string = (n) => n): ToolRenderer {
  return {
    icon: <BookGlyph />,
    summary: (calls) => {
      const c = calls[0]!
      const name = str(c.args, 'name', 'skill') ?? 'a'
      const parsed = c.output ? parseSkill(c.output) : undefined
      return running(calls)
        ? { verb: `Loading the ${label(name)} skill` }
        : failed(calls) ? { verb: `Couldn’t load the ${label(name)} skill`, tone: 'failed' }
          : { verb: `Loaded the ${label(name)} skill`, meta: parsed ? plural(parsed.lineCount, 'line') : undefined }
    },
    card: (calls) => {
      const parsed = parseSkill(calls[0]!.output)
      return <SkillCard description={parsed.description} sections={parsed.sections.slice(0, 16)} />
    },
    summarize: (n, calls) => {
      const name = str(calls[0]!.args, 'name', 'skill')
      return `${name ? `loaded the ${label(name)} skill` : 'loaded a skill'}${n > 1 ? ` ${n}×` : ''}`
    },
  }
}

function commandOf(c: ResolvedCall): string {
  return str(c.args, 'command', 'cmd') ?? ''
}

const bash: ToolRenderer = {
  icon: <TerminalGlyph />,
  summary: (calls) => {
    const c = calls[0]!
    const command = commandOf(c).trim()
    const short = command.split('\n')[0]!.length > 90 ? `${command.split('\n')[0]!.slice(0, 89)}…` : command.split('\n')[0]!
    const exit = toolOutput(c.call).exitCode
    if (running(calls)) return { verb: 'Running', object: { kind: 'command', text: short } }
    if (failed(calls)) return { verb: 'Ran', object: { kind: 'command', text: short }, meta: exit !== undefined ? `exit ${exit}` : 'failed', tone: 'failed', error: c.error }
    const n = lines(c.output)
    return { verb: 'Ran', object: { kind: 'command', text: short }, meta: n > 1 ? plural(n, 'line') : undefined }
  },
  card: (calls, ctx) => {
    const c = calls[0]!
    const exit = toolOutput(c.call).exitCode ?? (c.status === 'error' ? 1 : c.status === 'done' ? 0 : undefined)
    return <TerminalCard command={commandOf(c)} output={c.output} exitCode={exit} running={c.status === 'running'} labels={ctx.labels} />
  },
  summarize: (n) => (n > 1 ? `ran ${n} commands` : 'ran a command'),
}

/** OpenCode's read output: `<file>` then `00001| text` lines. Returns numbered lines. */
export function readLines(output: string | undefined, offset = 0): Array<{ n: number; text: string }> {
  const text = (output ?? '').replace(/^<file>\n?/, '').replace(/\n?<\/file>[\s\S]*$/, '')
  const out: Array<{ n: number; text: string }> = []
  const all = text.split('\n')
  all.forEach((line, i) => {
    const m = /^\s*(\d+)[|\t→:]\s?(.*)$/.exec(line)
    if (m) out.push({ n: Number(m[1]), text: m[2] ?? '' })
    else if (line.length || i < all.length - 1) out.push({ n: offset + i + 1, text: line })
  })
  return out.slice(0, 400)
}

const pathOf = (c: ResolvedCall) => str(c.args, 'filePath', 'file_path', 'path', 'file') ?? ''

const read: ToolRenderer = {
  icon: <FileTextGlyph />,
  summary: (calls) => {
    const c = calls[0]!
    const path = pathOf(c)
    if (calls.length > 1) return { verb: running(calls) ? 'Reading' : 'Read', object: calls.map((x) => ({ kind: 'file' as const, path: pathOf(x) })) }
    const numbered = readLines(c.output)
    const first = numbered[0]?.n
    const last = numbered.at(-1)?.n
    const meta = first !== undefined && last !== undefined && last > first ? (first > 1 ? `lines ${first}–${last}` : plural(last, 'line')) : undefined
    return running(calls) ? { verb: 'Reading', object: { kind: 'file', path } }
      : failed(calls) ? { verb: 'Couldn’t read', object: { kind: 'file', path }, tone: 'failed', error: c.error }
        : { verb: 'Read', object: { kind: 'file', path }, meta }
  },
  card: (calls, ctx) => <>{calls.map((c, i) => <FilePreviewCard key={i} path={pathOf(c)} lines={readLines(c.output, Number(c.args.offset ?? 0))} labels={ctx.labels} />)}</>,
  merge: true,
  summarize: (n) => (n > 1 ? `read ${n} files` : 'read a file'),
}

const write: ToolRenderer = {
  icon: <FilePenGlyph />,
  summary: (calls) => {
    const c = calls[0]!
    const content = str(c.args, 'content') ?? ''
    return running(calls) ? { verb: 'Writing', object: { kind: 'file', path: pathOf(c) } }
      : failed(calls) ? { verb: 'Couldn’t write', object: { kind: 'file', path: pathOf(c) }, tone: 'failed', error: c.error }
        : { verb: 'Wrote', object: { kind: 'file', path: pathOf(c) }, meta: plural(lines(content), 'line') }
  },
  card: (calls, ctx) => {
    const c = calls[0]!
    return <DiffCard path={pathOf(c)} removed={[]} added={(str(c.args, 'content') ?? '').replace(/\n$/, '').split('\n').slice(0, 400)} labels={ctx.labels} />
  },
  summarize: (n) => (n > 1 ? `wrote ${n} files` : 'wrote a file'),
}

const edit: ToolRenderer = {
  icon: <PencilGlyph />,
  summary: (calls) => {
    const c = calls[0]!
    const removed = lines(str(c.args, 'oldString', 'old_string'))
    const added = lines(str(c.args, 'newString', 'new_string'))
    return running(calls) ? { verb: 'Editing', object: { kind: 'file', path: pathOf(c) } }
      : failed(calls) ? { verb: 'Couldn’t edit', object: { kind: 'file', path: pathOf(c) }, tone: 'failed', error: c.error }
        : { verb: 'Edited', object: { kind: 'file', path: pathOf(c) }, meta: `+${added} −${removed}` }
  },
  card: (calls, ctx) => {
    const c = calls[0]!
    const split = (s?: string) => (s ? s.replace(/\n$/, '').split('\n') : [])
    return <DiffCard path={pathOf(c)} removed={split(str(c.args, 'oldString', 'old_string'))} added={split(str(c.args, 'newString', 'new_string'))} labels={ctx.labels} />
  },
  summarize: (n) => (n > 1 ? `edited ${n} files` : 'edited a file'),
}

const outputLines = (c: ResolvedCall) => (c.output ?? '').split('\n').map((l) => l.trim()).filter((l) => l && !/^(Found|No files found|\(Results)/.test(l))

const glob: ToolRenderer = {
  icon: <FolderSearchGlyph />,
  summary: (calls) => {
    const c = calls[0]!
    const pattern = str(c.args, 'pattern', 'glob') ?? ''
    const n = outputLines(c).length
    return running(calls) ? { verb: 'Finding files matching', object: { kind: 'query', text: pattern } }
      : { verb: `Found ${plural(n, 'file')} matching`, object: { kind: 'query', text: pattern } }
  },
  card: (calls) => <div className="p-3"><FileGrid files={outputLines(calls[0]!).slice(0, 40).map((path) => ({ path }))} /></div>,
  summarize: (n) => (n > 1 ? `found files ${n}×` : 'found files'),
}

const grep: ToolRenderer = {
  icon: <SearchGlyph />,
  summary: (calls) => {
    const c = calls[0]!
    const pattern = str(c.args, 'pattern', 'query') ?? ''
    const count = /Found (\d+) match/.exec(c.output ?? '')?.[1]
    return running(calls) ? { verb: 'Searching files for', object: { kind: 'query', text: pattern } }
      : { verb: 'Searched files for', object: { kind: 'query', text: pattern }, meta: count ? plural(Number(count), 'match', 'matches') : undefined }
  },
  card: (calls) => {
    const items: Array<{ title: string; snippet?: string; badge?: string }> = []
    let file = ''
    for (const line of (calls[0]!.output ?? '').split('\n')) {
      const hit = /^\s*Line (\d+):\s?(.*)$/.exec(line)
      if (hit) items.push({ title: baseName(file), badge: `:${hit[1]}`, snippet: hit[2] })
      else if (/^\S.*:$/.test(line)) file = line.slice(0, -1)
      else if (/^\S+:\d+:/.test(line)) { const [f, n, ...rest] = line.split(':'); items.push({ title: baseName(f ?? ''), badge: `:${n}`, snippet: rest.join(':') }) }
    }
    return <ResultList items={items.slice(0, 30)} empty="No matches" />
  },
  summarize: (n) => (n > 1 ? `searched files ${n}×` : 'searched files'),
}

const list: ToolRenderer = {
  icon: <ListTreeGlyph />,
  summary: (calls) => ({ verb: running(calls) ? 'Listing' : 'Listed', object: { kind: 'file', path: pathOf(calls[0]!) || '.' } }),
  card: (calls, ctx) => (
    <pre className="max-h-72 overflow-auto px-4 py-3 font-mono text-xs leading-relaxed text-foreground">{maskInline(calls[0]!.output ?? '', ctx.labels)}</pre>
  ),
  summarize: () => 'listed a folder',
}

const urlOf = (c: ResolvedCall) => str(c.args, 'url', 'href') ?? ''
const firstHeading = (text?: string) => /^#\s+(.+)$/m.exec(text ?? '')?.[1] ?? /<title>([^<]+)<\/title>/i.exec(text ?? '')?.[1]

const webfetch: ToolRenderer = {
  icon: <GlobeGlyph />,
  summary: (calls) => {
    const c = calls[0]!
    if (calls.length > 1) return { verb: running(calls) ? 'Reading' : 'Read', object: calls.map((x) => ({ kind: 'url' as const, url: urlOf(x) })) }
    return running(calls) ? { verb: 'Reading', object: { kind: 'url', url: urlOf(c) } }
      : failed(calls) ? { verb: 'Couldn’t open', object: { kind: 'url', url: urlOf(c) }, tone: 'failed', error: c.error }
        : { verb: 'Read', object: { kind: 'url', url: urlOf(c) } }
  },
  card: (calls, ctx) => (
    <SourceList labels={ctx.labels} sources={calls.map((c) => ({
      url: urlOf(c), title: firstHeading(c.output), snippet: c.status === 'error' ? undefined : (c.output ?? '').replace(/^#.*$/m, '').trim().slice(0, 600),
      note: c.status === 'error' ? c.error : undefined,
    }))} />
  ),
  merge: true,
  summarize: (n, _calls, bad) => `read ${plural(n, 'page')}${bad ? ` (${bad} failed)` : ''}`,
}

/** Sources in a web search's output: `Title:`/`URL:` pairs, markdown links, or bare URLs. */
export function searchSources(text: string | undefined): Array<{ url: string; title?: string; snippet?: string }> {
  const out: Array<{ url: string; title?: string; snippet?: string }> = []
  const seen = new Set<string>()
  const add = (url: string, title?: string, snippet?: string) => { if (!seen.has(url)) { seen.add(url); out.push({ url, title, snippet }) } }
  for (const block of (text ?? '').split(/\n(?=Title:)/)) {
    const url = /^URL:\s*(\S+)/m.exec(block)?.[1]
    if (url) add(url, /^Title:\s*(.+)$/m.exec(block)?.[1], /^(?:Text|Snippet|Summary):\s*([\s\S]{0,300})/m.exec(block)?.[1]?.trim())
  }
  for (const m of (text ?? '').matchAll(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g)) add(m[2]!, m[1])
  if (!out.length) for (const m of (text ?? '').matchAll(/https?:\/\/[^\s)"'<>]+/g)) add(m[0])
  return out.slice(0, 12)
}

const websearch: ToolRenderer = {
  icon: <TelescopeGlyph />,
  summary: (calls) => {
    const c = calls[0]!
    const q = str(c.args, 'query', 'q') ?? ''
    const n = searchSources(c.output).length
    return running(calls) ? { verb: 'Searching the web for', object: { kind: 'query', text: q } }
      : { verb: 'Searched the web for', object: { kind: 'query', text: q }, meta: n ? plural(n, 'source') : undefined }
  },
  card: (calls, ctx) => <SourceList sources={searchSources(calls[0]!.output)} labels={ctx.labels} />,
  summarize: (n) => (n > 1 ? `searched the web ${n}×` : 'searched the web'),
}

const todowrite: ToolRenderer = {
  icon: <ListChecksGlyph />,
  summary: (calls) => {
    const todos = Array.isArray(calls[0]!.args.todos) ? (calls[0]!.args.todos as Array<{ status?: string }>) : []
    const done = todos.filter((t) => t.status === 'completed').length
    return { verb: 'Updated the to-do list', meta: todos.length ? `${done} of ${todos.length} done` : undefined }
  },
  card: (calls) => {
    const todos = Array.isArray(calls[0]!.args.todos) ? (calls[0]!.args.todos as Array<{ content?: string; status?: string }>) : []
    const status = (s?: string): ChecklistStatus => (s === 'completed' || s === 'in_progress' || s === 'cancelled' ? s : 'pending')
    return <ChecklistCard items={todos.map((t) => ({ text: t.content ?? '', status: status(t.status) }))} />
  },
  summarize: () => 'updated the to-do list',
}

const task: ToolRenderer = {
  icon: <BotGlyph />,
  summary: (calls) => {
    const c = calls[0]!
    const what = str(c.args, 'description', 'title') ?? 'help'
    return { verb: running(calls) ? 'Asking a helper agent to' : 'Asked a helper agent to', object: { kind: 'text', text: what.charAt(0).toLowerCase() + what.slice(1) } }
  },
  card: (calls) => {
    const c = calls[0]!
    return <SubagentCard agent={str(c.args, 'subagent_type', 'agent')} brief={str(c.args, 'prompt')} result={c.output} />
  },
  summarize: (n) => (n > 1 ? `asked ${n} helper agents` : 'asked a helper agent'),
}

/** An unknown tool: its humanized name, its first argument, and its result as fields. */
export const fallbackRenderer: ToolRenderer = {
  icon: <WrenchGlyph />,
  summary: (calls) => {
    const c = calls[0]!
    const firstArg = Object.values(c.args).find((v): v is string => typeof v === 'string' && v.length > 0 && v.length < 200)
    return {
      verb: humanizeTool(c.call.name),
      object: firstArg ? { kind: 'text', text: firstArg } : undefined,
      tone: c.status === 'error' ? 'failed' : undefined,
      error: c.error,
    }
  },
  card: (calls, ctx) => <KeyValueCard value={calls[0]!.result} labels={ctx.labels} />,
}

/** A call to the app's own API that no product renderer claims: method and path, and the answer as fields. */
export const httpRenderer: ToolRenderer = {
  icon: <ArrowUpRightGlyph />,
  summary: (calls) => {
    const c = calls[0]!
    const route = `${c.http?.method ?? 'GET'} ${c.http?.path ?? ''}`
    return {
      verb: running(calls) ? 'Calling' : 'Called', object: { kind: 'id', text: route },
      meta: c.httpStatus !== undefined ? `HTTP ${c.httpStatus}` : undefined, tone: c.status === 'error' ? 'refused' : undefined,
    }
  },
  card: (calls, ctx) => <KeyValueCard value={calls[0]!.result} labels={ctx.labels} />,
  merge: true,
}

/** The native kinds, keyed by OpenCode's names. Spread into a registry and override any kind. */
export const nativeTools: Record<string, ToolRenderer> = {
  skill: skillRenderer(), bash, read, write, edit, glob, grep, list, webfetch, websearch, todowrite, task, http: httpRenderer,
}

/** Other harnesses' names for the native kinds. */
export const nativeAliases: Record<string, string> = {
  Bash: 'bash', shell: 'bash', sandbox_run_command: 'bash', Read: 'read', read_file: 'read', Write: 'write', write_file: 'write',
  Edit: 'edit', MultiEdit: 'edit', Glob: 'glob', Grep: 'grep', LS: 'list', ls: 'list', WebFetch: 'webfetch', web_fetch: 'webfetch',
  WebSearch: 'websearch', web_search: 'websearch', TodoWrite: 'todowrite', Task: 'task', Skill: 'skill',
}

