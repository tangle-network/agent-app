// Copied only into the disposable packed project for local browser proof.
// Replace the sidecar's output, never the sign-in, chat, copy or review routes.
import { createSandboxChatProducer } from '@tangle-network/agent-app/chat-routes'
import { createChatWorker } from './src/worker'
import { buildChatApp } from './src/chat'
import { buildGatewayApp } from './src/gateway'
export { TurnStreamDO } from './src/turn-lock'

async function* recordedEvents(content) {
  let text
  if (content.includes('50 units')) {
    text = 'The invoice exceeds the quote by $450. Did you approve any extra units?'
  } else if (content.includes('four more')) {
    text = 'The amended order covers 44 units at $45. The supplier billed 50, leaving 6 units ($270) in dispute. Reference ORCHID-61.'
  } else throw new Error('Unexpected turn in the recorded invoice exercise')
  yield { type: 'message.part.updated', data: { part: { type: 'text', id: 'reply', text }, delta: text } }
  yield { type: 'result', data: { finalText: text } }
}

export default createChatWorker({
  buildGatewayApp,
  buildChatApp(env) {
    if (new URL(env.BETTER_AUTH_URL).hostname !== '127.0.0.1') throw new Error('Local proof only')
    return buildChatApp(env, {
      produce: args => createSandboxChatProducer({ events: recordedEvents(args.body.content), model: 'recorded/invoice' }),
    })
  },
})
