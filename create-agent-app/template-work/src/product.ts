/**
 * src/product.ts — this app's own routes, chat tools and scheduled work.
 *
 *   GET  /api/companies                        the person's companies
 *   POST /api/companies                        make one
 *   *    /api/companies/:id/tasks[/:taskId]    the work (createTaskRoutes)
 *   PUT  /api/companies/:id/files              keep a file; GET /:fileId opens it
 *   *    /api/members                          list, invite, change and remove people
 *   GET  /api/invites?token=                   what an invitation is for
 *   POST /api/invites/accept                   join
 */

import type { RouterTurnTool } from '@tangle-network/agent-app/runtime'
import type { ChatApp } from './chat'
import type { AppEnv } from './env'
import { companyAccess, type User } from './work/companies'
import type { WorkEnv } from './work/env'
import { addFile, openFile } from './work/files'
import { work } from './work/index'
import { workTools } from './work/tools'

export interface ProductContext {
  env: AppEnv
  app: ChatApp
  waitUntil(work: Promise<unknown>): void
}

const notFound = () => Response.json({ error: 'This is not available.' }, { status: 404 })

/** Answer the app's own paths under `/api/`; null lets the Worker carry on. */
export async function productRoute(request: Request, context: ProductContext): Promise<Response | null> {
  const url = new URL(request.url)
  const [, api, area, ...rest] = url.pathname.split('/')
  if (api !== 'api' || !['companies', 'members', 'invites'].includes(area ?? '')) return null

  // A browser names the page a write came from. Refuse another site's.
  const origin = request.headers.get('origin')
  if (request.method !== 'GET' && origin && origin !== url.origin) return Response.json({ error: 'Not allowed.' }, { status: 403 })
  const session = await context.app.auth.getSession(request)
  if (!session) return Response.json({ error: 'Sign in first.' }, { status: 401 })
  const user: User = { id: session.user.id, email: session.user.email }
  const env = context.env as WorkEnv
  const access = companyAccess(env.DB)

  if (area === 'members') return access.members.handleMembersRequest(request, user)
  if (area === 'invites') {
    if (rest[0] === 'accept' && request.method === 'POST') {
      const body = await request.json().catch(() => null) as { token?: string } | null
      return access.members.acceptInvite({ ...(body?.token ? { token: body.token } : {}), actor: user })
    }
    return Response.json(await access.members.getInviteDetails({ token: url.searchParams.get('token') ?? '', currentUserEmail: user.email }))
  }

  const [companyId, part, id = '', extra] = rest
  if (!companyId) {
    if (request.method === 'GET') return Response.json({ companies: await access.list(user.id) })
    const body = await request.json().catch(() => null) as { name?: unknown } | null
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 120) return Response.json({ error: 'Name the company.' }, { status: 422 })
    return Response.json({ company: await access.create(name, user) }, { status: 201 })
  }
  const member = await access.member(companyId, user)
  if (!member || extra) return notFound()
  if (part === 'tasks') return work(env.DB).routes.handle(request, member, { path: id && `/${id}` })
  if (part === 'files' && request.method === 'PUT' && !id) return addFile(request, env, member)
  if (part === 'files' && request.method === 'GET') return openFile(env, member, id)
  return notFound()
}

/** What the chat model can look up and do for this signed-in person. */
export function productTools(env: AppEnv, userId: string, turnId: string): RouterTurnTool[] {
  return workTools(env.DB, new URL(env.BETTER_AUTH_URL).origin, userId, turnId)
}

/** Runs on the `[triggers] crons` in wrangler.toml: retries, reminders and deadlines nobody pressed a button for. */
export async function productSchedule(env: AppEnv): Promise<void> {
  const report = await work(env.DB).service().tick()
  if (report.errors.length) console.error('work tick', report.errors)
}
