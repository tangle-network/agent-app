/**
 * Secret masking for every raw view of a tool call. Runs on the text before anything renders, so a bearer
 * header, a provider key or a secret-named JSON field never reaches the DOM, a copy button or a title attribute.
 *
 * The rules are the key formats every other mask here uses (`redact/key-formats.ts`), plus an `Authorization: Bearer`
 * header and the `dd1.` / `dd2.` token shape a product may issue its agent. Long hex ids are shortened for reading,
 * never hidden: they are references, not secrets.
 */
import { KEY_FORMATS } from '../../redact/key-formats'

/** What a masked span was. A product relabels them (Disco calls its bearer a "director token"). */
export type MaskKind = 'bearer' | 'token' | 'key' | 'secret'

/** A piece of masked text: plain text, a masked secret, or a long id shown short. */
export type MaskedPiece =
  | { kind: 'text'; text: string }
  | { kind: 'mask'; mask: MaskKind }
  | { kind: 'id'; id: string }

/** The masked text as pieces, plus how many secrets were masked and which kinds. */
export interface MaskResult {
  pieces: MaskedPiece[]
  count: number
  kinds: MaskKind[]
}

/** Labels shown on the mask chips. */
export type MaskLabels = Record<MaskKind, string>

export const DEFAULT_MASK_LABELS: MaskLabels = { bearer: 'bearer token', token: 'access token', key: 'API key', secret: 'secret' }

interface Rule {
  re: RegExp
  mask: MaskKind
  /** Capture group kept in front of the mask (the header name, the JSON key). */
  keep?: number
  /** Capture group kept after the mask (the JSON closing quote). */
  tail?: number
}

const RULES: Rule[] = [
  // A header line or a curl -H argument. The value is a variable name or a literal: both are masked. Value classes
  // exclude the sentinels, so a value an earlier rule masked is never masked (or counted) twice.
  // A value ends where a private key begins: the last rule hides that one to its own end.
  { re: /(Authorization:\s*Bearer\s+)((?:(?!-----BEGIN )[^\s"'\\])+)/gi, mask: 'bearer', keep: 1 },
  { re: /(\bBearer\s+)((?:dd[12]\.|sk-|ghp_|gho_|xox[bp]-|eyJ)(?:(?!-----BEGIN )[^\s"'\\]){8,})/g, mask: 'bearer', keep: 1 },
  { re: /\bdd[12]\.(?:(?!-----BEGIN )[A-Za-z0-9_\-.]){12,}/g, mask: 'token' },
  {
    re: /("(?:[a-z_]*_)?(?:token|secret|password|api_?key|authorization|access_?key|private_?key)"\s*:\s*")((?:[^"\\\u0000-\u0003]|\\.)+)(")/gi,
    mask: 'secret', keep: 1, tail: 3,
  },
  { re: /\b((?:[A-Z][A-Z0-9_]*_)?(?:TOKEN|SECRET|PASSWORD|API_KEY)=)((?!-----BEGIN )[^\s$"'\u0000-\u0003](?:(?!-----BEGIN )[^\s"'\u0000-\u0003]){7,})/g, mask: 'secret', keep: 1 },
  // Last: a key inside a named field's value must not stop that rule from hiding the whole value.
  // The view also hides shorter "sk-" values. An export leaves those alone: notebooks use such names for styles.
  { re: new RegExp(String.raw`${KEY_FORMATS}|\bsk-(?:(?!-----BEGIN )[A-Za-z0-9_-]){16,}`, 'g'), mask: 'key' },
]

const START = '\u0000'
const SEP = '\u0001'
const ID_START = '\u0002'
const ID_END = '\u0003'
const LONG_ID = /\b[a-f0-9]{32,64}\b/g

/** Mask `text` and split it into pieces. Sentinels are stripped from the input first, so text that carries them
 *  cannot forge a piece. */
export function maskSecrets(text: string): MaskResult {
  let out = String(text).replace(/[\u0000-\u0003]/g, '')
  let count = 0
  const kinds = new Set<MaskKind>()
  for (const rule of RULES) {
    out = out.replace(rule.re, (...match: unknown[]) => {
      count++
      kinds.add(rule.mask)
      const keep = rule.keep ? String(match[rule.keep] ?? '') : ''
      const tail = rule.tail ? String(match[rule.tail] ?? '') : ''
      return `${keep}${START}${rule.mask}${SEP}${tail}`
    })
  }
  out = out.replace(LONG_ID, (id) => `${ID_START}${id}${ID_END}`)
  const pieces: MaskedPiece[] = []
  const token = /\u0000(bearer|token|key|secret)\u0001|\u0002([a-f0-9]+)\u0003/g
  let last = 0
  for (const m of out.matchAll(token)) {
    const at = m.index ?? 0
    if (at > last) pieces.push({ kind: 'text', text: out.slice(last, at) })
    if (m[1]) pieces.push({ kind: 'mask', mask: m[1] as MaskKind })
    else if (m[2]) pieces.push({ kind: 'id', id: m[2] })
    last = at + m[0].length
  }
  if (last < out.length) pieces.push({ kind: 'text', text: out.slice(last) })
  return { pieces, count, kinds: [...kinds] }
}

/** "a7d4d2…9a18": a long id shortened for reading. */
export function shortId(id: string): string {
  return id.length > 16 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id
}

/** Masked text as one plain string, for a copy button or an inline chip: each secret becomes `[label]`, ids stay
 *  whole so a copied command still names the same records. */
export function maskedString(result: MaskResult, labels: MaskLabels = DEFAULT_MASK_LABELS): string {
  return result.pieces.map((p) => (p.kind === 'text' ? p.text : p.kind === 'id' ? p.id : `[${labels[p.mask]}]`)).join('')
}

/** One-line masked text for a summary chip: secrets as `[label]`, long ids shortened. */
export function maskInline(text: string, labels: MaskLabels = DEFAULT_MASK_LABELS): string {
  return maskSecrets(text).pieces
    .map((p) => (p.kind === 'text' ? p.text : p.kind === 'id' ? shortId(p.id) : `[${labels[p.mask]}]`))
    .join('')
}
