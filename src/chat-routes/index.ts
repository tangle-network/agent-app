/**
 * `/chat-routes` — the assembled server chat vertical (issue #188 Phase 1).
 *
 * Subpath-only (NOT re-exported from the root barrel): `turn-routes` imports
 * the optional `@tangle-network/agent-runtime` peer at module top, same rule
 * as `/app-auth`. The browser-safe wire contract lives in `./wire` and is
 * re-exported through `/web-react`'s chat-stream glue.
 */

export * from './wire'
export { composeAgentProducers, SPEAKER_EVENT, speakerPart } from './agent-producers'
export * from './binary-sniff'
export * from './attachment-validation'
export * from './turn-routes'
export type { ChatTurnPrefetch, ChatTurnPrefetchArgs, ChatTurnPrefetchIdentity } from './turn-prefetch'
export * from './turn-progress'
export * from './redact-values'
export * from './gateway-adapter'
export * from './stale-turn-lock'
export * from './sandbox-producer'
export * from './router-producer'
export * from './hybrid-producer'
export * from './protected-runtime-producer'
export * from './model-failover-stream'
export * from './draft-persistence'
export * from './detached-turn'
export {
  type CompletedReply,
  type CompletedSandboxTurnSource,
  type ReadCompletedSandboxTurnOptions,
  readCompletedSandboxTurn,
  recoverSandboxAssistantMessage,
} from './completed-sandbox-turn'
export * from './native-completion'
export type { NativeTurnTimingFacts, NativeCompletionHandoffOptions, NativeCompletionProjection } from './native-turn-timing'
export * from './plan-follow-up'
export * from './durable-projection'
export * from './upload'
export * from './file-index'
export * from './attachment-store'
export * from './resolve-attachments'
export * from './attachment-upload'
export * from './dispatch-parts'
export * from './promote-file-part'
export * from './intelligence'
export * from './cancellation'
export * from './steer'

export * from './stored-attachments'

export type { ChatTurnStoreBindings } from './route-storage'
export type { ChatTurnEnvironment, ChatTurnDefaultBackend, ChatTurnSandboxBinding, ChatTurnCompletionRegistration } from './default-backend'
