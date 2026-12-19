/**
 * Reading a shell command for the calls it makes to an app's own HTTP API. An agent that reaches its product
 * through `curl` in a shell tool (Disco's director, today) runs commands such as
 *
 *   disco -X PATCH "$DISCO_APP_URL/api/disco/sessions/a7d4…" -d '{"title":"…"}'
 *   disco "$DISCO_APP_URL/api/disco/knowledge?q=magnetar"; disco "$DISCO_APP_URL/api/disco/knowledge?q=zkvm"
 *
 * Each URL under the app's base path becomes one {@link ShellHttpCall} with its method, query and body. A body sent
 * as `-d @/tmp/x.json` is read from a file the turn wrote earlier (a `write` call or a heredoc in the same command).
 * The output splits into one result per call on the `HTTP nnn` lines a `curl -w '\nHTTP %{http_code}\n'` wrapper
 * prints, or else into consecutive JSON values. Pure: no React, no DOM.
 */

/** One HTTP call found in a shell command. */
export interface ShellHttpCall {
  method: string
  /** Path under the base, starting with `/`, without the query: `/sessions/a7d4…`. */
  path: string
  query: Record<string, string>
  /** The parsed JSON body, or the raw body text when it is not JSON. */
  body?: unknown
  /** The body as sent, before parsing. */
  bodyText?: string
  /** The file a `-d @file` body came from. */
  bodyFile?: string
  /** True when `bodyFile` was written earlier in this turn, so its text is known. */
  bodyKnown?: boolean
  /** This call's share of the command's output, when the output could be split. */
  output?: string
  /** The HTTP status the wrapper printed for this call. */
  status?: number
}

/** A file written earlier in the turn: its text, and the tool call that wrote it. */
export interface TurnFile {
  content: string
  callId?: string
}

/** Split a shell command into words, keeping quotes on each word, with `;`, `&&`, `||`, `|` and newlines as their own
 *  words. Heredoc bodies are skipped (see {@link heredocFiles}). */
export function shellWords(command: string): string[] {
  const words: string[] = []
  let cur = ''
  let quote: string | null = null
  const text = stripHeredocs(command)
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quote) {
      cur += c
      if (c === '\\' && quote === '"' && i + 1 < text.length) cur += text[++i]
      else if (c === quote) quote = null
      continue
    }
    if (c === "'" || c === '"') { quote = c; cur += c; continue }
    if (c === '\\' && text[i + 1] === '\n') { i++; continue }
    if (c === '\n') { if (cur) words.push(cur); cur = ''; words.push('\n'); continue }
    if (/\s/.test(c)) { if (cur) words.push(cur); cur = ''; continue }
    if (c === ';' || c === '|' || (c === '&' && text[i + 1] === '&')) {
      if (cur) words.push(cur)
      cur = ''
      const two = text.slice(i, i + 2)
      if (two === '&&' || two === '||') { words.push(two); i++ } else words.push(c)
      continue
    }
    cur += c
  }
  if (cur) words.push(cur)
  return words
}

