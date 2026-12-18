import { CHAT_MESSAGE_SELECTORS, defineJourneys } from '@tangle-network/agent-app/journeys'
import { readFileSync } from 'node:fs'

const task = JSON.parse(readFileSync(new URL('./task.json', import.meta.url), 'utf8'))

export default defineJourneys({
  app: '__PACKAGE_NAME__'.slice(0, 41),
  baseUrl: 'http://localhost:8787',
  identities: {
    author: { emailEnv: 'JOURNEY_AUTHOR_EMAIL', passwordEnv: 'JOURNEY_AUTHOR_PASSWORD', signIn: 'password' },
    reviewer: { emailEnv: 'JOURNEY_REVIEWER_EMAIL', passwordEnv: 'JOURNEY_REVIEWER_PASSWORD', signIn: 'password' },
  },
  chat: {
    transcript: '[data-agent-conversation]',
    assistant: CHAT_MESSAGE_SELECTORS.answers,
    newSendName: task.action,
    threadQuery: 'threadId',
    runningTurns: ({ threadId }) => '/api/chat/running?threadId=' + encodeURIComponent(threadId),
    sendPaths: [/^\/api\/chat$/],
  },
})
