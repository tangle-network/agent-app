/** What the chat agent can see and do. It has the person's own access, and no way to approve. */

import type { RouterTurnTool } from '@tangle-network/agent-app/runtime'
import { companyAccess, type Member } from './companies'
import { work } from './index'

const string = (description: string) => ({ type: 'string', description })
const COMPANY = string('The company id from list_work. Leave it out when the person has one company.')

export function workTools(DB: D1Database, origin: string, userId: string, turnId: string): RouterTurnTool[] {
  const access = companyAccess(DB)
  const { routes, service } = work(DB)
  const user = { id: userId, email: '' }
  const link = (companyId: string, taskId: string) => `${origin}/?view=work&company=${companyId}&task=${encodeURIComponent(taskId)}`
  const refusal = (error: string) => ({ error })

  async function member(companyId: unknown): Promise<Member | null> {
    if (typeof companyId === 'string' && companyId) return access.member(companyId, user)
    const companies = await access.list(userId)
    return companies.length === 1 ? access.member(companies[0]!.id, user) : null
  }

  return [{
    name: 'list_work', effect: 'lookup',
    description: 'The open work in every company this person belongs to, with what each piece needs from a person and its link. Use it for "what needs me" and before answering about any bill.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      return Promise.all((await access.list(userId)).map(async (company) => {
        const inbox = await routes.inbox((await access.member(company.id, user))!)
        return {
          companyId: company.id, company: company.name, needsYou: inbox.needsYou, thereIsMore: inbox.more,
          work: inbox.tasks.map((task) => ({ id: task.id, title: task.title, state: task.stateLabel, needsAPersonTo: task.ask, link: link(company.id, task.id) })),
        }
      }))
    },
  }, {
    name: 'read_work', effect: 'lookup',
    description: 'One piece of work in full: its figures, problems, what was checked and what happened.',
    inputSchema: { type: 'object', properties: { companyId: COMPANY, id: string('The work id from list_work.') }, required: ['id'], additionalProperties: false },
    async run(args) {
      const who = await member(args.companyId)
      const page = who && await routes.read(String(args.id), who)
      return page ? { ...page, link: link(who.workspaceId, page.task.id) } : refusal('That work was not found. Call list_work for the ids.')
    },
  }, {
    name: 'add_bill',
    description: 'Put a supplier bill the person gave you on file. The app checks the figures and a person approves it. Copy every figure exactly as written, even when it does not add up.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['supplier', 'reference', 'dueOn', 'currency', 'lines', 'total'],
      properties: {
        companyId: COMPANY, supplier: string('Who sent it.'), reference: string('The bill or invoice number on it.'), dueOn: string('YYYY-MM-DD.'),
        currency: string('Three letters, such as USD.'), total: string('The total on the bill, such as "1,240.00".'),
        lines: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['what', 'amount'], properties: { what: string('What it is for.'), amount: string('Such as "620.00". Tax is its own line.') } } },
      },
    },
    async run(args, { callId }) {
      const who = await member(args.companyId)
      if (!who) return refusal('Say which company this is for. Call list_work for the ids.')
      try {
        // A repeat of this call finds the same bill. The turn is in the key because models reuse call ids between turns.
        const started = await routes.start('bill', args, `chat-${turnId}-${callId ?? crypto.randomUUID()}`, who)
        if (!started.succeeded) return refusal(started.error)
        await service(who.workspaceId).tick({ taskId: started.value.id, limit: 5 })
        const page = await routes.read(started.value.id, who)
        return { id: started.value.id, state: page?.task.stateLabel, needsAPersonTo: page?.task.ask, details: page?.details, link: link(who.workspaceId, started.value.id) }
      } catch (error) {
        if (error instanceof Error && error.name === 'TaskInputError') return refusal(error.message)
        throw error
      }
    },
  }]
}
