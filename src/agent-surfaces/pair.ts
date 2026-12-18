/**
 * The `pair` signup: an agent connects to its owner's account with a short
 * code the owner types in the product (`createAgentAccess` serves it). The
 * connect script writes the key with mode 0600 and never prints it.
 */

export interface PairSignupRole {
  id: string
  label: string
  /** What the role lets the agent do, as the guide tells the agent. */
  does: string
  scopes: readonly string[]
}

export interface PairSignup {
  kind: 'pair'
  /** Least access first. The guide asks the agent for the smallest it needs. */
  roles: readonly PairSignupRole[]
  /** Where the agent keeps its key, relative to its working directory (default `.<id>`). */
  stateDir?: string
  /** Defaults to /api/connect/start, /api/connect/poll, /connect and /agent-connect.mjs on the product origin. */
  paths?: { start?: string; poll?: string; verification?: string; script?: string }
}

export function pairPaths(origin: string, signup: PairSignup, id: string) {
  return {
    start: origin + (signup.paths?.start ?? '/api/connect/start'),
    poll: origin + (signup.paths?.poll ?? '/api/connect/poll'),
    verification: origin + (signup.paths?.verification ?? '/connect'),
    script: origin + (signup.paths?.script ?? '/agent-connect.mjs'),
    stateDir: signup.stateDir ?? `.${id}`,
  }
}

/** Step 1 of the setup guide for a `pair` product. */
export function pairSignupSection(config: { id: string; name: string; origin: string; apiKeyEnv: string }, signup: PairSignup): string[] {
  const paths = pairPaths(config.origin, signup, config.id)
  const script = paths.script.split('/').pop()!
  const least = signup.roles[0]?.id ?? 'reader'
  return [
    `## 1. Connect to your owner's ${config.name} (one code)`,
    '',
    `If \`${paths.stateDir}/api-key\` exists, run \`node ${script} wait\`. Exit 0 means you are connected; go to step 2.`,
    '',
    '1. Save the connect script into an empty private directory outside your project. It needs Node.js 18 or newer.',
    `   \`curl -fsSO ${paths.script}\``,
    '2. Ask for the smallest role your task needs:',
    ...signup.roles.map(role => `   - \`${role.id}\` ${role.does}`),
    '',
    `   \`node ${script} start --name "<your name, e.g. Claude Code>" --role ${least}\``,
    `3. Give your owner the line it prints, word for word: *Open ${paths.verification.replace(/^https:\/\//, '')} and enter WDJB-MJHT. The code works for 15 minutes.*`,
    `4. Run \`node ${script} wait\` until it exits 0.`,
    `   - Exit 3: your owner hasn't decided yet, or ${config.name} could not be reached. Run it again.`,
    '   - Exit 1: your owner declined, or the code expired. Tell your owner, and start again only if they ask.',
    `5. On exit 0 it prints *Connected to @owner on ${config.name} as Can read.* If that is not your owner's account, stop, tell them, and read or send nothing.`,
    `6. For each call, load the key without printing it: \`export ${config.apiKeyEnv}="$(cat ${paths.stateDir}/api-key)"\`. Never print, log, paste or commit it.`,
    '',
    'A later 401 means your owner disconnected you, or 30 days passed without use. Start again at step 2.',
  ]
}

/** The manifest's `signup` entry for a `pair` product. */
export function pairManifest(config: { id: string; origin: string }, signup: PairSignup) {
  const paths = pairPaths(config.origin, signup, config.id)
  return {
    kind: 'pair',
    start: `POST ${paths.start}`,
    poll: `POST ${paths.poll}`,
    verification_uri: paths.verification,
    script: paths.script,
    request: { name: 'string, 1-64 ASCII letters, digits, spaces and . _ ( ) -', role: signup.roles.map(role => role.id).join(' | ') },
    roles: signup.roles.map(role => ({ id: role.id, label: role.label, scopes: [...role.scopes] })),
    human_inputs: ['The owner types the code in their signed-in browser and chooses the access.'],
    key: { reuse: 'One key per agent. Disconnecting it in Settings ends it at once.', idle_days: 30, max_days: 365 },
  }
}

/**
 * The connect script an agent saves and runs: `start` and `wait`. Node 18+,
 * no dependencies. It is served from the product's own origin, so a checksum
 * would prove nothing; there is none.
 */
