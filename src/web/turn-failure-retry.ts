/**
 * Whether a failed answer offers Try again. The server stamps the answer on each failure notice (`retryable`) and the
 * browser reads it back, so both decide the same way; a notice stored before the stamp is read by its code and its
 * fixed sentence. A refusal, a funding stop, a charged answer, a named provider wait and the person's own Stop would
 * fail the same way again or need something else first, so none offers it. Browser-safe: no server imports.
 */
import { getChatFundingRecovery } from './turn-funding-recovery'

/** The typed code for a harness whose model refused its key, so a product can tell it from other stream failures. */
export const MODEL_KEY_REFUSED_CODE = 'model.key_refused'

/** The fixed sentence for each failure class a person reads in its own words (`failure-wording`). */
export const FAILURE_SENTENCES = {
  settlement: 'The answer above is complete.',
  model_key_refused: "The assistant's model refused its access key, so this message was not answered. "
    + 'If the assistant has just started, send it again in a minute; if this repeats, tell the team.',
  budget_exhausted: "This assistant's spending budget is used up. Raise its cap or wait for it to reset, then send again.",
  balance_low: 'Insufficient credits to cover this request. Add funds, then send again.',
  model_policy: "That model isn't available here. Choose another model and send again.",
  grant_model_unsupported: "This assistant's model can't run here. Ask the team to choose a supported model.",
  grant_activation_missing: "This assistant couldn't connect to its model. Tell the team; sending again won't help.",
  profile_unsupported: "This assistant's setup can't run here. Ask the team to update it.",
  provider_retry: 'The model provider is busy, so the request is being retried.',
  provider_quota: "The model provider's usage limit for this model is used up. Choose another model or wait for the limit "
    + 'to reset, then send again.',
  session_busy: 'The chat is still answering an earlier message. Send yours again when that answer is done.',
  subscription_ended: 'The sign-in to your subscription ended, so this message was not answered. Connect it again, then send your message.',
  subscription_unconfirmed: 'The sign-in to your subscription could not be renewed just now, so this message was not answered. Send it again in a minute.',
}

/** A class a person reads in its fixed sentence above. */
export type FailureSentenceClass = keyof typeof FAILURE_SENTENCES

/** The Sandbox's typed code for a provider whose usage quota for the turn's model is spent until it resets (agent-container
 *  `runtime-error-codes.ts`; `AgentRunOutcome.resetAt` says when). A short rate limit stays `rate_limit_error`. */
const PROVIDER_QUOTA_CODE = 'provider_quota_exhausted'

/** The Sandbox's typed code for a message it refused because the session is still answering an earlier one. Sending again
 *  works once that answer has ended, so this class is no refusal below and keeps Try again. */
export const SESSION_BUSY_CODE = 'SESSION_BUSY'

/** The Sandbox's typed codes for a turn it did not run on the person's own subscription (`cliAuth`, agent-container
 *  `stored-seat-credentials.md`): the vendor no longer renews the login, which only signing in again mends, or the renewal
 *  could not be confirmed, which sending again may. Neither turn reached a model, on the subscription or on anything else. */
export const SUBSCRIPTION_ENDED_CODE = 'STORED_LOGIN_ENDED'
export const SUBSCRIPTION_UNCONFIRMED_CODE = 'STORED_LOGIN_RENEWAL_UNCONFIRMED'

/** How a provider wait's sentence opens; its time follows. */
export const PROVIDER_WAIT_OPENING = 'The model provider asked us to wait.'

type RefusalClass = 'model_policy' | 'budget_exhausted' | 'grant_model_unsupported' | 'grant_activation_missing'
  | 'profile_unsupported' | 'model_key_refused' | 'provider_quota' | 'subscription_ended'

/** Refusals by code, each read as its class's fixed sentence: they fail the same way again, so none offers Try again. */
export const REFUSAL_CLASS_BY_CODE: ReadonlyMap<string, RefusalClass> = new Map<string, RefusalClass>([
  ['MODEL_REFUSED', 'model_policy'], ['model_policy_denied', 'model_policy'], ['budget_exceeded', 'budget_exhausted'],
  ['grant_model_unsupported', 'grant_model_unsupported'], ['grant_activation_missing', 'grant_activation_missing'],
  ['profile_unsupported', 'profile_unsupported'], [MODEL_KEY_REFUSED_CODE, 'model_key_refused'],
  [PROVIDER_QUOTA_CODE, 'provider_quota'], [SUBSCRIPTION_ENDED_CODE, 'subscription_ended'],
])

/** Failure classes that offer no Try again: every refusal (a spent provider quota among them), funding, a low balance, a
 *  charged answer whose settlement failed, a provider wait whose sentence names the time, and the person's own Stop. */
const WITHOUT_TRY_AGAIN: ReadonlySet<string> = new Set([...REFUSAL_CLASS_BY_CODE.values(), 'funding', 'balance_low',
  'settlement', 'provider_wait', 'stopped'])

/** The sentences of the classes above, for a stored notice that carries one under a generic code. */
const SENTENCES_WITHOUT_TRY_AGAIN: readonly string[] = [...new Set(REFUSAL_CLASS_BY_CODE.values())]
  .map((refusal) => FAILURE_SENTENCES[refusal]).concat(FAILURE_SENTENCES.balance_low, FAILURE_SENTENCES.settlement)

/** Whether a failure of this class (`failure-wording`'s `FailureView.class`) offers Try again. */
export function failureClassOffersTryAgain(failureClass: string): boolean {
  return !WITHOUT_TRY_AGAIN.has(failureClass)
}

/** The Sandbox's reason for an execution the person stopped. */
export function isUserStopReason(reason: unknown): boolean {
  return reason === 'Execution cancelled by user' || reason === 'Execution cancelled by the user'
}

/** Whether a transcript notice offers Try again. A boolean `retryable` the server stamped decides. An error notice
 *  stored without one is read by its code and its fixed sentence: a refusal, funding, settlement or provider wait, or
 *  the person's own Stop, offers none, and any other failure offers it. A warning never offers it. */
export function noticeOffersTryAgain(notice: { noticeKind?: unknown; code?: unknown; retryable?: unknown; text?: unknown }): boolean {
  if (notice.noticeKind !== 'error') return false
  if (typeof notice.retryable === 'boolean') return notice.retryable
  const code = typeof notice.code === 'string' ? notice.code : ''
  if (REFUSAL_CLASS_BY_CODE.has(code) || code === 'PAYMENT_REQUIRED' || code.startsWith('settlement_')) return false
  const text = typeof notice.text === 'string' ? notice.text : ''
  if (getChatFundingRecovery({ code, message: text }) || isUserStopReason(text)) return false
  return !text.includes(PROVIDER_WAIT_OPENING) && !SENTENCES_WITHOUT_TRY_AGAIN.some((sentence) => text.includes(sentence))
}
