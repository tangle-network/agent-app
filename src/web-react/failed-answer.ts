/**
 * Which failed answers in a thread offer Try again, and the question each would send again. Pure: no React, no DOM.
 */
import { isViewerMessage } from '@tangle-network/ui/chat'
import type { ChatUiMessage } from './chat-message-types'

/** Whether a row's last error notice offers Try again, as its projection stamped it. */
function offersTryAgain(message: ChatUiMessage): boolean {
  const errors = (message.segments ?? []).filter((segment) => segment.kind === 'notice' && segment.tone === 'error')
  const last = errors[errors.length - 1]
  return last?.kind === 'notice' && last.retryable === true
}

/**
 * answer id → the viewer's question each failed answer may send again. The question is the viewer's nearest earlier
 * message with text; a message from someone else, or one without text, leaves the answer none. An answer offers it
 * when its last error notice is `retryable`, and stops offering it once the viewer has sent the same words again.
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
    if (message.role === 'assistant' && question && offersTryAgain(message)) questions.set(message.id, question)
  }
  return questions
}
