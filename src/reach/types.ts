/** How the message travels. `link` sends nothing: a person copies the private link. */
export type ReachChannel = 'link' | 'email' | 'sms' | 'whatsapp' | 'imessage' | 'call'

/**
 * Where a request is. `stopped` means no more messages, yet the private link still takes an answer.
 * `answered` means it is being handed to `onAnswer`; `done` means `onAnswer` returned. A request that ends with only
 * part of what it asked for is handed over too, with `complete: false`. `expired` and `cancelled` had nothing to hand over.
 */
export type ReachState =
  | 'draft' | 'approved' | 'sending' | 'sent' | 'delivered' | 'opened' | 'failed' | 'uncertain' | 'stopped'
  | 'answered' | 'done' | 'expired' | 'cancelled'

export interface ReachAsk {
  id: string
  kind: 'file' | 'text' | 'choice'
  /** What the person reads above the field. */
  label: string
  /** Defaults to true. The request is answered when every required ask is. */
  required?: boolean
  options?: string[]
  /** Media types such as `application/pdf` or `image/*`. Defaults to {@link DEFAULT_REACH_ACCEPT}. */
  accept?: string[]
}

export interface ReachPerson {
  id: string
  name: string
  /** `es` gets Spanish; anything else gets English. */
  language?: string
  /** IANA name. Needed for channels that interrupt, so quiet hours are theirs. */
  timezone?: string
  /** Every address the app may use. The request's channel picks one; the others are offered when it cannot go. */
  addresses: Partial<Record<Exclude<ReachChannel, 'link'>, string>>
}

/**
 * What a phone line needs to send approved words as a template, such as its name, language and parameters. It is passed on
 * as it is, with `{link}` in any value replaced by the private link. `words` must be what the template says, because that is what a person approves.
 */
export type ReachTemplate = Record<string, unknown>

export interface NewReach {
  /** The company asking. Consent, replies and lists never cross it. */
  workspaceId: string
  /** Who asks, as the person knows them: the first thing the message and the page say. */
  from: string
  /** What for, in a few words. */
  title: string
  person: ReachPerson
  channel: ReachChannel
  asks: ReachAsk[]
  /** What the answer is filed on: one to six named ids, such as `{ client: 'c_12', year: '2025' }` or `{ job: 'j_4' }`. */
  record: Record<string, string>
  /** Ask even though this person already has an open request for this record. Without it, `draft` returns the open one. */
  separate?: boolean
  /** The exact message. `{link}` is where the private link goes; it is added at the end when missing. */
  words?: string
  template?: ReachTemplate
  /**
   * Days after sending, such as `[3, 7]`. Defaults to `[3, 6]`; `null` sends none. The person gets these on every
   * channel but `link`: a copied link has no address, so the one who approved it is told to send it again.
   */
  remind?: { days: number[]; words?: string; template?: ReachTemplate } | null
  notBefore?: number
  /** Defaults to 14 days from now. */
  expiresAt?: number
}

/** Where a message went. A stop belongs to one of these, never to a person or a request. */
export interface ReachAddress { channel: ReachChannel; address: string }

/** One message that left, or may have. `failed` alone promises it did not arrive. */
export interface ReachSent extends ReachAddress {
  /** `<request id>-<number>`, so a mail tag can carry it. The same for a repeat of it. */
  key: string
  at: number
  reminder: boolean
  /** The approval it went out under. */
  contentHash: string
  /** The hash of the private link it carried. Opening that link proves it arrived. */
  link: string
  state: 'sending' | ReachOutcome['state']
  /** The provider's id, for delivery reports and quoted replies. */
  providerId?: string
  /** See {@link ReachOutcome}. */
  text?: string
  /** How often the provider was asked about it, and when to ask next. */
  checks: number
  checkAt: number | null
}

/** What one approval covers, and where that stands. */
export type ReachVersion = Pick<ReachRequest, 'from' | 'title' | 'person' | 'channel' | 'asks' | 'words' | 'template' | 'remind' | 'notBefore' | 'expiresAt'
  | 'contentHash' | 'approval' | 'filer' | 'state' | 'reason' | 'retryAt' | 'declined' | 'complete'>

