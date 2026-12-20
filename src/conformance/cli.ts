#!/usr/bin/env node
/**
 * `agent-app-conformance` — the basics every deployed agent app must do, checked against its production origin:
 * sign in, read the served revision, and verify operator access. This command never starts a turn.
 * It prints one JSON line per check as the check ends: app, url, check, status, ms, and the cause of a failure.
 *
 *   agent-app-conformance --checks access --app-url https://gtm.tangle.tools --auth password --workspace "GTM release canary"
 *
 * The member comes from the environment so it never reaches a process listing:
 *   CONFORMANCE_EMAIL, CONFORMANCE_PASSWORD   the canary member (--email / --password are accepted but visible to `ps`)
 *   CONFORMANCE_OPERATOR_KEY                  optional: an operator key with operator:read;
 *                                             without one the signed-in member mints an hour-long key and revokes it
 *
 * Options:
 *   --checks access          explicit for pinned callers. Older CLIs reject it before signing in.
 *   --app-url <origin>        required
 *   --app <label>             names the app in each line (default: the origin's first host label)
 *   --auth password|sso       how the member signs in (default password); sso goes through Tangle Platform
 *   --workspace <id|name>     the chosen workspace (default: the key's only workspace)
 *   --expect-revision <sha>   fail unless the served revision matches
 *
 * Exits 0 when every check passes, 1 when any fails or is blocked, 2 on a usage error.
 */
import { invokedAsScript } from '../signoff/invoked-as-script.js'
import { checkDeployedApp, type ConformanceOptions } from './run.js'
import type { SignInMode } from './session.js'

const VALUE_FLAGS = new Set(['--checks', '--app-url', '--app', '--auth', '--email', '--password', '--workspace', '--expect-revision'])

function parseConformanceArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): ConformanceOptions {
  const flags = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 1) {
    const [flag = '', inline] = argv[index]!.split(/=(.*)/s, 2)
    if (!VALUE_FLAGS.has(flag)) throw new Error(`unknown option ${argv[index]}`)
    const value = inline ?? argv[++index]
    if (value === undefined || value === '') throw new Error(`${flag} needs a value`)
    flags.set(flag, value)
  }
  const url = flags.get('--app-url')
  if (!url) throw new Error('--app-url is required')
  let origin: URL
  try { origin = new URL(url) } catch { throw new Error(`--app-url is not a URL: ${url}`) }
  if (origin.protocol !== 'https:') throw new Error('--app-url must be an https origin')
  const checks = flags.get('--checks') ?? 'access'
  if (checks !== 'access') throw new Error('Only --checks access is supported. Exercise turns with the synthetic Worker fixture.')
  const mode = flags.get('--auth') ?? 'password'
  if (mode !== 'password' && mode !== 'sso') throw new Error('--auth is password or sso')
  const email = flags.get('--email') ?? env.CONFORMANCE_EMAIL?.trim()
  const password = flags.get('--password') ?? env.CONFORMANCE_PASSWORD
  const operatorKey = env.CONFORMANCE_OPERATOR_KEY?.trim()
  return {
    app: flags.get('--app') ?? origin.hostname.split('.')[0]!,
    origin: origin.origin,
    checks,
    ...(email && password ? { member: { mode: mode as SignInMode, email, password } } : {}),
    ...(operatorKey ? { operatorKey } : {}),
    ...(flags.has('--workspace') ? { workspace: flags.get('--workspace')! } : {}),
    ...(flags.has('--expect-revision') ? { expectRevision: flags.get('--expect-revision')! } : {}),
  }
}

async function main(): Promise<number> {
  let options: ConformanceOptions
  try {
    options = parseConformanceArgs(process.argv.slice(2))
    const results = await checkDeployedApp({ ...options, onResult: result => process.stdout.write(`${JSON.stringify(result)}\n`) })
    return results.length > 0 && results.every(result => result.status === 'pass') ? 0 : 1
  } catch (error) {
    console.error(`agent-app-conformance: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
}

if (invokedAsScript(import.meta.url, process.argv[1])) {
  main().then(code => process.stdout.write('', () => process.exit(code)))
}
