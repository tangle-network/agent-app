/** Typed computer-task outcomes shared by prompt observation and the Router tool. */
export type SandboxRunFailureCode = 'sandbox_unavailable' | 'sandbox_failed' | 'sandbox_unconfirmed' | 'sandbox_empty' | 'invalid_arguments'
  /** The payer's sandbox policy allows none of the turn's models; nothing was sent. */
  | 'sandbox_model_not_allowed'

export class SandboxRunError extends Error {
  constructor(readonly code: SandboxRunFailureCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'SandboxRunError'
  }
}
