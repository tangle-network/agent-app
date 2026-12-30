/** The card for the member who asks: from the exact words to the answer, and what waits for a person. */
import type { Meta, StoryObj } from '@storybook/react'

import type { ReachCurrent, ReachHeld, ReachReceived, ReachRequest } from '../../reach'
import { ReachCard, ReachHeldList, type ReachActed } from '../../reach-react'

const DAY = 86_400_000, NOW = Date.UTC(2027, 0, 12, 17)
const DRAFT: ReachRequest = {
  id: 'a1', workspaceId: 'w', revision: 1, state: 'draft', from: 'Harbor Accounts', title: 'Last year’s tax return', record: { client: 'c_12', year: '2026' },
  person: { id: 'p_1', name: 'Dana Ruiz', addresses: { email: 'dana@example.com', sms: '+12025550142' } }, channel: 'email',
  asks: [{ id: 'return', kind: 'file', label: 'Last year’s tax return' }, { id: 'status', kind: 'choice', label: 'Are you married?', options: ['Yes', 'No'] }, { id: 'note', kind: 'text', label: 'Anything that changed', required: false }],
  words: 'Hi Dana, this is Harbor Accounts.\n\nTo start your return we need last year’s, and one short answer. It takes about two minutes:\n\n{link}\n\nThank you.',
  remind: { days: [3, 6], words: 'Hi Dana, Harbor Accounts still needs last year’s tax return.\n\n{link}' }, expiresAt: NOW + 14 * DAY, contentHash: 'h', approval: null, filer: null, reason: null,
  links: [], messages: [], sentAt: null, openedAt: null, answered: [], declined: [], complete: false, change: null, earlier: [], attempts: 0, retryAt: null, remindAt: null, createdAt: NOW, updatedAt: NOW,
}
const SENT: ReachRequest = { ...DRAFT, state: 'opened', sentAt: NOW, openedAt: NOW + DAY, remindAt: NOW + 3 * DAY, messages: [{ key: 'a1-1', channel: 'email', address: 'dana@example.com', contentHash: 'h', link: '', at: NOW, reminder: false, state: 'delivered', checks: 1, checkAt: null }] }
const item = (more: Partial<ReachReceived>): ReachReceived => ({ id: 'i1', requestId: 'a1', workspaceId: 'w', channel: 'email', askId: 'return', from: 'private page', state: 'filed', at: NOW + DAY, ...more })
const FILE = item({ file: { key: 'k', name: 'Return 2025 signed.pdf', type: 'application/pdf', size: 81_000, sha256: '', scan: 'clean' } })
const YES = item({ id: 'i2', askId: 'status', text: 'Yes' })
const LONG = 'Maximiliana Alejandra Constantinopolitanska-Featherstonehaugh de la Santísima Trinidad'

const actions = async (): Promise<ReachActed> => ({ succeeded: true, value: { url: 'https://app.example/r/09f0002c43b510a17ff0Jx2vQm8LrT4sWc9ZbN1kPd' } })
const show = (current: ReachCurrent, canWrite?: boolean): Story => ({ render: () => <div className="mx-auto max-w-2xl p-3"><ReachCard current={current} onAction={actions} fileHref={() => '#file'} canWrite={canWrite} /></div> })

const meta: Meta = { title: 'Reach/ReachCard', parameters: { layout: 'fullscreen' } }
export default meta
type Story = StoryObj

