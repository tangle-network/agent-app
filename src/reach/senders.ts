import { noticeEmail, type EmailMessage, type EmailProduct } from '../email'
import { isSpanish, reachReplyAddress } from './rules'
import type { ReachMessage, ReachOutcome, ReachSender } from './types'

/** What a mail client says about a send. Throw only when the message may have gone out. */
export interface ReachMailClient {
  send(message: EmailMessage & { from: string; to: string; replyTo?: string }, options: { idempotencyKey: string }): Promise<{ id: string } | { error: string }>
  /** For clients that can look a message up: delivered, bounced or still on its way. */
  check?(id: string): Promise<ReachOutcome>
}

/** Email through any mail client. `replyDomain` receives answers at an address of their own, see `reachRequestId`. */
export function createEmailSender({ client, from, product, replyDomain }: { client: ReachMailClient; from: string; product: EmailProduct; replyDomain?: string }): ReachSender {
  return {
    async send({ request, text, url, stopUrl, key }: ReachMessage) {
      const es = isSpanish(request.person.language), to = request.person.addresses.email!
      const email = noticeEmail(product, {
        subject: `${request.from}: ${request.title}`, title: request.title,
        // The button and the printed link stand in for a line that is only the address.
        body: text.split('\n').filter((line) => line.trim() !== url).join('\n').split(/\n{2,}/).filter((part) => part.trim()),
        action: { label: es ? 'Responder' : 'Answer', url }, showLink: true, language: es ? 'es' : 'en',
        footer: { reason: es ? `${request.from} te pidió esto.` : `${request.from} asked you for this.`, unsubscribeUrl: stopUrl },
      })
      const sent = await client.send({ ...email, from, to, ...replyDomain && { replyTo: reachReplyAddress(request.id, replyDomain) } }, { idempotencyKey: key })
      return 'id' in sent ? { state: 'sent', providerId: sent.id } : { state: 'failed', reason: sent.error }
    },
    ...client.check && { check: (_request, id) => client.check!(id) },
  }
}

interface LineReceipt { message: { id: string; status: string }; delivery?: { deliveredAt: string | null; readAt: string | null; failedAt: string | null } | null }

/** The part of the Hub SDK's `lines` this uses. */
export interface ReachLine {
  send(lineId: string, input: { memberId: string; text: string; idempotencyKey: string }): Promise<LineReceipt>
  sentMessage(lineId: string, messageId: string): Promise<LineReceipt>
}

const lineOutcome = ({ message, delivery }: LineReceipt): ReachOutcome => ({
  providerId: message.id,
  ...delivery?.readAt || delivery?.deliveredAt ? { state: 'delivered' as const }
    : message.status === 'failed' || delivery?.failedAt ? { state: 'failed' as const, reason: 'The phone line could not deliver it.' }
      // A dropped message may have left before its answer was lost.
      : message.status === 'dropped' ? { state: 'uncertain' as const, reason: 'The phone line lost track of it.' } : { state: 'sent' as const },
})

/** Texts, WhatsApp or iMessage over a Hub line. `member` finds the person's line member, or null when they have none. */
export function createLineSender({ lines, lineId, member }: { lines: ReachLine; lineId: string; member(address: string): Promise<string | null> }): ReachSender {
  return {
    async send({ request, text, key }) {
      const memberId = await member(request.channel === 'link' ? '' : request.person.addresses[request.channel]!)
      if (!memberId) return { state: 'failed', reason: 'This number is not set up on the phone line.' }
      try {
        return lineOutcome(await lines.send(lineId, { memberId, text, idempotencyKey: key }))
      } catch (error) {
        const status = (error as { status?: number }).status ?? 0
        // A timeout or a repeated key may still have gone out. Any other refusal did not.
        if (status < 400 || status >= 500 || status === 408 || status === 409) throw error
        return { state: 'failed', reason: `The phone line refused it (${status}).` }
      }
    },
    check: async (_request, id) => lineOutcome(await lines.sentMessage(lineId, id)),
  }
}
