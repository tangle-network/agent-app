import { d1ToSqlAdapter, type SqlAdapter } from '@tangle-network/agent-gateway'
import {
  createInMemoryWorkProductStore, createWorkProductService, validateWorkProductVerdictBody,
  type WorkProductRecord,
} from '@tangle-network/agent-app/work-product'
import type { ChatApp } from './chat'
import type { AppEnv } from './env'
import { reviewLedger } from './review-ledger'
import { canExport } from './journey'
import task from '../task.json'

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } })
}
const missing = () => json({ error: 'Not found' }, 404)
const changed = () => json({ error: 'This review changed. Reload to see the latest version.' }, 409)
function receipt(row: WorkProductRecord) {
  return { id: row.id, version: row.version, status: row.status,
    copy: row.artifact?.content, note: row.history.at(-1)?.reviewNote, at: row.updatedAt }
}
async function audienceKey(id: string, name: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([id, name]))
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('')
}

// A review has a single author and one configured recipient. The model,
// gateway API key and client never choose that recipient or the acting user.
export async function reviews(request: Request, env: AppEnv, app: ChatApp, adapter?: SqlAdapter) {
  const session = await app.auth.getSession(request)
  if (!session) return json({ error: 'Sign in to continue.' }, 401)
  if (!task.review) return missing()
  const actor = session.user.id
  const reviewer = env.REVIEWER_USER_ID?.trim()
  const name = env.REVIEWER_NAME?.trim()
  const configured = !!(reviewer && name)
  const url = new URL(request.url)
  const read = request.method === 'GET'
  if (read && url.pathname === '/api/reviews/access') return json({
    inbox: configured && actor === reviewer, canShare: configured && actor !== reviewer,
    ...(reviewer && name && actor === reviewer ? { audience: await audienceKey(reviewer, name) } : {}),
  })
  if (!reviewer || !name) return missing()
  if (!read && (request.method !== 'POST' || request.headers.get('origin') !== new URL(env.BETTER_AUTH_URL).origin
      || request.headers.get('content-type')?.split(';')[0] !== 'application/json')) return missing()
  const sql = adapter ?? d1ToSqlAdapter(env.DB)
  const ledger = reviewLedger(sql, actor)
  const input: Record<string, unknown> | null = read ? {} : await request.json<Record<string, unknown>>().catch(() => null)
  if (!input || typeof input !== 'object' || Array.isArray(input)) return json({ error: 'Invalid request.' }, 400)

  const versionPath = /^\/api\/reviews\/([^/]+)\/versions\/([1-9]\d*)$/.exec(url.pathname)
  if (read && versionPath) {
    const version = Number(versionPath[2])
    if (!Number.isSafeInteger(version)) return missing()
    const record = await ledger.version(versionPath[1]!, version, reviewer)
    return record ? json(receipt(record)) : missing()
  }

  // Run the shared work-product transitions against a request-local copy.
  // Only the final snapshot and its audit events commit to D1, in one guarded
  // statement. No intermediate draft is visible, even on an interrupted POST.
  const plan = createInMemoryWorkProductStore()
  const service = createWorkProductService({ store: plan })
  if (url.pathname === '/api/reviews') {
    if (actor !== reviewer) return missing()
    if (read) return json({ items: (await ledger.inbox()).map(row => receipt(row.record)) })
    const choice = validateWorkProductVerdictBody(input)
    if (!choice.ok) return json({ error: choice.error }, 400)
    if (!choice.version || (choice.note?.length ?? 0) > 2000) return json({ error: 'Check the review version and note.' }, 400)
    const [row] = await ledger.inbox(choice.id)
    if (!row) return missing()
    await plan.insert(row.record)
    const result = await service.applyVerdict(row.record.id, {
      verdict: choice.verdict, expectedVersion: choice.version, reviewedBy: actor, note: choice.note,
    })
    if (!result.succeeded || !await ledger.append(row.sequence, result.value, plan.events(), reviewer)) return changed()
    return json(receipt(result.value))
  }

  const match = /^\/api\/reviews\/thread\/([^/]+)$/.exec(url.pathname)
  if (!match || actor === reviewer) return missing()
  let threadId: string
  try { threadId = decodeURIComponent(match[1]!) } catch { return missing() }
  const thread = await app.store.getThread(threadId)
  if (!thread || thread.workspaceId !== actor) return missing()
  const [recipient] = await sql.query<{ id: string }>('SELECT id FROM users WHERE id = ?', [reviewer])
  if (!recipient) return missing()
  const key = await audienceKey(reviewer, name)
  const previous = await ledger.own(threadId)
  if (previous && previous.reviewer !== reviewer) return changed()
  if (read) return json({ recipient: { name, key }, review: previous ? receipt(previous.record) : null })
  if (input.recipient !== key) return changed()
  const { copy, id, text, version } = input
  if (typeof copy !== 'string' || !copy.trim() || copy.length > 16000 ||
      typeof id !== 'string' || typeof text !== 'string' || typeof version !== 'number' ||
      !Number.isSafeInteger(version) || version < 0) return json({ error: 'Check the copy and version.' }, 400)
  // A lost success response can be retried without delivering another copy.
  if (previous?.record.version === version + 1 && previous.record.provenance.runId === id &&
      previous.record.artifact?.content === copy) return json(receipt(previous.record))
  if (version !== (previous?.record.version ?? 0) || (previous && previous.record.status !== 'changes_requested')) return changed()
  const last = await app.store.getMessage(id)
  if (!last || last.threadId !== threadId || !canExport(task, { id, text }, [last],
    !!(await app.turnStore.listRunning?.(threadId))?.length)) return changed()
  const provenance = { profileHash: await audienceKey('task', JSON.stringify(task)), runId: last.id,
    servingModels: last.model ? [last.model] : [], producedAt: last.createdAt.getTime() }
  if (previous) await plan.insert(previous.record)
  const draft = previous ? await service.reopen(previous.record.id) : { succeeded: true as const,
    value: await service.create({ workspaceId: actor, threadId, scopeKey: threadId, provenance }) }
  if (!draft.succeeded) return changed()
  const submitted = await service.submit(draft.value.id, {
    artifact: { kind: 'reviewed_copy', title: task.action, content: copy }, checks: [], provenance,
  })
  if (!submitted.succeeded || !await ledger.append(previous?.sequence ?? 0, submitted.value,
    plan.events(), reviewer, { id, text })) return changed()
  return json(receipt(submitted.value))
}
