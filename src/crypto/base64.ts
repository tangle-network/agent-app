/** Decode base64 with `atob`. `Buffer.from` SKIPS characters outside the alphabet, so a corrupt
 *  payload would decode to something plausible instead of throwing. */
export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}