export const Draft = show({ request: DRAFT, received: [] })
export const LinkDraft = show({ request: { ...DRAFT, channel: 'link', remind: { days: [3], words: 'Send it again.' } }, received: [] })
export const CannotGo = show({ request: { ...DRAFT, channel: 'sms' }, received: [], blocked: { reason: 'Dana Ruiz has not agreed to messages at +12025550142. Record their yes first.', instead: ['email', 'link'] } })
export const Opened = show({ request: SENT, received: [] })
export const PartAnswered = show({ request: { ...SENT, answered: ['return'] }, received: [FILE] })
export const ChangeWaiting = show({ request: { ...SENT, change: { ...DRAFT, words: 'Hi Dana, a photo of the return is fine too.\n\n{link}' } }, received: [] })
export const Held = show({ request: { ...SENT, answered: ['return'] }, received: [item({ id: 'i3', askId: null, text: 'no, and the rest is with my sister, can she send it?', state: 'held', reason: 'Nobody can say for certain whether, or with which part of it, they answer.' })] })
export const ReadAndApprove = show({ request: { ...SENT, change: { ...DRAFT, words: 'Hi Dana, a photo of the return is fine too.\n\n{link}' } }, received: [], unread: [item({ id: 'i5', askId: null, text: 'I only have it on paper, does that work', state: 'held', reason: 'Nobody can say for certain whether, or with which part of it, they answer.' })] })
export const WhichOption = show({ request: { ...SENT, answered: ['return', 'note'] }, received: [item({ id: 'i6', askId: null, text: 'since June we are', state: 'held', reason: 'Nobody can say for certain whether, or with which part of it, they answer.' })] })
export const MayWantNoMore = show({ request: SENT, received: [item({ id: 'i4', askId: null, text: 'Yes, and please leave us alone after this', state: 'held', mayStop: true, reason: 'They may be asking for no more messages. A person has to say what this is.' })] })
export const ChangeDidNotGo = show({ request: { ...SENT, change: { ...DRAFT, state: 'failed', channel: 'sms', reason: 'The phone company refused the number.' } }, received: [] })
export const MayNotHaveArrived = show({ request: { ...SENT, state: 'uncertain', openedAt: null, remindAt: null, reason: 'The mail service did not answer.', messages: [{ ...SENT.messages[0]!, state: 'uncertain' }] }, received: [] })
export const NotFiled = show({ request: { ...SENT, state: 'answered', complete: true, answered: ['return', 'status'], retryAt: null, remindAt: null, reason: 'The person who approved this can no longer file on this record.' }, received: [FILE, YES] })
export const Answered = show({ request: { ...SENT, state: 'done', complete: true, answered: ['return', 'status'], remindAt: null }, received: [FILE, YES] })
export const NoAnswer = show({ request: { ...SENT, state: 'expired', openedAt: null, remindAt: null }, received: [] })
export const ReadOnly = show({ request: SENT, received: [] }, false)
const list = (held: ReachHeld[]): Story => ({ render: () => <div className="mx-auto max-w-2xl p-3"><ReachHeldList held={held} onAction={actions} fileHref={() => '#file'} /></div> })
const UNCLEAR = 'Nobody can say for certain whether, or with which part of it, they answer.', INVOICE: ReachRequest = { ...SENT, id: 'a2', title: 'The invoice for the boiler', asks: [{ id: 'photo', kind: 'file', label: 'A photo of the invoice' }, { id: 'paid', kind: 'text', label: 'When was it paid?' }] }
const VOICE = { ...FILE.file!, name: 'Voice message.ogg', type: 'audio/ogg' }
export const ListOfWhatWaits = list([
  { item: item({ id: 'h1', askId: null, text: 'It burst again, there is water in the hallway', state: 'held', reason: 'It came after this request had ended.' }), requests: [{ ...SENT, state: 'cancelled' }] },
  { item: item({ id: 'h2', requestId: null, could: ['a1', 'a2'], askId: null, text: 'Last Friday, I think', state: 'held', reason: 'It could answer more than one request.' }), requests: [SENT, INVOICE] },
  { item: item({ id: 'h3', askId: null, file: VOICE, state: 'held', reason: 'A voice message. Listen to it: it may answer, or ask for no more messages.' }), requests: [INVOICE] },
  { item: item({ id: 'h4', requestId: null, askId: null, from: '+12025550187', text: 'Hi, this is Rosa, this is my new number', state: 'held', reason: 'No open request matches it.' }), requests: [] },
])
export const ListLongNames = list([{ item: item({ id: 'h5', askId: null, text: 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft'.repeat(2), state: 'held', reason: UNCLEAR }), requests: [{ ...INVOICE, person: { ...DRAFT.person, name: LONG } }] }])
export const ListEmpty = list([])
export const AboutAnother = show({ request: { ...DRAFT, id: 'a2' }, received: [], unread: [item({ id: 'h6', askId: null, text: 'Under the kitchen sink', state: 'held', reason: UNCLEAR })] })
export const LongNames = show({
  request: { ...SENT, title: 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft statement for the second half of last year', person: { ...DRAFT.person, name: LONG, addresses: { email: `${'maximiliana.alejandra'.repeat(2)}@accounts.receivable.example.com` } } },
  received: [item({ file: { ...FILE.file!, name: `${'scan_2025_final_FINAL_'.repeat(4)}.pdf` }, state: 'held', reason: 'This came from another address, so look before it counts.' })],
})
