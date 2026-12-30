import { noticeEmail, type EmailMessage, type EmailProduct } from '../email'
import { addressOf, isSpanish, reachReplyAddress } from './rules'
import type { ReachMessage, ReachOutcome, ReachRequest, ReachSender, ReachTemplate } from './types'

/** What a mail client says about a send. Throw only when the message may have gone out. */
export interface ReachMailClient {
  send(message: EmailMessage & { from: string; to: string; replyTo?: string }, options: { idempotencyKey: string }): Promise<{ id: string } | { error: string }>
  /** For clients that can look a message up: delivered, bounced or still on its way. */
  check?(id: string): Promise<ReachOutcome>
}

/** Email through any mail client. `replyDomain` receives answers at an address of their own, see `reachRequestId`. */
export function createEmailSender({ client, from, product, replyDomain }: { client: ReachMailClient; from: string | ((request: ReachRequest) => string); product: EmailProduct; replyDomain?: string }): ReachSender {
  return {
    async send({ request, text: words, url, stopUrl, key }: ReachMessage) {
      const es = isSpanish(request.person.language), to = request.person.addresses.email!
      const email = noticeEmail(product, {
        subject: `${request.from}: ${request.title}`, title: request.title,
        // The button and the printed link stand in for a line that is only the address.
        body: words.split('\n').filter((line) => line.trim() !== url).join('\n').split(/\n{2,}/).filter((part) => part.trim()),
        action: { label: es ? 'Responder' : 'Answer', url }, showLink: true, language: es ? 'es' : 'en',
        footer: { reason: es ? `${request.from} te pidió esto.` : `${request.from} asked you for this.`, unsubscribeUrl: stopUrl },
      })
      const sent = await client.send({ ...email, from: typeof from === 'string' ? from : from(request), to, ...replyDomain && { replyTo: reachReplyAddress(request.id, replyDomain) } }, { idempotencyKey: key })
      // Mail programs quote either form of it, so both are what this person got from us.
      const text = `${email.subject}\n${email.text}\n${email.html.replace(/<(style|title)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, '\n').replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code))).replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&nbsp;', ' ')}`
      return 'id' in sent ? { state: 'sent', providerId: sent.id, text } : { state: 'failed', reason: sent.error, code: 'mail_refused' }
    },
    ...client.check && { check: (_request, id) => client.check!(id) },
  }
}

interface LineReceipt {
  message: { id: string; status: string; errorCode?: string | null }
  delivery?: { deliveredAt?: string | null; readAt?: string | null; failedAt?: string | null } | null
  /** The line's own verdict, from lines new enough to give one. */
  outcome?: { state: string; mayHaveArrived: boolean; reason: string | null } | null
}

/** The part of the Hub SDK's `lines` this uses. */
export interface ReachLine {
  send(lineId: string, input: { memberId: string; text: string; idempotencyKey: string; template?: ReachTemplate }): Promise<LineReceipt>
  sentMessage(lineId: string, messageId: string): Promise<LineReceipt>
}

/** Reads a line's receipt. Only a refusal the line is certain of counts as failed, and only a word it knows counts as sent. */
function lineOutcome({ message, delivery, outcome }: LineReceipt): ReachOutcome {
  const { id: providerId, status, errorCode } = message, said = outcome?.state
  const failed = { providerId, state: 'failed' as const, reason: 'The phone line could not deliver it.', code: 'line_failed' }, lost = { providerId, state: 'uncertain' as const, reason: 'The phone line lost track of it.' }
  if (outcome) return said === 'delivered' || said === 'read' ? { providerId, state: 'delivered' } : said === 'sent' || said === 'waiting' ? { providerId, state: 'sent' } : said === 'failed' && !outcome.mayHaveArrived ? failed : lost
  if (delivery?.readAt || delivery?.deliveredAt) return { providerId, state: 'delivered' }
  // This one may have left before its answer was lost. Any other dropped message never left.
  if (status === 'dropped' && errorCode?.startsWith('reply_unconfirmed_no_retry')) return lost
  if (status === 'failed' || status === 'dropped' || delivery?.failedAt) return failed
  return status === 'replied' || status === 'replying' ? { providerId, state: 'sent' } : lost
}
/** Refusals that say 409 and still promise nothing was sent. Any other 409 may be a repeat of a message that went. */
const NOT_SENT = new Set(['HUB_REMINDER_CONSENT_REQUIRED', 'HUB_MEMBER_INACTIVE', 'HUB_TEMPLATE_UNAVAILABLE', 'HUB_TEMPLATE_CHANGED', 'HUB_CONNECTION_REVOKED'])

export interface ReachLineOptions {
  lines: ReachLine
  lineId: string
  /** The person's member id on the line, or null when they have none. */
  member(address: string): Promise<string | null>
  /** End what the line itself would still send this member. It must be safe to repeat. */
  stop?(memberId: string): Promise<void>
}

/** Texts, WhatsApp or iMessage over a Hub line. */
export function createLineSender({ lines, lineId, member, stop }: ReachLineOptions): ReachSender {
  return {
    async send({ request, text, template, key }) {
      const memberId = await member(addressOf(request))
      if (!memberId) return { state: 'failed', reason: 'This number is not set up on the phone line.', code: 'no_member' }
      try {
        return lineOutcome(await lines.send(lineId, { memberId, text, idempotencyKey: key, ...template && { template } }))
      } catch (error) {
        const { status = 0, code = '' } = error as { status?: number; code?: string }
        // A timeout or a repeated key may still have gone out. Any other refusal did not.
        if (status < 400 || status >= 500 || status === 408 || status === 409 && !NOT_SENT.has(code)) throw error
        return { state: 'failed', reason: `The phone line refused it (${code || status}).`, code: 'line_refused' }
      }
    },
    check: async (_request, id) => lineOutcome(await lines.sentMessage(lineId, id)),
    ...stop && { async stop(address: string) { const memberId = await member(address); if (memberId) await stop(memberId) } },
  }
}