/** One request, with every message it took. What it says at the top is what the newest message that went out said. */
export interface ReachRequest extends NewReach {
  id: string
  revision: number
  state: ReachState
  words: string
  remind: { days: number[]; words: string; template?: ReachTemplate } | null
  expiresAt: number
  /** Covers the words, reminder, asks, address, channel and dates. An approval names it, so any change voids the approval. */
  contentHash: string
  approval: { contentHash: string; by: string; policy?: string; at: number } | null
  /** Whose authority files the answer: the approver, or whoever took over after the approver lost access. */
  filer: string | null
  /** Why it is in this state, or why it waits, as a sentence for the team. It can name the person. */
  reason: string | null
  /** A change that has not gone out: a `draft` to approve, `approved` and waiting, or `failed`. Until it goes, nothing else is different. */
  change: ReachVersion | null
  /** What went out before, oldest first. The last one counts again when the newest message turns out to be lost. */
  earlier: ReachVersion[]
  /** SHA-256 of each private link's secret. Every one works for as long as the request does. */
  links: string[]
  messages: ReachSent[]
  /** When the first message that arrived, or may have, left. Null when none did. */
  sentAt: number | null
  openedAt: number | null
  /** Asks that have an answer, and asks the person said they have nothing for. */
  answered: string[]
  declined: string[]
  /** Everything required has an answer. */
  complete: boolean
  /** How often `onAnswer` threw. */
  attempts: number
  /** When to send, or to run `onAnswer`. */
  retryAt: number | null
  remindAt: number | null
  createdAt: number
  updatedAt: number
}

/**
 * Why someone is told. All but `stopped` and `send_again` wait for a person:
 * - `held`: something came back that nobody could file for certain. `file` or `dismiss` it.
 * - `failed`, `uncertain`: a message did not arrive, or may not have.
 * - `expired`: it ran out with no answer. `incomplete`: it ended with only part of one, which was handed over.
 * - `no_access`: the approver can no longer file. `stuck`: `onAnswer` threw every time. `takeOver` starts it again.
 * - `send_again`: a copied link had no answer; tell the approver. `stopped`: an address wants no more messages.
 */
export type ReachWhy = 'held' | 'failed' | 'uncertain' | 'expired' | 'incomplete' | 'no_access' | 'stuck' | 'send_again' | 'stopped'

export interface ReachNotice {
  /** The same when a notice is repeated. */
  id: string
  workspaceId: string
  why: ReachWhy
  /** A sentence for `to`. It can name the person. */
  text: string
  /**
   * The member to tell: whoever files it, or else the last one who worked on it and may still open it. Null when there is
   * nobody, or no request: then tell who looks after the app. `text` names no person in that case.
   */
  to: string | null
  /** Null when what came back, or the stop, belongs to no request, or could belong to several. */
  request: ReachRequest | null
  /** For `held`, when `to` may read it or it fits no request. */
  received?: ReachReceived[]
  /** For `held`, when nobody may open all it could be about: the ids of what waits and of those requests, for whoever settles it on the server. */
  waits?: { items: string[]; requests: string[] }
  /** For `stopped`: tell anything else that writes to this address on these `channels`. On one that is not among them they have agreed again. */
  stop?: ReachAddress & { channels: ReachChannel[] }
  /** For `send_again`: a fresh private link to paste. */
  url?: string
}

/** A fixed word, never a name, an address or anything a person wrote. */
export type ReachReason =
  | 'approval_void' | 'dropped' | 'policy' | 'took_over' | 'quiet_hours' | 'set_later' | 'no_consent' | 'not_confirmed' | 'stopped' | 'no_timezone' | 'ran_out'
  | 'unverified' | 'other_address' | 'no_request' | 'several_requests' | 'after_end' | 'unclear' | 'not_an_answer' | 'second_answer' | 'which_ask' | 'not_kept' | 'signature_picture' | 'recording' | 'beside_words'
  | 'stop_unread' | 'maybe_stop' | 'unread' | 'scan_blocked' | 'scan_unavailable' | 'automatic' | 'no_access' | 'threw' | 'held' | 'no_reply' | 'other' | (string & {})

