// This read-only check can run by itself. It is also the first step of the
// release canary, which also requires an authenticated thread listing.
const base = process.env.CANARY_URL?.trim().replace(/\/+$/, '')
if (!base) {
  console.error('Set CANARY_URL to the deployed origin')
  process.exit(1)
}
const health = await fetch(`${base}/api/health`, {
  redirect: 'manual', signal: AbortSignal.timeout(20_000),
}).catch(() => null)
if (!health?.ok || (await health.json().catch(() => null))?.chatLock !== 'ready') {
  console.error(`chat lock check failed (${health?.status ?? 'unreachable'}). Verify TURN_STREAM and TURN_STREAM_AUTH_SECRET on the deployed Worker`)
  process.exit(1)
}
console.log('canary chat lock PASS')
