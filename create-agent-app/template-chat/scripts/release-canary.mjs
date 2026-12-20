#!/usr/bin/env node
// Signoff runs the generated Worker with scripted Router and Sandbox peers.
// On the deployed origin verify signed lock reads, session creation and persisted thread access.
export const base = process.env.CANARY_URL?.trim().replace(/\/+$/, '')
const email = process.env.CANARY_EMAIL?.trim()
const password = process.env.CANARY_PASSWORD

function refuse(message) {
  console.error(`canary: ${message}`)
  process.exit(1)
}

if (!base || !email || !password) {
  refuse('set CANARY_URL, CANARY_EMAIL and CANARY_PASSWORD; a release with no canary is unverified')
}

// Check admission before sign-in.
await import('./check-chat.mjs')

async function signIn() {
  const post = (path, body) => fetch(`${base}${path}`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body),
  })
  let response = await post('/api/auth/sign-in/email', { email, password })
  // The first release creates the canary member; every later one signs it in.
  if (response.status === 401) response = await post('/api/auth/sign-up/email', { email, password, name: 'Release canary' })
  if (!response.ok) refuse(`sign-in answered ${response.status}`)
  const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  if (!cookie) refuse('sign-in returned no session cookie')
  return cookie
}

export const cookie = await signIn()
const response = await fetch(`${base}/api/threads?limit=1`, {
  headers: { cookie }, redirect: 'error', signal: AbortSignal.timeout(30_000),
})
const page = response.ok ? await response.json().catch(() => null) : null
if (!Array.isArray(page?.threads) || !Number.isSafeInteger(page.total) || page.total < page.threads.length) {
  refuse(`authenticated thread listing missing or invalid (HTTP ${response.status})`)
}
console.log('canary access PASS')