export function agentConnectScript(config: { id: string; name: string; origin: string }, signup: PairSignup): string {
  const paths = pairPaths(config.origin, signup, config.id)
  const script = paths.script.split('/').pop()!
  // The product name reaches comments and strings in the script; keep it to one plain line.
  const product = config.name.replace(/[^\w .()-]/g, '')
  // Specifiers are interpolated so the browser-safe subpath gate does not read script text as an import.
  return `#!/usr/bin/env node
// Connect this agent to its owner's ${product} with a one-time code.
//   node ${script} start --name <name> --role <${signup.roles.map(role => role.id).join('|')}> [--force]
//   node ${script} wait    (exit 0 connected, 3 still waiting or unreachable, 1 declined or expired)
// The key is written to ${paths.stateDir}/api-key with mode 0600 and never printed.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from ${JSON.stringify('node:fs')}
import { join } from ${JSON.stringify('node:path')}

const dir = ${JSON.stringify(paths.stateDir)}
const keyFile = join(dir, 'api-key')
const stateFile = join(dir, 'connect.json')
const [command, ...args] = process.argv.slice(2)
const option = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined }

// A new file opened exclusively at 0600, then renamed over the old one: the key never sits in a wider file
// and a planted symlink is replaced, not followed.
function save(file, text) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  const temp = file + '.' + process.pid + '.tmp'
  writeFileSync(temp, text, { mode: 0o600, flag: 'wx' })
  renameSync(temp, file)
}

function forget() {
  rmSync(keyFile, { force: true })
  rmSync(stateFile, { force: true })
  try { rmdirSync(dir) } catch {}
}

// A network failure is not an answer: it never reads as "declined".
async function post(url, init) {
  try {
    const response = await fetch(url, { method: 'POST', ...init, signal: AbortSignal.timeout(20000) })
    return { status: response.status, retryAfter: Number(response.headers.get('retry-after')) || 0, body: await response.json().catch(() => ({})) }
  } catch (error) {
    return { status: 0, retryAfter: 0, body: {} }
  }
}

if (command === 'start') {
  const name = option('--name'), role = option('--role') ?? ${JSON.stringify(signup.roles[0]?.id ?? 'reader')}
  if (!name) { console.error('Usage: node ${script} start --name <name> --role <role>'); process.exit(2) }
  if (existsSync(keyFile) && !args.includes('--force')) {
    console.error('Already started. Run \`node ${script} wait\`, or add --force to replace this connection.')
    process.exit(2)
  }
  const { status, body } = await post(${JSON.stringify(paths.start)}, {
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, role }),
  })
  if (status !== 200 || !body.api_key) { console.error('Could not start: ' + (body.error_description ?? body.error ?? status)); process.exit(1) }
  save(keyFile, body.api_key)
  save(stateFile, JSON.stringify({ interval: body.interval, expiresAt: Date.now() + body.expires_in * 1000, lastPollAt: Date.now() }))
  console.log(\`Open \${body.verification_uri.replace(/^https:\\/\\//, '')} and enter \${body.user_code}. The code works for 15 minutes.\`)
  console.log('Next: run \`node ${script} wait\`')
  process.exit(0)
}

if (command === 'wait') {
  if (!existsSync(keyFile)) { console.error('Not started. Run \`node ${script} start\` first.'); process.exit(1) }
  const key = readFileSync(keyFile, 'utf8').trim()
  const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { interval: 5 }
  let interval = state.interval ?? 5
  const deadline = Date.now() + Math.max(8000, interval * 1000 + 1000)
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))
  // A rerun waits out the interval since the last poll, so it is never answered slow_down.
  await pause((state.lastPollAt ?? 0) + interval * 1000 - Date.now())
  for (;;) {
    const { status, retryAfter, body } = await post(${JSON.stringify(paths.poll)}, { headers: { authorization: 'Bearer ' + key } })
    const polled = Date.now()
    if (status === 200 && body.status === 'connected') {
      const who = body.account?.handle ?? body.account?.name ?? 'your owner'
      const role = ${JSON.stringify(Object.fromEntries(signup.roles.map(role => [role.id, role.label])))}[body.role] ?? 'Custom access'
      console.log(\`Connected to \${who} on ${product} as \${role}.\`)
      process.exit(0)
    }
    if (body.error === 'access_denied' || body.error === 'expired_token') {
      forget()
      console.error(body.error === 'access_denied' ? 'Your owner declined.' : 'The code expired or this agent was disconnected.')
      process.exit(1)
    }
    const unreachable = status === 0 || status >= 500
    if (body.error === 'slow_down') interval = body.interval ?? interval + 5
    else if (status === 429) interval = Math.max(interval, retryAfter)
    else if (body.error !== 'authorization_pending' && !unreachable) { console.error('Unexpected answer: ' + status); process.exit(1) }
    if (Date.now() + interval * 1000 > deadline) {
      save(stateFile, JSON.stringify({ ...state, interval, lastPollAt: polled }))
      console.log(unreachable ? 'Could not reach ${product} just now. Run \`node ${script} wait\` again.' : 'Still waiting for your owner. Run \`node ${script} wait\` again.')
      process.exit(3)
    }
    await pause(interval * 1000)
  }
}

console.error('Usage: node ${script} start --name <name> --role <role> | wait')
process.exit(2)
`
}
