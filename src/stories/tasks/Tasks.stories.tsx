/**
 * The work list and one task's page over the real routes and engine in memory:
 * every button works, and nothing here is a drawn state.
 */
import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, useState } from 'react'
import { createInMemoryTaskStore, createTaskRoutes, createTaskService, defineTaskKind, type TaskRole } from '../../tasks'
import { createTaskClient, TaskList, TaskPage, type TaskClient } from '../../tasks-react'

const letter = defineTaskKind({
  kind: 'letter', label: 'Letter', initial: 'writing',
  states: {
    writing: { label: 'Waiting for the address', needsPerson: 'Add the supplier’s address', on: { ready: 'sending' } },
    sending: { label: 'Ready to send', enter: ['send'], on: { 'send:done': 'sent', 'send:rejected': 'writing' } },
    sent: { label: 'Sent', terminal: 'succeeded' },
  },
  actions: { send: { label: 'Email to Northside Paper', external: true }, check: { label: 'Check it was sent' } },
  verify: { action: 'check', unmet: 'writing', signoff: true },
})

async function sample(role: TaskRole, answers: boolean, blocked?: string) {
  const store = createInMemoryTaskStore()
  const service = (workspaceId: string) => createTaskService({
    store, workspaceId, kinds: [letter],
    actions: {
      send: {
        prepare: async () => ({ to: 'accounts@northside.example', subject: 'Your January statement', text: 'Hello,\n\nPlease send the January statement. Two bills are missing from ours: NP-104 and NP-107.\n\nThank you' }),
        run: async () => { if (!answers) throw new Error('No answer came back') },
      },
      check: async () => ({ verdict: { met: true, gaps: [], evidence: [{ criterion: 0, text: 'Accepted by their mail server at 9:02' }] } }),
    },
  })
  const routes = createTaskRoutes({
    kinds: [letter], service, blocked: (_, payload) => payload ? blocked : null,
    start: { letter: ({ title }) => ({ title: String(title), goal: 'The statement arrives.', acceptance: ['The email was accepted'] }) },
  })
  const as = (who: TaskRole) => createTaskClient('https://story.test/tasks', (url, init) => {
    const request = new Request(url as string, init)
    return routes.handle(request, { workspaceId: 'one', role: who, actor: { type: 'person', id: 'ana' } }, { path: new URL(request.url).pathname.replace('/tasks', '') })
  })
  const { id } = await as('decide').start('letter', { title: 'Ask Northside Paper for the January statement' }, 'story-one')
  await as('decide').start('letter', { title: 'Ask Oak Binding for a corrected bill' }, 'story-two')
  await service('one').dispatch(id, 'ready', { idempotencyKey: 'story', actor: { type: 'person', id: 'ana' } })
  await service('one').tick({ taskId: id })
  return { client: as(role), id }
}

function Demo({ role = 'decide', answers = true, blocked, list = false }: { role?: TaskRole; answers?: boolean; blocked?: string; list?: boolean }) {
  const [ready, setReady] = useState<{ client: TaskClient; id: string }>()
  useEffect(() => { void sample(role, answers, blocked).then(setReady) }, [role, answers, blocked])
  if (!ready) return null
  return (
    <div className="mx-auto max-w-3xl bg-card">
      {list ? <TaskList client={ready.client} hrefFor={(task) => `#${task.id}`} /> : <TaskPage client={ready.client} taskId={ready.id} />}
    </div>
  )
}

const meta: Meta<typeof Demo> = { title: 'Tasks/Work', component: Demo, parameters: { layout: 'fullscreen' } }
export default meta
type Story = StoryObj<typeof Demo>

/** What needs a person is first, with the one thing they must do. */
export const List: Story = { args: { list: true } }
/** The exact email, and nothing has gone out. Edit it, approve it, then accept the result. */
export const Approval: Story = {}
/** It says why before anyone presses. */
export const CannotGo: Story = { args: { blocked: 'They asked us to stop emailing this address.' } }
/** Someone who prepares but does not approve. */
export const WithoutApproval: Story = { args: { role: 'work' } }
/** Approve it: no receipt comes back, so a person says whether it happened. */
export const NoReceipt: Story = { args: { answers: false } }