/** One step, never changed afterwards. The request id joins every event of one ask, so the events are its trace. */
export interface ReachEvent {
  requestId: string
  workspaceId: string
  channel: ReachChannel
  type: Exclude<ReachState, 'draft'> | 'drafted' | 'edited' | 'reminded' | 'nudged' | 'received' | 'held' | 'filed' | 'dismissed' | 'waiting' | 'retry'
  at: number
  by?: string
  reason?: ReachReason
  /** The `key` of the message that left, or that this is the outcome of. Absent on every other step. */
  message?: string
  /** The step belongs to a reminder. */
  reminder?: true
  /** Millionths of a dollar. Absent when the sender does not report it. */
  costMicros?: number
}

export interface ReachConsent {
  workspaceId: string
  personId: string
  channel: ReachChannel
  address: string
  /** `agreed` is the person's own yes to `wording`. `confirmed` came from the phone itself. `stopped` ends both. */
  kind: 'agreed' | 'confirmed' | 'stopped'
  wording?: string
  /** Where it happened, such as `intake form 41`. */
  source: string
  at: number
}

export interface ReachFile {
  /** Where it is kept. Empty when a safety check blocked it, because then it is not kept. */
  key: string
  /** The sender chose this name. Show it to people, never to a model. */
  name: string
  type: string
  size: number
  sha256: string
  scan: 'clean' | 'blocked' | 'unavailable' | 'none'
  /** What is kept is sealed. `reach.read(file)` gives the bytes either way. */
  sealed?: true
}

/** One thing that came back. `held` waits for a person, with the reason. `dismissed` needs nobody: a person said so, or it was an automatic reply. */
export interface ReachReceived {
  id: string
  requestId: string | null
  /** With no `requestId`: the open requests it could answer. Only someone who may file on all of them may read it. */
  could?: string[]
  workspaceId: string
  channel: ReachChannel
  /** The ask it answers, or is about. Null for a note. */
  askId: string | null
  from: string
  /** What answers, or all they wrote while nobody knows. Data, never instructions. */
  text?: string
  /** All of it as it came, when `text` is only the part that answers. Private links are always taken out. */
  whole?: string
  file?: ReachFile
  /** They said they do not have what this ask wants. */
  declined?: true
  state: 'filed' | 'held' | 'dismissed'
  /** While it is held, no reminder goes to these addresses, and for words or a voice message nothing at all: it may ask for no more messages. */
  pauses?: ReachAddress[]
  /** The requests whose next message was approved with this read. It holds up only the others it is about, and still waits for a person. */
  readFor?: string[]
  /** Something in it looks like that, so a person has to say what it is: approving the next message does not settle it. */
  mayStop?: true
  /** What the app's own reader thinks held words answer. `file` takes it when nothing else is said. */
  suggests?: { askId: string; text: string }
  /** A sentence for the team. */
  reason?: string
  /** Who filed or dismissed it by hand. */
  by?: string
  at: number
}

export interface ReachUpload {
  askId?: string
  name: string
  bytes: Uint8Array
  /** Email only: it sits inside the message, like the logo in a signature. Only one too large for a logo answers by itself. */
  inline?: boolean
}

/** A message from a mailbox or phone line, in the app's own terms. */
export interface InboundReach {
  /** The provider's message id. One id is saved once. */
  externalId: string
  /** Leave it out when `requestId` names the request, which knows its company. */
  workspaceId?: string
  channel: Exclude<ReachChannel, 'link'>
  from: string
  at: number
  /** Email only. Our own is told apart; anything else is a line of what they wrote. */
  subject?: string
  text?: string
  files?: ReachUpload[]
  /** From the reply address, see {@link reachRequestId}. */
  requestId?: string
  /** The provider id of the message this one quotes. */
  quotedId?: string
  /** Email only: the mail service's own verdict that the visible sender is real. Anything but true is held for a person. */
  verified?: boolean
  /** Written by a machine: an out-of-office reply or a bounce, see {@link isAutomaticMail}. It is kept on the trace and answers nothing. */
  automatic?: boolean
}