/** A word without its surrounding quotes. `$VAR` stays as written. */
export function unquote(word: string): string {
  if (word.length >= 2 && (word[0] === "'" || word[0] === '"') && word[word.length - 1] === word[0]) {
    const inner = word.slice(1, -1)
    return word[0] === '"' ? inner.replace(/\\(["\\$`])/g, '$1') : inner
  }
  return word
}

interface Heredocs { files: Map<string, string>; stripped: string }

/** Heredocs in a command: the file each writes (`cat > f <<'EOF'`, `cat <<EOF > f`, `tee f <<EOF`) and the command
 *  with their bodies removed, so the body text is never read as words. */
function scanHeredocs(command: string): Heredocs {
  const files = new Map<string, string>()
  const lines = command.split('\n')
  const kept: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    kept.push(line)
    const open = /<<-?\s*(['"]?)(\w+)\1/.exec(line)
    if (!open) continue
    const tag = open[2]!
    const body: string[] = []
    let j = i + 1
    for (; j < lines.length && lines[j]!.trim() !== tag; j++) body.push(lines[j]!)
    if (j >= lines.length) continue
    const target = /(?:^|[\s;&|])(?:>\s*|tee\s+(?:-a\s+)?)(['"]?[^\s'"<>;&|]+['"]?)/.exec(line.replace(open[0], ' '))
    if (target?.[1] && /\b(?:cat|tee)\b/.test(line)) files.set(unquote(target[1]), body.join('\n'))
    // `curl -d @- <<'EOF'` sends the heredoc as the body: it reads as the file `-`.
    else if (/(?:^|\s)(?:-d|--data(?:-raw|-binary)?|--json)\s+['"]?@-/.test(line)) files.set('-', body.join('\n'))
    i = j
  }
  return { files, stripped: kept.join('\n') }
}

/** Files a command writes with a heredoc, by path. */
export function heredocFiles(command: string): Map<string, string> {
  return scanHeredocs(command).files
}

function stripHeredocs(command: string): string {
  return scanHeredocs(command).stripped
}

const SEPARATORS = new Set([';', '&&', '||', '|', '\n'])
const DATA_FLAGS = new Set(['-d', '--data', '--data-raw', '--data-binary', '--json'])

/** Parse JSON, or return the text unchanged. */
export function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined
  const trimmed = text.trim()
  if (!trimmed || !/^[[{"\d-]|^(true|false|null)$/.test(trimmed)) return text
  try { return JSON.parse(trimmed) } catch { return text }
}

/**
 * The calls a command makes to URLs containing `base` (for example `/api/disco`), in order. `files` holds what the
 * turn wrote before this command, so a `-d @file` body can be shown; a heredoc in the command itself counts too.
 * `output` is the command's output; when it splits into as many results as there are calls, each call gets its own.
 */
export function shellHttpCalls(command: string, base: string, output?: string, files?: ReadonlyMap<string, TurnFile>): ShellHttpCall[] {
  if (!command.includes(base)) return []
  const local = heredocFiles(command)
  const words = shellWords(command)
  const calls: ShellHttpCall[] = []
  // One segment = the words between separators: its -X and -d belong to the URL in it.
  let segment: { method?: string; data?: string; urls: ShellHttpCall[] } = { urls: [] }
  const close = () => {
    for (const call of segment.urls) {
      call.method = (segment.method ?? (segment.data !== undefined ? 'POST' : 'GET')).toUpperCase()
      if (segment.data !== undefined && segment.urls.length === 1) attachBody(call, segment.data, local, files)
    }
    calls.push(...segment.urls)
    segment = { urls: [] }
  }
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (SEPARATORS.has(word)) { close(); continue }
    if (word === '-X' || word === '--request') { segment.method = unquote(words[++i] ?? 'GET'); continue }
    if (/^-X[A-Z]+$/.test(word)) { segment.method = word.slice(2); continue }
    if (DATA_FLAGS.has(word)) { segment.data = unquote(words[++i] ?? ''); continue }
    const text = unquote(word)
    const at = text.indexOf(base)
    if (at < 0) continue
    const rest = text.slice(at + base.length)
    if (rest && !rest.startsWith('/') && !rest.startsWith('?')) continue
    const [path = '', query = ''] = rest.split('?', 2)
    segment.urls.push({ method: 'GET', path: path || '/', query: Object.fromEntries(new URLSearchParams(query)) })
  }
  close()
  if (output !== undefined) assignOutputs(calls, output)
  return calls
}

function attachBody(call: ShellHttpCall, data: string, local: Map<string, string>, files?: ReadonlyMap<string, TurnFile>) {
  if (data.startsWith('@')) {
    const file = data.slice(1)
    call.bodyFile = file
    const text = local.get(file) ?? files?.get(file)?.content
    if (text !== undefined) { call.bodyText = text; call.body = parseJson(text); call.bodyKnown = true }
    return
  }
  call.bodyText = data
  call.body = parseJson(data)
}

const HTTP_LINE = /^HTTP[ /](?:\d(?:\.\d)? )?(\d{3})[ \t]*$/gm

/** Split a command's output into one result per call: on `HTTP nnn` lines first, then into consecutive JSON values.
 *  Leaves the calls without output when neither split matches the call count. */
export function splitShellOutput(output: string, count: number): Array<{ output: string; status?: number }> | null {
  const marks = [...output.matchAll(HTTP_LINE)]
  if (marks.length > 0) {
    const parts: Array<{ output: string; status?: number }> = []
    let last = 0
    for (const m of marks) {
      parts.push({ output: output.slice(last, m.index).trim(), status: Number(m[1]) })
      last = (m.index ?? 0) + m[0].length
    }
    const rest = output.slice(last).trim()
    if (rest && parts.length) parts[parts.length - 1]!.output += `\n${rest}`
    return parts.length === count ? parts : count === 1 ? [{ output: parts.map((p) => p.output).join('\n'), status: parts.at(-1)?.status }] : null
  }
  if (count === 1) return [{ output: output.trim() }]
  const values = jsonValues(output)
  return values && values.length === count ? values.map((v) => ({ output: v })) : null
}

function assignOutputs(calls: ShellHttpCall[], output: string) {
  const parts = splitShellOutput(output, calls.length)
  if (!parts) return
  parts.forEach((part, i) => {
    const call = calls[i]
    if (!call) return
    call.output = part.output
    if (part.status !== undefined) call.status = part.status
  })
}

/** Consecutive top-level JSON objects or arrays in `text`, or null when anything else sits between them. */
function jsonValues(text: string): string[] | null {
  const values: string[] = []
  let i = 0
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i]!)) i++
    if (i >= text.length) break
    const open = text[i]
    if (open !== '{' && open !== '[') return null
    let depth = 0
    let inString = false
    const start = i
    for (; i < text.length; i++) {
      const c = text[i]!
      if (inString) {
        if (c === '\\') i++
        else if (c === '"') inString = false
        continue
      }
      if (c === '"') inString = true
      else if (c === '{' || c === '[') depth++
      else if (c === '}' || c === ']') { depth--; if (depth === 0) { i++; break } }
    }
    if (depth !== 0) return null
    values.push(text.slice(start, i))
  }
  return values
}

/** A shell command laid out for reading: one pipeline step per line, each header and body flag on its own indented
 *  line, inline JSON bodies pretty-printed. Heredocs and comments pass through. */
export function prettyShell(command: string): string {
  if (/<<-?\s*['"]?\w+/.test(command) || command.length < 70) return command.trim()
  const words = shellWords(command)
  const lines: string[] = []
  let line: string[] = []
  const flush = () => { if (line.length) lines.push(line.join(' ')); line = [] }
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (word === '\n') { flush(); continue }
    if (SEPARATORS.has(word)) { line.push(word); flush(); continue }
    if ((word === '-H' || DATA_FLAGS.has(word)) && line.length) {
      flush()
      let value = words[++i] ?? ''
      if (DATA_FLAGS.has(word) && /^'[{[]/.test(value)) {
        const parsed = parseJson(value.slice(1, -1))
        if (typeof parsed === 'object' && parsed !== null) value = `'${JSON.stringify(parsed, null, 2).replace(/\n/g, '\n    ')}'`
      }
      line.push(`  ${word}`, value)
      continue
    }
    if (/^["']?(\$\{?[A-Z_]+\}?|https?:)/.test(word) && line.length > 1) { flush(); line.push(`  ${word}`); continue }
    line.push(word)
  }
  flush()
  return lines.map((l, i) => (i < lines.length - 1 && !/(;|&&|\|\||\|)$/.test(l) && /^\s/.test(lines[i + 1] ?? '') ? `${l} \\` : l)).join('\n')
}
