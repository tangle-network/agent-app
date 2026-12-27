// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import type { ReachCurrent } from '../reach'
import { app, ask, dana } from '../reach/test-app'
import { ReachCard, ReachHeldList, type ReachCardProps } from './index'

afterEach(cleanup)

/** The card over the real service, loaded again after every press, as an app does it. */
async function mount(t: ReturnType<typeof app>, props: Partial<ReachCardProps> = {}) {
  const load = async () => (await t.reach.current({ workspaceId: 'ws_a', record: ask.record, by: 'u_ana' })) as ReachCurrent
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
    // The form closes once it is saved, and only then can it be approved.
    await screen.findByRole('button', { name: 'Approve and send' })
    expect(card.text()).toContain('Other words.')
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

  it('shows unread words above the next message, and approving it settles them', async () => {
    const t = app(), request = await t.send({ asks: [{ id: 'status', kind: 'choice', label: 'Are you married?', options: ['Yes', 'No'] }] })
    const receive = (externalId: string, words: string) => t.reach.receive({ externalId, workspaceId: 'ws_a', channel: 'email', from: 'dana@example.com', at: t.time.now, text: words, requestId: request.id, verified: true })
    await receive('x', 'It is complicated')
    await t.reach.revise(request, { words: 'On the last day of the year? {link}' }, 'u_ana')
    const card = await mount(t)
    expect(card.text().indexOf('It is complicated')).toBeLessThan(card.text().indexOf('On the last day of the year?'))
    for (const label of ['File “Yes”', 'File “No”']) expect(screen.getByRole('button', { name: label })).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
    // Something new since the card was drawn: the same press is refused, and shows it.
    await receive('y', 'And one more thing')
    press('Approve and send')
    await waitFor(() => expect(card.text()).toContain('And one more thing'))
    expect(screen.getByRole('alert').textContent).toContain('have not seen')
    expect(t.mail).toHaveLength(1)
    press('Approve and send')
    await waitFor(() => expect(t.mail).toHaveLength(2))
    // Settled words stay to be read or filed, and hold nothing up.
    await waitFor(() => expect(card.text()).toContain('Already read (2)'))
    expect(card.text()).not.toContain('They wrote this since')
  })

  it('files words that were already settled as read', async () => {
    const t = app(), request = await t.send({ asks: [{ id: 'when', kind: 'text', label: 'When can you come?' }] })
    await t.reach.receive({ externalId: 'x', workspaceId: 'ws_a', channel: 'email', from: 'dana@example.com', at: t.time.now, text: 'Any morning', requestId: request.id, verified: true })
    await t.reach.dismiss((await t.held())[0]!, 'u_ana')
    const card = await mount(t)
    expect(card.text()).toContain('Any morning')
    expect(screen.queryByRole('button', { name: 'Not an answer' })).toBeNull()
    press('File it')
    await waitFor(() => expect(t.answers).toMatchObject([{ received: [{ text: 'Any morning' }] }]))
  })

  it('settles words that may be a stop with one press', async () => {
    const t = app(), request = await t.send()
    await t.reach.receive({ externalId: 'x', workspaceId: 'ws_a', channel: 'email', from: 'dana@example.com', at: t.time.now, text: 'I have had enough of this', requestId: request.id, verified: true })
    await t.reach.revise(request, { words: 'Again {link}' }, 'u_ana')
    const card = await mount(t)
    expect(card.text()).toContain('Waits until you have looked')
    expect(screen.queryByRole('button', { name: 'Approve and send' })).toBeNull()
    press('They want no more messages')
    await waitFor(async () => expect((await t.state(request)).state).toBe('stopped'))
  })

  it('lists what is on no card, files it, and settles what fits no request', async () => {
    const t = app(), by = { workspaceId: 'ws_a', by: 'u_ana' }, asks = [{ id: 'when', kind: 'text' as const, label: 'When can you come?' }], request = await t.send({ asks })
    await t.reach.close(request, 'u_ana')
    for (const [externalId, from, requestId] of [['x', 'dana@example.com', request.id], ['y', 'rosa@else.example', undefined]] as const) await t.reach.receive({ externalId, workspaceId: 'ws_a', channel: 'email', from, at: t.time.now, text: `Any morning, ${externalId}`, requestId, verified: true })
    const list = async () => <ReachHeldList held={await t.reach.held(by)} onAction={async (action) => { const done = await t.reach.act(by, action); view.rerender(await list()); return done }} />
    const view = render(await list())
    for (const part of ['Dana Ruiz · Last year’s tax return', 'From rosa@else.example', 'It came after this request had ended.']) expect(view.container.textContent).toContain(part)
    press('File it')
    await waitFor(() => expect(t.answers).toMatchObject([{ received: [{ text: 'Any morning, x' }] }]))
    await waitFor(() => expect(view.container.textContent).not.toContain('Dana Ruiz'))
    press('I have read it')
    await waitFor(() => expect(view.container.textContent).toContain('Nothing waits for you.'))
  })

  it('lists words that answer nothing asked, and one with a time that is none, beside the others', async () => {
    const t = app(), by = { workspaceId: 'ws_a', by: 'u_ana' }, asks = [{ id: 'photo', kind: 'file' as const, label: 'The photo' }]
    await t.agree()
    for (const client of ['c_1', 'c_2']) await t.send({ channel: 'sms', asks, title: `Photo ${client}`, record: { client } })
    await t.reach.receive({ externalId: 'x', workspaceId: 'ws_a', channel: 'sms', from: '+12025550142', at: t.time.now, text: 'Will send it tomorrow' })
    const held = await t.reach.held(by), odd = { ...held[0]!, item: { ...held[0]!.item, id: 'odd', text: 'From the year 58000000', at: 1.8e18 } }
    const view = render(<ReachHeldList held={[...held, odd]} onAction={async (action) => t.reach.act(by, action)} />)
    for (const part of ['Will send it tomorrow', 'could be about', 'From the year 58000000']) expect(view.container.textContent).toContain(part)
    expect(screen.queryByRole('button', { name: 'File it' })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'They want no more messages' })).toHaveLength(2)
    fireEvent.click(screen.getAllByRole('button', { name: 'Not an answer' })[0]!)
    await waitFor(async () => expect(await t.reach.held(by)).toEqual([]))
  })

  it('gives a link to copy, and stops only after asking', async () => {
    const t = app(), request = await t.send()
    await mount(t)
    press('Copy the link')
    const field = await screen.findByLabelText<HTMLInputElement>('The private link for Dana Ruiz')
    expect((await t.visit(field.value)).status).toBe(200)
    press('Stop asking')
    // The visit opened it. One press stops nothing yet.
    expect((await t.state(request)).state).toBe('opened')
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
