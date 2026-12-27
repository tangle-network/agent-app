// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import type { ReachCurrent } from '../reach'
import { app, ask, dana } from '../reach/test-app'
import { ReachCard, type ReachCardProps } from './index'

afterEach(cleanup)

/** The card over the real service, loaded again after every press, as an app does it. */
async function mount(t: ReturnType<typeof app>, props: Partial<ReachCardProps> = {}) {
  const load = async () => (await t.reach.current({ workspaceId: 'ws_a', record: ask.record })) as ReachCurrent
  const card = (current: ReachCurrent) => <ReachCard current={current} onAction={async (action) => { const done = await t.reach.act({ workspaceId: 'ws_a', by: 'u_ana' }, action); view.rerender(card(await load())); return done }} {...props} />
  const view = render(card(await load()))
  return { reload: async () => view.rerender(card(await load())), text: () => view.container.textContent! }
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))

describe('ReachCard', () => {
  it('shows everything an approval covers, and sends exactly that', async () => {
    const t = app()
    await t.ask({ words: 'Hi Dana, send the return. {link}' })
    const card = await mount(t)
    for (const part of ['Hi Dana, send the return.', 'their private link', 'Dana Ruiz', 'email, dana@example.com', 'after 3 and 6 days', 'The reminder says']) expect(card.text()).toContain(part)
    press('Approve and send')
    await waitFor(() => expect(t.mail).toHaveLength(1))
    await waitFor(() => expect(card.text()).toContain('Next reminder'))
    expect(screen.queryByRole('button', { name: 'Approve and send' })).toBeNull()
  })

  it('changes the words, and approves only what is shown', async () => {
    const t = app()
    await t.ask()
    const card = await mount(t)
    press('Change the words')
    fireEvent.change(screen.getByLabelText('The message'), { target: { value: 'Other words. {link}' } })
    press('Save the draft')
    await waitFor(() => expect(card.text()).toContain('Other words.'))
    expect(t.mail).toHaveLength(0)
    press('Approve and send')
    await waitFor(() => expect(JSON.stringify(t.mail)).toContain('Other words.'))
  })

  it('says why it cannot go, and offers what works', async () => {
    const t = app()
    await t.ask({ channel: 'sms' })
    const card = await mount(t)
    expect(card.text()).toContain('has not agreed to messages')
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull()
    press('Use email instead')
    await screen.findByRole('button', { name: 'Approve and send' })
  })

  it('files what waited, onto the ask the member picks', async () => {
    const t = app(), request = await t.send({ asks: [{ id: 'when', kind: 'text', label: 'When can you come?' }] })
    await t.reach.receive({ externalId: 'x', workspaceId: 'ws_a', channel: 'email', from: 'dana@example.com', at: t.time.now, text: 'Tuesday <b>at ten</b>', requestId: request.id, verified: false })
    const card = await mount(t)
    expect(card.text()).toContain('Tuesday <b>at ten</b>')
    press('File it')
    await waitFor(() => expect(t.answers).toHaveLength(1))
    await waitFor(() => expect(card.text()).toContain('Answered'))
  })

  it('shows a change beside the request, sends it as shown, and can take it back', async () => {
    const t = app(), request = await t.send()
    const card = await mount(t)
    for (const words of ['Never mind. {link}', 'A photo is fine too. {link}']) {
      press('Change the words')
      fireEvent.change(screen.getByLabelText('The message'), { target: { value: words } })
      press('Save the draft')
      await waitFor(() => expect(card.text()).toContain('Until it goes, everything stays as it is'))
      if (!words.startsWith('Never')) continue
      press('Drop the change')
      await waitFor(() => expect(card.text()).not.toContain('Never mind.'))
    }
    expect(t.mail).toHaveLength(1)
    press('Approve and send')
    await waitFor(() => expect(t.mail).toHaveLength(2))
    expect(await t.state(request)).toMatchObject({ words: 'A photo is fine too. {link}', change: null })
  })

  it('settles words that may be a stop with one press', async () => {
    const t = app(), request = await t.send()
    await t.reach.receive({ externalId: 'x', workspaceId: 'ws_a', channel: 'email', from: 'dana@example.com', at: t.time.now, text: 'I have had enough of this', requestId: request.id, verified: true })
    const card = await mount(t)
    expect(card.text()).toContain('Waits until you have looked')
    press('They want no more messages')
    await waitFor(async () => expect((await t.state(request)).state).toBe('stopped'))
  })

  it('gives a link to copy, and stops only after asking', async () => {
    const t = app(), request = await t.send()
    await mount(t)
    press('Copy the link')
    const field = await screen.findByLabelText<HTMLInputElement>('The private link for Dana Ruiz')
    expect((await t.visit(field.value)).status).toBe(200)
    press('Stop asking')
    expect((await t.state(request)).state).toBe('sent')
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click([...dialog.querySelectorAll('button')].find((button) => button.textContent === 'Stop asking')!)
    await waitFor(async () => expect((await t.state(request)).state).toBe('cancelled'))
  })

  it('shows the refusal, keeps what was typed, and offers nothing to a reader', async () => {
    const t = app()
    await t.ask({ person: { ...dana, name: 'A name that is far too long for one line of a small phone' } })
    await mount(t, { onAction: async () => { throw new Error('offline') } })
    press('Change the words')
    fireEvent.change(screen.getByLabelText('The message'), { target: { value: 'Kept' } })
    press('Save the draft')
    expect((await screen.findByRole('alert')).textContent).toContain('did not go through')
    expect(screen.getByLabelText<HTMLTextAreaElement>('The message').value).toBe('Kept')
    cleanup()
    await mount(t, { canWrite: false })
    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })
})
