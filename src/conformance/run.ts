import { readRevision } from './revision.js'
import { Failure, signIn, type MemberSession, type SignInMode } from './session.js'
import { mintKey, openOperatorAccess, revokeKey, type ComputerProof } from './operator-access.js'

export type CheckName = 'sign-in' | 'revision' | 'operator-access' | 'plain-turn' | 'computer-turn' | 'key-revoke'

/**
 * One check's verdict. `blocked` means an earlier check it depends on failed, so nothing was measured; a blocked
 * check fails the run like a failed one, and its cause names the check that blocked it.
 */
export interface CheckResult {
  /** When the check started, ISO 8601. */
  at: string
  app: string
  url: string
  check: CheckName
  status: 'pass' | 'fail' | 'blocked'
  ms: number
  /** Why a failed or blocked check is not a pass. */
  cause?: string
  /** What the check observed, such as the revision or workspace. */
  detail?: string
}

export interface ConformanceOptions {
  /** The deployed command checks only access. Passing this explicitly also rejects old CLI versions. */
  checks?: 'access'
  /** A label for the result lines, e.g. `gtm`. */
  app: string
  /** The deployed origin, e.g. `https://gtm.tangle.tools`. */
  origin: string
  /** Only for a disposable HTTP fixture bound to 127.0.0.1. The CLI requires HTTPS. */
  allowHttpLoopback?: boolean
  /** The member that signs in. Required: sign-in is the first thing a customer does. */
  member?: { mode: SignInMode; email: string; password: string }
  /** An operator key. Without one, the member mints a one-hour key for the requested scopes. */
  operatorKey?: string
  /** ID or exact name of the member's designated workspace. */
  workspace?: string
  /** @deprecated Deployed turn checks have been retired. Use synthetic Worker signoff. */
  computer?: ComputerProof | 'none'
  /** @deprecated Deployed turn checks have been retired. */
  computerModel?: string
  /** @deprecated Deployed turn checks have been retired. */
  fileDir?: string
  /** @deprecated Deployed turn checks have been retired. */
  computerRoot?: string
  /** @deprecated Deployed turn checks have been retired. */
  computerShell?: string
  /** @deprecated Deployed turn checks have been retired. */
  turnMs?: number
  /** Fail unless the served revision starts with, or is a prefix of, this. */
  expectRevision?: string
  /** Called with each result as it lands. */
  onResult?(result: CheckResult): void
}

function describe(error: unknown): string {
  if (error instanceof Failure) return error.message
  if (error instanceof Error) {
    const cause = error.cause as { code?: unknown } | undefined
    return `${error.name}: ${error.message}${typeof cause?.code === 'string' ? ` (${cause.code})` : ''}`
  }
  return String(error)
}

/** Runs the checks against one deployed app and returns every result, in the order they ran. */
export async function checkDeployedApp(options: ConformanceOptions): Promise<CheckResult[]> {
  if ((options.checks !== undefined && options.checks !== 'access')
    || [options.computer, options.computerModel, options.fileDir, options.computerRoot, options.computerShell, options.turnMs]
      .some(value => value !== undefined)) {
    throw new Error('Only --checks access is supported. Exercise turns with the synthetic Worker fixture.')
  }
  const origin = options.origin.replace(/\/+$/, '')
  const url = new URL(origin)
  const allowHttpLoopback = options.allowHttpLoopback === true && /^http:\/\/127\.0\.0\.1:[1-9]\d*$/.test(origin)
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash
    || (url.protocol !== 'https:' && !allowHttpLoopback)) {
    throw new Error('Conformance requires an HTTPS origin or an explicit loopback fixture')
  }
  const secrets = [options.member?.password, options.operatorKey].filter((value): value is string => Boolean(value && value.length >= 6))
  const redact = (text: string) => secrets.reduce((out, secret) => out.split(secret).join('[redacted]'), text)
  const results: CheckResult[] = []

  const record = (result: CheckResult) => {
    const clean = { ...result, ...(result.cause ? { cause: redact(result.cause) } : {}), ...(result.detail ? { detail: redact(result.detail) } : {}) }
    results.push(clean)
    options.onResult?.(clean)
  }
  /** Runs `body`; whatever it returns is the passing detail, whatever it throws is the cause. */
  async function check<T>(name: CheckName, body: () => Promise<{ value: T; detail?: string }>): Promise<T | undefined> {
    const at = new Date().toISOString()
    const started = Date.now()
    const base = { at, app: options.app, url: origin, check: name }
    try {
      const { value, detail } = await body()
      record({ ...base, status: 'pass', ms: Date.now() - started, ...(detail ? { detail } : {}) })
      return value
    } catch (error) {
      record({ ...base, status: 'fail', ms: Date.now() - started, cause: describe(error) })
      return undefined
    }
  }
  const blocked = (name: CheckName, because: string) =>
    record({ at: new Date().toISOString(), app: options.app, url: origin, check: name, status: 'blocked', ms: 0, cause: because })

  let session: MemberSession | undefined
  if (!options.member) {
    const at = new Date().toISOString()
    record({ at, app: options.app, url: origin, check: 'sign-in', status: 'fail', ms: 0, cause: 'no member is configured: give the canary member email and password' })
  } else {
    const member = options.member
    session = await check('sign-in', async () => {
      const signedIn = await signIn({ origin, ...member })
      return { value: signedIn.session, detail: signedIn.detail }
    })
  }

  await check('revision', async () => {
    const served = await readRevision(origin, options.expectRevision)
    return { value: served, detail: `${served.revision} (${served.source})` }
  })

  let minted: { id: string } | null = null
  if (!options.operatorKey && !session) {
    blocked('operator-access', 'blocked by sign-in: no operator key is configured, and the member did not sign in to mint one')
  } else {
    await check('operator-access', async () => {
      let secret = options.operatorKey
      if (!secret) {
        const created = await mintKey(session!)
        secrets.push(created.key)
        secret = created.key
        minted = { id: created.id }
      }
      const opened = await openOperatorAccess({ origin, key: secret, workspace: options.workspace, allowHttpLoopback })
      if (minted && opened.scopes.some(scope => scope !== 'operator:read')) {
        throw new Failure('the app granted more than the requested read-only scope')
      }
      return {
        value: opened,
        detail: `${minted ? 'a minted one-hour key' : 'the configured operator key'} reaches "${opened.workspace.name}" with ${opened.scopes.join(', ')}`,
      }
    })
  }

  // Revoke even when a workspace was missing or the app granted excess scope.
  const mintedKey = minted as { id: string } | null
  if (mintedKey && session) {
    const member = session
    await check('key-revoke', async () => {
      await revokeKey(member, mintedKey.id)
      return { value: true, detail: 'the minted key was revoked' }
    })
  }
  return results
}