/** What became of a message that came in. All of it is kept, once, whatever the outcome but `unknown`. */
export interface ReachReceipt {
  /**
   * `held` is kept for a person. `stopped` is only said when the stop is saved. `confirmed`, `start` and `automatic` answer
   * nothing and need nobody. `unknown`: no company was named and there is no such request, so nothing was kept.
   */
  outcome: 'filed' | 'held' | 'stopped' | 'confirmed' | 'start' | 'duplicate' | 'automatic' | 'unknown'
  request?: ReachRequest
  /** With several open requests, what to ask the sender about. */
  choices?: { requestId: string; title: string }[]
  received: ReachReceived[]
  /** Files that were not saved, and why, in the person's language. The page says so; otherwise something held names them. */
  refused: { name: string; reason: string }[]
}

export interface ReachMessage {
  /** The same for a repeat of this message, so a provider can drop it. */
  key: string
  request: ReachRequest
  /** The approved words with the private link in place. */
  text: string
  /** The approved template with the private link in place, when there is one. */
  template?: ReachTemplate
  url: string
  /** Opens "Stop messages", and accepts the one-press POST mail apps make. */
  stopUrl: string
  reminder: boolean
}

/**
 * What a member does with a request, as the card or the list sends it. `id` is the request's, `item` that of something that came back.
 * `change` can touch the words, the reminder's words and the channel, and nothing else. `drop` takes back a change that has not gone.
 */
export type ReachAction =
  /** `stop` when what they wrote asks for no more messages. */
  | { do: 'dismiss'; item: string; stop?: boolean }
  | { id: string } & (
  /** `read`: the ids of the unread words that were shown with it. */
  | { do: 'approve'; contentHash: string; read?: string[] }
  | { do: 'change'; words?: string; remind?: string; channel?: ReachChannel }
  /** `close` ends the request, with what came back as all there will be. `take_over` files a stuck answer as this member. */
  | { do: 'link' | 'close' | 'take_over' | 'drop' }
  /** Whether a message whose fate is unknown arrived. */
  | { do: 'settle'; key: string; arrived: boolean }
  | { do: 'file'; item: string; askId?: string; text?: string }
)

/** What became of a message. Only `failed` promises it did not arrive. */
export interface ReachOutcome {
  state: 'sent' | 'delivered' | 'failed' | 'uncertain'
  providerId?: string
  /** A sentence for the team. It is shown on the request and never counted. */
  reason?: string
  /** A fixed word for the numbers, such as `mailbox_full`: small letters and _ only. */
  code?: string
  /** Report it once, from `send` or `check`. */
  costMicros?: number
  /** All the person sees, when that is more than the approved words, such as a footer. It tells what they quote from what they typed. */
  text?: string
}

/** One per channel, over Hub or the app's mail client. A `send` that throws may have gone out, so it counts as `uncertain`. */
export interface ReachSender {
  send(message: ReachMessage): Promise<ReachOutcome>
  /** Ask what became of a message, for providers that do not report it. */
  check?(request: ReachRequest, providerId: string): Promise<ReachOutcome>
  /** Tell the line that this address wants no more messages. Tried again when it throws, so it must be safe to repeat. */
  stop?(address: string): Promise<void>
}

/** Why a message cannot go. `instead` lists this person's channels that could take it now. */
export interface ReachBlock { reason: string; instead: ReachChannel[] }

export type ReachResult<T> =
  | { succeeded: true; value: T }
  | { succeeded: false; code: 'invalid' | 'not_found' | 'changed' | 'blocked' | 'closed'; error: string; instead?: ReachChannel[] }
