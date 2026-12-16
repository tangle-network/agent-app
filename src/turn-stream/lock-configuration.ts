/** Shared by the signer, receiver and admission seam. Keep a misconfigured
 * deployment out of the exception path before a turn can be dispatched. */
export function validTurnSecret(secret: unknown): secret is string {
  return typeof secret === 'string' && secret.length >= 32
}

export function unconfiguredLock() {
  return { acquired: false as const, response: Response.json({
    error: 'Durable turn locking is not configured', code: 'chat.lock_not_configured',
  }, { status: 503 }) }
}
