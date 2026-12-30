/** Files a company keeps. Bytes go to the bucket; nobody outside the company can open one. */

import { createObjectUploadRoute, createR2ObjectStore } from '@tangle-network/agent-app/object-store'
import type { WorkEnv } from './env'
import type { Member } from './companies'

export interface FileRow { id: string; name: string; type: string; size: number }

export async function findFile(DB: D1Database, companyId: string, id: string): Promise<(FileRow & { object_key: string }) | null> {
  return DB.prepare('SELECT id, name, type, size, object_key FROM company_file WHERE id = ? AND company_id = ?').bind(id, companyId).first()
}

/** `PUT ?filename=` with the bytes as the body stores one file. */
export async function addFile(request: Request, env: WorkEnv, member: Member): Promise<Response> {
  if (member.role === 'view') return Response.json({ error: 'Your access is read-only.' }, { status: 403 })
  const store = createR2ObjectStore({ bucket: env.FILES })
  const put = createObjectUploadRoute({ store, authorize: async () => ({ ok: true, operatorId: member.workspaceId }) })
  const stored = await put(request)
  if (!stored.ok) return stored
  const { key, size, contentType } = await stored.json() as { key: string; size: number; contentType: string }
  const file: FileRow = { id: crypto.randomUUID(), name: new URL(request.url).searchParams.get('filename')!, type: contentType, size }
  try {
    await env.DB.prepare('INSERT INTO company_file (id, company_id, object_key, name, type, size, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(file.id, member.workspaceId, key, file.name, file.type, file.size, member.user.id, Date.now()).run()
  } catch (error) {
    await store.delete(key)
    throw error
  }
  return Response.json({ file }, { status: 201 })
}

/** Only pictures and PDFs open in the browser. Anything else downloads, so a stored page cannot run as this site. */
const OPENS = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp'])

export async function openFile(env: WorkEnv, member: Member, id: string): Promise<Response> {
  const file = await findFile(env.DB, member.workspaceId, id)
  const body = file && await createR2ObjectStore({ bucket: env.FILES }).get(file.object_key)
  if (!body) return Response.json({ error: 'This file is not available.' }, { status: 404 })
  const opens = OPENS.has(file.type)
  return new Response(body.stream(), { headers: {
    'Content-Type': opens ? file.type : 'application/octet-stream',
    'Content-Disposition': `${opens ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
  } })
}
