/**
 * The short code an agent shows its owner. 8 symbols from a 32-symbol alphabet
 * with no 0, 1, I or O: 40 bits, the same shape as `tangle auth login`.
 */

export const AGENT_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const AGENT_CODE_LENGTH = 8

/** 8 random bytes, each reduced to the alphabet by its low 5 bits: 256 = 8 × 32, so every symbol is equally likely. */
export function generateAgentCode(): string {
  const bytes = new Uint8Array(AGENT_CODE_LENGTH)
  crypto.getRandomValues(bytes)
  let code = ''
  for (const byte of bytes) code += AGENT_CODE_ALPHABET[byte & 31]
  return code
}

/** Strips everything but letters and digits and uppercases; null unless exactly 8 alphabet symbols remain. */
export function normalizeAgentCode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 64) return null
  const code = input.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  if (code.length !== AGENT_CODE_LENGTH) return null
  for (const ch of code) if (!AGENT_CODE_ALPHABET.includes(ch)) return null
  return code
}

/** WDJBMJHT → WDJB-MJHT. */
export function formatAgentCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`
}
