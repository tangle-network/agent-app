/**
 * Which failed answers in a thread offer Try again, and the question each would send again. Pure: no React, no DOM.
 */
import { isViewerMessage } from '@tangle-network/ui/chat'
import type { ChatMessageSegment, ChatUiMessage } from './chat-message-types'

type NoticeSegment = Extract<ChatMessageSegment, { kind: 'notice' }>

/** A row's last error notice, which says whether its failed answer offers Try again, as its projection stamped it. */
function lastErrorNotice(message: ChatUiMessage): NoticeSegment | undefined {
  const segments = message.segments ?? []
  for (let index = segments.length - 1; index >= 0; index--) {
    const segment = segments[index]!
    if (segment.kind === 'notice' && segment.tone === 'error') return segment
  }
  return undefined
}

/** Whether a row answered its question: it shows answer text or says it failed. An empty row, or one with only
 *  thinking or tool steps, has not answered yet, so the failure written after it still belongs to the question. */
function answered(message: ChatUiMessage, failure: NoticeSegment | undefined): boolean {
  return Boolean(failure) || Boolean(message.content.trim())
    || Boolean(message.segments?.some((segment) => segment.kind === 'text' && segment.content.trim()))
}

/**
 * answer id → the viewer's question each failed answer may send again. The question is the viewer's nearest earlier
 * message with text; a message from someone else, or one without text, leaves the answer none. Only the first row
 * that answers a question, or says it failed, is that question's answer: a later row, such as an autonomous turn's,
 * never sends it again. An answer offers Try again when its last error notice is `retryable`, and stops offering it
 * once the viewer has sent the same words again.
 */
export function failedAnswerQuestions(messages: readonly ChatUiMessage[], viewerId?: string): ReadonlyMap<string, ChatUiMessage> {
  const questions = new Map<string, ChatUiMessage>()
  let question: ChatUiMessage | undefined
  for (const message of messages) {
    if (message.role === 'user') {
      const mine = !message.author || isViewerMessage(message.author, viewerId)
      const words = message.content.trim()
      if (mine && words) {
        // The viewer already sent this question again, so its earlier failed answers offer nothing more.
        for (const [answerId, asked] of questions) if (asked.content.trim() === words) questions.delete(answerId)
      }
      question = mine && words ? message : undefined
      continue
    }
    if (message.role !== 'assistant' || !question) continue
    const failure = lastErrorNotice(message)
    if (failure?.retryable === true) questions.set(message.id, question)
    if (answered(message, failure)) question = undefined
  }
  return questions
}
