import { base64UrlEncode } from '../crypto'

/** Your own encryption, such as `encryptBytes` and `decryptBytes` from `/crypto` with one key. */
export interface ReachSeal {
  encrypt(bytes: ArrayBuffer): Promise<ArrayBuffer>
  decrypt(bytes: ArrayBuffer): Promise<ArrayBuffer>
}

const SEALED = 'sealed:'
const whole = (bytes: Uint8Array) => bytes.slice().buffer as ArrayBuffer
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, index) => byte === b[index])

/** The one way in and out of what is kept, so everything is sealed or nothing is. */
export function createVault(seal?: ReachSeal) {
  if (seal && (typeof seal.encrypt !== 'function' || typeof seal.decrypt !== 'function')) throw new Error('reach: seal needs both encrypt and decrypt.')
  let sure: Promise<void> | undefined
  /** Before anything is kept: does it change the bytes, and give them back? */
  const check = (use: ReachSeal) => sure ??= (async () => {
    const probe = new TextEncoder().encode('reach'), closed = await use.encrypt(whole(probe))
    if (same(new Uint8Array(closed), probe) || !same(new Uint8Array(await use.decrypt(closed)), probe)) throw new Error('reach: seal does not give back what it was given, or does not change it. Nothing was kept.')
  })().catch((error) => { sure = undefined; throw error })
  const close = async (bytes: Uint8Array) => { if (!seal) return bytes; await check(seal); return new Uint8Array(await seal.encrypt(whole(bytes))) }
  const open = async (bytes: Uint8Array) => { if (!seal) throw new Error('reach: this was sealed. Give createReach the same seal.'); return new Uint8Array(await seal.decrypt(whole(bytes))) }
  return {
    sealed: Boolean(seal), close, open,
    async write(value: unknown): Promise<string> {
      const text = JSON.stringify(value)
      return seal ? SEALED + base64UrlEncode(await close(new TextEncoder().encode(text))) : text
    },
    async read<T>(kept: string): Promise<T> {
      if (!kept.startsWith(SEALED)) return JSON.parse(kept) as T
      const bytes = Uint8Array.from(atob(kept.slice(SEALED.length).replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0))
      return JSON.parse(new TextDecoder().decode(await open(bytes))) as T
    },
  }
}
export type ReachVault = ReturnType<typeof createVault>
