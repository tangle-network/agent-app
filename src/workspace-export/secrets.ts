/**
 * Keeps credentials out of workspace exports.
 *
 * Three layers, applied to every byte an export writes:
 * 1. Column and JSON-key names that hold credentials are replaced with
 *    `[redacted]` (`password`, `*_token`, `*_api_key`, `*_ciphertext`, ...).
 * 2. Values that look like credentials (provider key prefixes, JWTs, private
 *    keys) and the exact values the product passes as `knownSecrets` are masked
 *    wherever they appear: in row values, in nested JSON, and in file bytes.
 * 3. Well-known credential files inside a sandbox tar are blanked.
 *
 * Byte masking is same-length (`*`), so tar headers and offsets stay valid.
 * Everything here fails toward redaction: a false positive costs the owner one
 * masked value; a false negative would publish a credential.
 */
import { KEY_FORMATS, KEY_FORMATS_IN_BYTES } from '../redact/key-formats'

export const REDACTED = '[redacted]'
const MASK_BYTE = 0x2a

/** A database file can store one text column right after another, so here a key may also follow a letter. */
const GLUED_KEY = String.raw`sk-(?:(?!-----BEGIN )[A-Za-z0-9_-]){20,}|[rs]k_(?:live|test|sb)_[A-Za-z0-9_]{12,}`

/** Names whose value is a credential, after camelCase is folded to snake_case. */
const SECRET_NAME =
  /(^|_)(secret|secrets|password|passwd|passphrase|token|credential|credentials|ciphertext|encrypted|bearer|apikey|privatekey|cookie)(_|$)|api_?key|private_?key|(key|secret|token|password|challenge|state|nonce|credential)_(hash|digest)$/
/** Usage counters that merely mention tokens. */
const TOKEN_METRIC = /token_(count|counts|usage|budget|limit|cost)$|^(input|output|total|max|prompt|completion|reasoning|cached)_tokens?$/

function snake(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[-\s.]+/g, '_')
    .toLowerCase()
}

/** True when a column or JSON key named `name` holds a credential. */
export function isSecretName(name: string): boolean {
  const folded = snake(name)
  if (TOKEN_METRIC.test(folded)) return false
  return SECRET_NAME.test(folded)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export interface SecretScanner {
  /** Replace credential-shaped substrings. Returns the count replaced. */
  maskText(text: string): { text: string; count: number }
  /** Redact a row or any JSON value: credential names and credential values. */
  redactValue(value: unknown): { value: unknown; count: number }
  /** A same-length byte masker for file contents. `onMask` receives each count. */
  maskBytes(onMask: (count: number) => void): TransformStream<Uint8Array, Uint8Array>
}

/**
 * Build the scanner for one export. `knownSecrets` are exact values the product
 * holds (its own API keys, the workspace's sandbox key) that must never appear,
 * whatever their shape. Values shorter than 8 characters are ignored.
 */
export function createSecretScanner(options: { knownSecrets?: readonly string[] } = {}): SecretScanner {
  const known = [...new Set(options.knownSecrets ?? [])]
    .filter((s) => typeof s === 'string' && s.length >= 8)
    .sort((a, b) => b.length - a.length)
  const pattern = (formats: string) => new RegExp([...known.map(escapeRegExp), formats, GLUED_KEY].join('|'), 'g')

  function maskText(text: string): { text: string; count: number } {
    let count = 0
    const out = text.replace(pattern(KEY_FORMATS), () => {
      count += 1
      return REDACTED
    })
    return { text: out, count }
  }

  function redactJson(value: unknown, depth: number): { value: unknown; count: number } {
    if (typeof value === 'string') {
      const masked = maskText(value)
      return { value: masked.text, count: masked.count }
    }
    if (depth > 64 || value === null || typeof value !== 'object') return { value, count: 0 }
    let count = 0
    if (Array.isArray(value)) {
      const out = value.map((item) => {
        const result = redactJson(item, depth + 1)
        count += result.count
        return result.value
      })
      return { value: out, count }
    }
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      if (isSecretName(key) && item !== null && item !== '' && typeof item !== 'boolean') {
        out[key] = REDACTED
        count += 1
        continue
      }
      const result = redactJson(item, depth + 1)
      out[key] = result.value
      count += result.count
    }
    return { value: out, count }
  }

  function redactValue(value: unknown): { value: unknown; count: number } {
    if (typeof value === 'string') {
      const trimmed = value.trimStart()
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(value) as unknown
          const result = redactJson(parsed, 0)
          return result.count ? { value: JSON.stringify(result.value), count: result.count } : { value, count: 0 }
        } catch {
          // Not JSON; scan it as text.
        }
      }
      const masked = maskText(value)
      return { value: masked.text, count: masked.count }
    }
    if (value instanceof Uint8Array || value instanceof ArrayBuffer) return { value, count: 0 }
    return redactJson(value, 0)
  }

  function maskBytes(onMask: (count: number) => void): TransformStream<Uint8Array, Uint8Array> {
    // Keep a tail so a credential split across two chunks is seen whole.
    const window = 8192
    const maxCarry = 65536
    let carry = new Uint8Array(0)

    function scan(buffer: Uint8Array, final: boolean): number {
      const text = decodeBytes(buffer)
      const regex = pattern(KEY_FORMATS_IN_BYTES)
      let emitEnd = final ? buffer.length : Math.max(0, buffer.length - window)
      let masked = 0
      for (let match = regex.exec(text); match; match = regex.exec(text)) {
        const start = match.index
        const end = start + match[0].length
        if (match[0].length === 0) {
          regex.lastIndex += 1
          continue
        }
        // A private key whose end has not come yet, near enough to the end of the bytes to wait for it.
        const open = match[0].startsWith('-----BEGIN ') && !match[0].includes('-----END ') && buffer.length - start <= maxCarry
        if (!final && (end === buffer.length || start >= emitEnd || open)) {
          // Possibly truncated, or kept for the next chunk anyway; leave it for that one to see whole.
          emitEnd = Math.min(emitEnd, start)
          break
        }
        let stop = maskEnd(buffer, end)
        // Where a known secret ends is certain, whatever bytes follow: the mask covers all of it.
        if (stop < end) for (const secret of known) {
          const at = match[0].lastIndexOf(secret)
          if (at >= 0) stop = Math.max(stop, start + at + secret.length)
        }
        buffer.fill(MASK_BYTE, start, stop)
        masked += 1
      }
      if (masked) onMask(masked)
      if (!final && buffer.length - emitEnd > maxCarry) emitEnd = buffer.length - window
      return emitEnd
    }

    // Decompressors emit small chunks. Scanning each one re-reads the carry
    // window, which cost 4x on 4 KiB chunks, so input is gathered into blocks.
    const block = 256 * 1024
    let pending: Uint8Array[] = []
    let pendingLength = 0

    function drain(controller: TransformStreamDefaultController<Uint8Array>, final: boolean) {
      const buffer = new Uint8Array(carry.length + pendingLength)
      buffer.set(carry, 0)
      let offset = carry.length
      for (const part of pending) {
        buffer.set(part, offset)
        offset += part.length
      }
      pending = []
      pendingLength = 0
      const emitEnd = scan(buffer, final)
      if (emitEnd > 0) controller.enqueue(buffer.slice(0, emitEnd))
      carry = buffer.slice(emitEnd)
    }

    return new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        pending.push(chunk)
        pendingLength += chunk.length
        if (pendingLength >= block) drain(controller, false)
      },
      flush(controller) {
        if (carry.length || pendingLength) drain(controller, true)
      },
    })
  }

  return { maskText, redactValue, maskBytes }
}

