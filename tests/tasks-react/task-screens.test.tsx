// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import {
  createInMemoryTaskStore, createTaskRoutes, createTaskService, defineTaskKind, TaskActionNotStarted, type TaskMember,
} from '../../src/tasks'
import { createTaskClient, TaskList, TaskPage } from '../../src/tasks-react'

afterEach(cleanup)

const kind = defineTaskKind({
  kind: 'letter', initial: 'sending',
  states: {
    sending: { label: 'Sending it', enter: ['send'], on: { 'send:done': 'sent', 'send:rejected': 'held' } },
    held: { label: 'On hold', needsPerson: 'Write it again' },
    sent: { label: 'Sent', terminal: 'succeeded' },
  },
  actions: { send: { label: 'Send the letter', external: true }, check: { label: 'Check it was sent' } },
  verify: { action: 'check', unmet: 'held' },
})

/** The real routes behind the real client, with the network switched off on demand. */
async function open(role: TaskMember['role'] = 'decide', gone?: string) {
  const store = createInMemoryTaskStore()
  const sent: unknown[] = []
  const routes = createTaskRoutes({
    kinds: [kind],
    service: (workspaceId) => createTaskService({
      store, workspaceId, kinds: [kind],
      actions: {
        send: { prepare: async () => ({ to: 'bo@example.com', text: 'Please send the statement.', account: 'ends 42' }), run: async ({ payload }) => {
          if (gone) throw new TaskActionNotStarted(gone, { retry: false })
          sent.push(payload)
        } },
        check: async () => ({ verdict: { met: true, gaps: [], evidence: [{ criterion: 0, text: 'Accepted at 9:00' }] } }),
      },
    }),
    start: { letter: () => ({ title: 'Ask Bo', goal: 'Bo answers.', acceptance: ['It was sent'] }) },
  })
  let online = true
  const client = (as: TaskMember['role']) => createTaskClient('https://app.test/tasks', async (url, init) => {
    if (!online) throw new TypeError('offline')
    const request = new Request(url as string, init)
    return routes.handle(request, { workspaceId: 'one', role: as, actor: { type: 'person', id: 'ana' } }, { path: new URL(request.url).pathname.replace('/tasks', '') })
  })
  const task = await client('decide').start('letter', {}, 'request-1')
  return { sent, client: client(role), owner: client('decide'), task, goOffline: () => { online = false } }
}

it('names what the person must do in the list, and shows every field before they approve', async () => {
  const h = await open()
  const list = render(<TaskList client={h.client} hrefFor={(task) => `/work/${task.id}`} />)
  const row = await screen.findByRole('link', { name: /Ask Bo/ })
  expect(row.textContent).toContain('Approve: Send the letter')
  list.unmount()

  render(<TaskPage client={h.client} taskId={h.task.id} />)
  // A field the screen has no name for is still shown.
  expect(await screen.findByText('ends 42')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
  await screen.findByText('Accepted at 9:00')
  expect(h.sent).toEqual([{ to: 'bo@example.com', text: 'Please send the statement.', account: 'ends 42' }])
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
})

it('saves an edit, asks for approval again and keeps the fields it did not show', async () => {
  const h = await open()
  render(<TaskPage client={h.client} taskId={h.task.id} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
  fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Shorter.' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  await screen.findByText('Shorter.')
  expect(h.sent).toEqual([])
  fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
  await waitFor(() => expect(h.sent).toEqual([{ to: 'bo@example.com', text: 'Shorter.', account: 'ends 42' }]))
})

it('keeps the page and says it may have gone through when the connection drops on a press', async () => {
  const h = await open()
  render(<TaskPage client={h.client} taskId={h.task.id} />)
  const approve = await screen.findByRole('button', { name: 'Approve' })
  h.goOffline()
  fireEvent.click(approve)
  await screen.findByText(/may have gone through/)
  expect(screen.getByText('ends 42')).toBeTruthy()
})

it('says what became of an approval that could not be carried out', async () => {
  const h = await open('decide', 'Bo moved to another address.')
  render(<TaskPage client={h.client} taskId={h.task.id} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Send the letter failed: Bo moved to another address.'))
  // Nothing was sent, and going on asks for a new approval.
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByRole('button', { name: 'Approve' })
  expect(h.sent).toEqual([])
})

it('shows someone who cannot approve what is waiting, without the buttons', async () => {
  const h = await open('work')
  render(<TaskPage client={h.client} taskId={h.task.id} />)
  await screen.findByText(/Someone who can approve has to act/)
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Add guidance' })).toBeTruthy()
})

it('asks whoever is reading for work that is not an approval', async () => {
  const h = await open('work')
  const run = (await h.owner.read(h.task.id)).task.waiting[0]!
  await h.owner.act(h.task.id, { action: 'reject', runId: run.runId })
  render(<TaskPage client={h.client} taskId={h.task.id} />)
  await screen.findByText('Write it again')
  expect(screen.queryByText(/Someone who can approve/)).toBeNull()
})
