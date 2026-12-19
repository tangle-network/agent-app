import { describe, expect, it } from 'vitest'
import {
  FAILURE_SENTENCES,
  failureClassOffersTryAgain,
  isUserStopReason,
  noticeOffersTryAgain,
  REFUSAL_CLASS_BY_CODE,
} from './turn-failure-retry'

const error = (fields: Record<string, unknown>) => ({ noticeKind: 'error', text: 'The answer did not arrive.', ...fields })

describe('which failed answers offer Try again', () => {
  it.each([...REFUSAL_CLASS_BY_CODE.keys()])('a refusal by code %s offers none: it fails the same way again', (code) => {
    expect(noticeOffersTryAgain(error({ code }))).toBe(false)
    expect(failureClassOffersTryAgain(REFUSAL_CLASS_BY_CODE.get(code)!)).toBe(false)
  })

  it.each(['insufficient_credits', 'paid_access_required', 'funding_required', 'PAYMENT_REQUIRED', 'settlement_over_limit'])(
    'a stored %s notice offers none', (code) => {
      expect(noticeOffersTryAgain(error({ code }))).toBe(false)
    })

  it.each(['funding', 'balance_low', 'settlement', 'provider_wait', 'stopped'])('the %s class offers none', (failureClass) => {
    expect(failureClassOffersTryAgain(failureClass)).toBe(false)
  })

  it.each(['runtime_failure', 'not_arrived', 'interrupted'])('the %s class offers it', (failureClass) => {
    expect(failureClassOffersTryAgain(failureClass)).toBe(true)
  })

  it.each(['native_completion_failed', 'native_dispatch_refused', 'director.execution_failed', 'turn.failed', 'sandbox.stream_error', undefined])(
    'a stored %s failure without a stamp offers it', (code) => {
      expect(noticeOffersTryAgain(error({ code }))).toBe(true)
    })

  it('lets the stamp the server wrote decide over the code, either way', () => {
    expect(noticeOffersTryAgain(error({ code: 'MODEL_REFUSED', retryable: true }))).toBe(true)
    expect(noticeOffersTryAgain(error({ code: 'native_completion_failed', retryable: false }))).toBe(false)
  })

  it('reads an unstamped notice by the fixed sentence a refusal stored under a generic code', () => {
    for (const sentence of [FAILURE_SENTENCES.budget_exhausted, FAILURE_SENTENCES.balance_low, FAILURE_SENTENCES.model_policy,
      `The sandbox agent returned an error before producing a visible answer.\n\nError: ${FAILURE_SENTENCES.profile_unsupported}`,
      'Insufficient credits. Open billing to add funds before trying again.',
      'The model provider asked us to wait. Try again after 03:04:05 UTC on 2030-01-02.']) {
      expect(noticeOffersTryAgain(error({ code: 'sandbox.stream_error', text: sentence }))).toBe(false)
    }
  })

  it("offers none on the person's own Stop or on a warning", () => {
    expect(isUserStopReason('Execution cancelled by user')).toBe(true)
    expect(isUserStopReason('Execution cancelled by the user')).toBe(true)
    expect(isUserStopReason('Execution cancelled by the user; stderr: x')).toBe(false)
    expect(noticeOffersTryAgain(error({ code: 'native_completion_failed', text: 'Execution cancelled by the user' }))).toBe(false)
    expect(noticeOffersTryAgain({ noticeKind: 'warning', code: 'turn.failed', text: 'The model provider is busy.' })).toBe(false)
    expect(noticeOffersTryAgain({ noticeKind: 'warning', retryable: true, text: 'x' })).toBe(false)
  })
})
