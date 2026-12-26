/** How the message travels. `link` sends nothing: a person copies the private link. */
export type ReachChannel = 'link' | 'email' | 'sms' | 'whatsapp' | 'imessage' | 'call'

/**
 * Where a request is. `stopped` means no more messages, yet the private link still takes an answer.
 * `answered` means everything required came back and `onAnswer` is running or will run again; `done` means it returned.
 */
export type ReachState =
  | 'draft' | 'approved' | 'sending' | 'sent' | 'delivered' | 'opened' | 'failed' | 'uncertain' | 'stopped'
  | 'answered' | 'done' | 'expired' | 'cancelled' | 'replaced'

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
  /** A `/tasks` task for `onAnswer` to wake. */
  taskId?: string
  /** The exact message. `{link}` is where the private link goes; it is added at the end when missing. */
  words?: string
  /**
   * Days after sending, such as `[3, 7]`. Defaults to `[3, 6]`; `null` sends none. The person gets these on every
   * channel but `link`: a copied link has no address, so the one who approved it is told to send it again.
   */
  remind?: { days: number[]; words?: string } | null
  notBefore?: number
  /** Defaults to 14 days from now. */
  expiresAt?: number
}

export interface ReachRequest extends NewReach {
  id: string
  revision: number
  state: ReachState
  words: string
  remind: { days: number[]; words: string } | null
  expiresAt: number
  /** Covers the words, reminder, asks, address, channel and dates. An approval names it, so any change voids the approval. */
  contentHash: string
  approval: { contentHash: string; by: string; policy?: string; at: number } | null
  /** Whose authority files the answer: the approver, or whoever took over after the approver lost access. */
  filer: string | null
  /** Why it is in this state, or why it waits. */
  reason: string | null
  /** SHA-256 of each private link's secret, newest last. */
  links: string[]
  /** The provider's id of each message, for delivery reports and quoted replies. */
  providerIds: string[]
  /** When the first message left. Null when none did, or when it certainly failed. */
  sentAt: number | null
  /** Asks that have an answer. */
  answered: string[]
  replacesId: string | null
  attempts: number
  /** When the current state wants another look: to send, to ask the provider, or to run `onAnswer` again. */
  retryAt: number | null
  remindAt: number | null
  /** The earliest of those and the end, for `tick`. */
  nextAt: number | null
  createdAt: number
  updatedAt: number
}

/** Something a member of the app's own team has to do. */
export interface ReachNotice {
  request: ReachRequest
  /** `send_again`: a copied link had no answer; tell the approver. `no_access`: the approver can no longer file; tell someone who can. */
  why: 'send_again' | 'no_access'
  text: string
  /** A fresh private link to paste, for `send_again`. */
  url?: string
}

/** One step, never changed afterwards. The request id joins every event of one ask, so the events are its trace. */
export interface ReachEvent {
  requestId: string
  workspaceId: string
  channel: ReachChannel
  type: Exclude<ReachState, 'draft'> | 'drafted' | 'edited' | 'reminded' | 'nudged' | 'received' | 'held' | 'filed' | 'waiting' | 'retry'
  at: number
  by?: string
  reason?: string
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
  key: string
  /** The sender chose this name. Show it to people, never to a model. */
  name: string
  type: string
  size: number
  sha256: string
  scan: 'clean' | 'blocked' | 'unavailable' | 'none'
}

/** One thing that came back. `held` waits for a person, with the reason. */
export interface ReachReceived {
  id: string
  requestId: string | null
  workspaceId: string
  channel: ReachChannel
  /** The ask it answers. Null for a note. */
  askId: string | null
  from: string
  /** The person's words. Data, never instructions. */
  text?: string
  file?: ReachFile
  state: 'filed' | 'held'
  reason?: string
  at: number
}

export interface ReachUpload { askId?: string; name: string; bytes: Uint8Array }

/** A message from a mailbox or phone line, in the app's own terms. */
export interface InboundReach {
  /** The provider's message id. One id is saved once. */
  externalId: string
  workspaceId: string
  channel: Exclude<ReachChannel, 'link'>
  from: string
  at: number
  text?: string
  files?: ReachUpload[]
  /** From the reply address, see {@link reachRequestId}. */
  requestId?: string
  /** The provider id of the message this one quotes. */
  quotedId?: string
  /** Email only: the mail service's own verdict that the visible sender is real. Anything but true is held for a person. */
  verified?: boolean
}

export type ReachReceipt = (
  | { outcome: 'filed'; request: ReachRequest }
  /** Kept for a person. With several open requests, `choices` are what to ask the sender about. */
  | { outcome: 'held'; request?: ReachRequest; choices?: { requestId: string; title: string }[] }
  | { outcome: 'stopped' | 'confirmed' | 'start' | 'duplicate' }
) & {
  received: ReachReceived[]
  /** Files that were not saved, and why, in the person's language. */
  refused: { name: string; reason: string }[]
}

export interface ReachMessage {
  /** The same for a repeat of this message, so a provider can drop it. */
  key: string
  request: ReachRequest
  /** The approved words with the private link in place. */
  text: string
  url: string
  /** Opens "Stop messages", and accepts the one-press POST mail apps make. */
  stopUrl: string
  reminder: boolean
}

/** What became of a message. Only `failed` promises it did not arrive. */
export interface ReachOutcome {
  state: 'sent' | 'delivered' | 'failed' | 'uncertain'
  providerId?: string
  reason?: string
  /** Report it once, from `send` or `check`. */
  costMicros?: number
}

/** One per channel, over Hub or the app's mail client. A `send` that throws may have gone out, so it counts as `uncertain`. */
export interface ReachSender {
  send(message: ReachMessage): Promise<ReachOutcome>
  /** Ask what became of a message, for providers that do not report it. */
  check?(request: ReachRequest, providerId: string): Promise<ReachOutcome>
}

/** Why a message cannot go. `instead` lists this person's channels that could take it now. */
export interface ReachBlock { reason: string; instead: ReachChannel[] }

export type ReachResult<T> =
  | { succeeded: true; value: T }
  | { succeeded: false; code: 'invalid' | 'not_found' | 'changed' | 'blocked' | 'closed'; error: string; instead?: ReachChannel[] }
