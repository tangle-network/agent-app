import { expect, it } from 'vitest'
import { chatTurnFields, ChatTurnInputError, createChatTurnRoutes } from '../../src/chat-routes/index'
import { createMemoryTurnEventStore } from '../../src/stream/index'

const fields = chatTurnFields({
  workspaceId: (sent) => {
    if (typeof sent !== 'string') throw new ChatTurnInputError('Missing workspaceId')
    return sent
  },
  planMode: (sent) => sent === true,
})

/** One turn through the route, up to `authorize`, which keeps what it was given and refuses. */
async function send(body: Record<string, unknown>, named = true) {
  const seen: Array<{ workspace: string; plan: boolean; names: string[] }> = []
  const logged: string[] = []
  const routes = createChatTurnRoutes({
    projectId: 'turn-fields', turnStore: createMemoryTurnEventStore(), turnTrace: false, ...(named ? { fields } : {}),
    store: { listMessages: async () => [], appendMessage: async () => ({ id: 'message' }) },
    authorize: async (args) => {
      // @ts-expect-error a field of the app's own is read through `fields`
      void args.body?.workspaceId
      const own = fields.of(args.body)
      const workspace: string = own.workspaceId
      seen.push({ workspace, plan: own.planMode, names: Object.keys(args.body ?? {}).sort() })
      return { ok: false, response: new Response(null, { status: 403 }) }
    },
    produce: { router: async () => { throw new Error('no turn runs here') } },
    log: (message, meta) => { logged.push(JSON.stringify([message, meta])) },
  })
  const response = await routes.turn(new Request('http://app.test/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ threadId: 'thread', content: 'Hello', ...body }),
  }))
  return { status: response.status, text: await response.text(), seen, logged }
}

it("gives an app its own fields, checked, and leaves out what nobody named", async () => {
  const first = await send({ workspaceId: 'w1', planMode: 'yes', draftNote: 'a private note', 'odd name!': 1 })
  expect(first.seen).toEqual([{ workspace: 'w1', plan: false, names: ['content', 'mentions', 'planMode', 'threadId', 'workspaceId'] }])
  expect(first.logged).toHaveLength(1)
  expect(first.logged[0]).toContain('draftNote')
  expect(first.logged[0]).not.toMatch(/private|odd/)
  expect((await send({ workspaceId: 'w1', draftNote: 'again' })).logged).toEqual([])
})

it('passes every field on, and names it once, while the app names none', async () => {
  const sent = await send({ workspaceId: 'w1', caseNote: 'a private note' }, false)
  expect(sent.seen[0]?.names).toContain('caseNote')
  expect(sent.logged).toHaveLength(1)
  expect(sent.logged[0]).toContain('caseNote')
  expect(sent.logged[0]).not.toMatch(/private|left out/)
})

it('refuses a turn whose field fails its check before the app sees it', async () => {
  const refused = await send({ workspaceId: 7 })
  expect(refused).toMatchObject({ status: 400, seen: [] })
  expect(refused.text).toContain('Missing workspaceId')
})

it('refuses a name the turn request already has', () => {
  expect(() => chatTurnFields({ threadId: String })).toThrow('threadId')
})
