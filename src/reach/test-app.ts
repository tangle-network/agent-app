// The module over real SQLite, for its own tests. Only the mail service and the phone line are stand-ins.
import { sqliteD1 } from '../../tests/launch-invariants/sqlite-d1'
import { createR2ObjectStore, type R2LikeBucket } from '../object-store'
import {
  createEmailSender, createReach, createReachPage, REACH_D1_SCHEMA_SQL,
  type InboundReach, type NewReach, type ReachBefore, type ReachEvent, type ReachMailClient, type ReachMessage, type ReachNotice, type ReachOptions, type ReachOutcome, type ReachReceived, type ReachRequest,
} from './index'

export const HOUR = 3_600_000
export const DAY = 24 * HOUR
/** Noon in New York. */
export const NOON = Date.UTC(2027, 0, 12, 17)
export const PDF = new TextEncoder().encode('%PDF-1.7\nlast year\n%%EOF')
export const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
export const origin = 'https://app.example'

export const dana = { id: 'p_dana', name: 'Dana Ruiz', timezone: 'America/New_York', addresses: { email: 'Dana@Example.com', sms: '+1 (202) 555-0142', whatsapp: '+12025550142' } }
export const ask: NewReach = {
  workspaceId: 'ws_a', from: 'Harbor Tax', title: 'Last year’s tax return', person: dana, channel: 'email', record: { client: 'c_12', year: '2026' }, separate: true,
  asks: [{ id: 'return', kind: 'file', label: 'Your 2025 return', accept: ['application/pdf', 'image/*'] }],
}

function bucket() {
  const files = new Map<string, Uint8Array>()
  const r2: R2LikeBucket = {
    put: async (key, value) => void files.set(key, new Uint8Array(await new Response(value as BodyInit).arrayBuffer())),
    get: async (key) => { const bytes = files.get(key); return bytes ? { size: bytes.length, body: new Response(bytes as BodyInit).body! } : null },
    head: async (key) => files.has(key) ? { size: files.get(key)!.length } : null,
    delete: async (key) => void files.delete(key),
  }
  return { files, objects: createR2ObjectStore({ bucket: r2 }) }
}

export function app(options: Partial<ReachOptions> = {}) {
  const store = sqliteD1(REACH_D1_SCHEMA_SQL), { files, objects } = bucket()
  const mail: Parameters<ReachMailClient['send']>[] = [], texts: ReachMessage[] = [], notices: ReachNotice[] = [], events: ReachEvent[] = []
  const answers: { request: ReachRequest; received: ReachReceived[]; filer: string }[] = [], members = new Set(['u_ana', 'u_ben'])
  const time = { now: NOON }
  const outcome = { next: (_message: ReachMessage): ReachOutcome => ({ state: 'sent', providerId: `t_${texts.length}`, costMicros: 7_900 }) }
  const phone = { send: async (message: ReachMessage) => { texts.push(message); return outcome.next(message) } }
  const every: ReachOptions = {
    db: store.d1, objects, linkUrl: (token) => `${origin}/r/${token}`, now: () => time.now,
    senders: {
      email: createEmailSender({ from: 'Harbor Tax <ask@app.example>', product: { name: 'Books Agent', url: origin }, replyDomain: 'in.app.example',
        client: { send: async (...sent) => { mail.push(sent); return { id: `m_${mail.length}` } } } }),
      sms: phone, whatsapp: phone,
    },
    onAnswer: async (request, received, filer) => void answers.push({ request, received, filer }),
    canFile: async (userId) => members.has(userId), notify: async (notice) => void notices.push(notice), onEvent: (event) => events.push(event), ...options,
  }
  const reach = createReach(every)
  const page = createReachPage({ reach, name: 'Books Agent' })
  const visit = (url: string, init?: RequestInit) => page(new Request(url, init), new URL(url).pathname.split('/').at(-1)!)
  const kit = {
    reach, options: every, files, mail, texts, notices, events, answers, members, time, outcome, visit,
    async ask(input: Partial<NewReach> = {}) {
      const drafted = await reach.draft({ ...ask, ...input }, 'u_ana')
      if (!drafted.succeeded) throw new Error(drafted.error)
      return drafted.value.request
    },
    async send(input: Partial<NewReach> = {}) {
      const request = await this.ask(input), approved = await reach.approve(request, { contentHash: request.contentHash, by: 'u_ana' })
      if (!approved.succeeded) throw new Error(approved.error)
      return approved.value.request
    },
    /** Changes a request that already went out, and approves the change. */
    async change(request: ReachRequest, changes: Partial<NewReach>) {
      const next = await reach.revise(request, changes, 'u_ana')
      if (!next.succeeded) throw new Error(next.error)
      const approved = await reach.approve(request, { contentHash: next.value.request.change!.contentHash, by: 'u_ana' })
      if (!approved.succeeded) throw new Error(approved.error)
      return approved.value.request
    },
    /** Dana's own yes, and the text that proves it is that phone. */
    async agree(workspaceId = 'ws_a', personId = 'p_dana', channel: 'sms' | 'whatsapp' = 'sms') {
      await reach.allow({ workspaceId, personId, channel, address: '+12025550142', wording: 'Harbor Tax may text me about my return.', source: 'form 7', at: time.now })
      await reach.receive({ externalId: `yes-${crypto.randomUUID()}`, workspaceId, channel, from: '+12025550142', at: time.now, text: 'Yes' })
    },
    /** Everything that waits, as someone who may see all of it. */
    held: async (page?: { limit?: number; before?: ReachBefore }) => (await reach.held({ workspaceId: 'ws_a', by: 'u_ana' }, page)).map(({ item }) => item),
    state: async (request: ReachRequest) => (await reach.get(request))!.request,
    url: () => mail.at(-1)![0].text.match(/https:\/\/app\.example\/r\/[\w-]+/)![0],
    /** Presses Send on the page, as a browser would. */
    async submit(url: string, fields: Record<string, string | [string, Uint8Array]>, submission?: string) {
      const form = new FormData()
      form.set('submission', submission ?? /name="submission" value="([^"]+)"/.exec(await (await visit(url)).text())?.[1] ?? 'none')
      for (const [name, value] of Object.entries(fields)) form.append(name, typeof value === 'string' ? value : new File([value[1] as BlobPart], value[0]))
      const body = new Response(form), bytes = await body.arrayBuffer()
      const response = await visit(url, { method: 'POST', body: bytes, headers: { 'content-type': body.headers.get('content-type')!, 'content-length': String(bytes.byteLength) } })
      return { status: response.status, html: await response.text() }
    },
  }
  return Object.assign(store, kit)
}
export const text = (from: string, words: string, more: Partial<InboundReach> = {}): InboundReach =>
  ({ externalId: crypto.randomUUID(), workspaceId: 'ws_a', channel: 'sms', from, at: NOON + HOUR, text: words, ...more })
export const question: Partial<NewReach> = { channel: 'sms', title: 'Your filing status', asks: [{ id: 'status', kind: 'text', label: 'Single or married?' }] }