/**
 * Where the mask of a match that ends at `end` stops. In a database the bytes behind a row's last text belong to the next
 * row: its length and its number come first, one byte each in a short row, and can look like two more letters of a key.
 * Hidden, they would make the file unreadable. So with bytes that are not plain text close behind, the last two stay.
 */
function maskEnd(buffer: Uint8Array, end: number): number {
  const binary = buffer.subarray(end, end + 8).some((byte) => (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) || byte >= 0x7f)
  return binary ? end - 2 : end
}

/**
 * One UTF-16 code unit per byte, so string indexes are byte offsets. A native
 * windows-1252 decoder keeps that property and is several times faster; the
 * manual decode covers runtimes whose TextDecoder lacks it.
 */
const nativeLatin1 = (() => {
  try {
    const decoder = new TextDecoder('latin1')
    return decoder.decode(new Uint8Array([0x41, 0x80, 0xff])).length === 3 ? decoder : null
  } catch {
    return null
  }
})()

function decodeBytes(buffer: Uint8Array): string {
  if (nativeLatin1) return nativeLatin1.decode(buffer)
  let text = ''
  for (let i = 0; i < buffer.length; i += 8192) text += String.fromCharCode(...buffer.subarray(i, i + 8192))
  return text
}

/** Credential stores that are blanked wholesale inside a sandbox archive. */
const CREDENTIAL_FILES = [
  /(^|\/)\.git-credentials$/,
  /(^|\/)\.netrc$/,
  /(^|\/)\.pgpass$/,
  /(^|\/)\.npmrc$/,
  /(^|\/)\.pypirc$/,
  /(^|\/)\.docker\/config\.json$/,
  /(^|\/)\.aws\/credentials$/,
  /(^|\/)\.kube\/config$/,
  /(^|\/)\.config\/gh\/hosts\.ya?ml$/,
  /(^|\/)\.codex\/auth\.json$/,
  /(^|\/)\.claude\/\.credentials\.json$/,
  /(^|\/)opencode\/auth\.json$/,
  /(^|\/)\.ssh\/id_[^/]*$/,
]

export function isCredentialFile(path: string): boolean {
  const normalized = path.replace(/^\.\//, '')
  if (normalized.endsWith('.pub')) return false
  return CREDENTIAL_FILES.some((pattern) => pattern.test(normalized))
}
