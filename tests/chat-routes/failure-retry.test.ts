/**
 * The server's Try again decision reads failure-wording's own classes: every class a person reads in its fixed
 * sentence because it would fail the same way again offers none, and the plain failure offers it.
 */
import { describe, expect, it } from 'vitest'
import { classifyFailure, FAILED_TURN_TEXT, personFacing } from '../../src/chat-routes/failure-wording'
import { FAILURE_SENTENCES, failureClassOffersTryAgain, noticeOffersTryAgain, REFUSAL_CLASS_BY_CODE } from '../../src/web/turn-failure-retry'

const view = (reason: string, code?: string, status?: unknown) =>
  personFacing({ log: () => {}, failedTurnText: FAILED_TURN_TEXT }).view(reason, code, status)

/** Z.ai's refusal of a GLM Coding Plan whose week is spent, as OpenCode reported it on disco.tangle.tools on 20 Dec. */
const SPENT_WEEK = 'OpenCode prompt returned an invalid assistant message (APIError 429) (upstream code 1310): '
  + 'Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-12-24 01:25:50'

describe('Try again follows the failure class a person reads', () => {
  it.each([
    ['the Router budget phrase', "This key's monthly budget is exhausted. Increase the cap.", undefined, undefined, 'budget_exhausted'],
    ['a balance too low for one request', 'Available credits cannot cover this request.', undefined, undefined, 'balance_low'],
    ['HTTP 402', 'The request was refused.', undefined, 402, 'funding'],
    ['missing funds by code', 'Payment required', 'insufficient_credits', undefined, 'funding'],
    ['a refused model key', 'Invalid API key', undefined, undefined, 'model_key_refused'],
    ['a provider wait', 'Rate limited, reset at 2030-01-02T03:04:05Z', undefined, undefined, 'provider_wait'],
    ['a model policy refusal', 'Outside the allowed models.', 'MODEL_REFUSED', undefined, 'model_policy'],
    ['a spent provider plan by its upstream code', SPENT_WEEK, undefined, 429, 'provider_quota'],
    ['a spent provider plan in its 5-hour window', 'OpenCode session error (APIError 429) (upstream code 1308): Usage limit '
      + 'reached for 5 hour. Your limit will reset at 2026-12-20 09:00:00', undefined, 429, 'provider_quota'],
  ])('%s offers none', (_kind, reason, code, status, failureClass) => {
    const live = view(reason, code, status)
    expect(live.class).toBe(failureClass)
    expect(classifyFailure(reason, code, status)).toEqual(live)
    expect(failureClassOffersTryAgain(live.class)).toBe(false)
  })

  it('a failure nothing names reads the plain sentence and offers Try again', () => {
    const reason = 'opencode execution failed: the harness exited (killed by SIGTERM)'
    expect(view(reason, 'AGENT_EXECUTION_FAILED')).toEqual({ class: 'runtime_failure', shown: FAILED_TURN_TEXT })
    expect(classifyFailure(reason, 'AGENT_EXECUTION_FAILED')).toEqual({ class: 'runtime_failure', shown: FAILED_TURN_TEXT })
    expect(failureClassOffersTryAgain('runtime_failure')).toBe(true)
  })

  it.each([
    ['a short rate limit', 'OpenCode session error (APIError 429) (upstream code 1302): Rate limit reached for requests', 'rate_limit_error'],
    ['an overloaded provider', 'OpenCode session error (APIError 429) (upstream code 1305): The service may be temporarily overloaded', undefined],
  ])('%s at HTTP 429 reads the plain sentence and offers Try again', (_kind, reason, code) => {
    expect(view(reason, code, 429)).toEqual({ class: 'runtime_failure', shown: FAILED_TURN_TEXT })
    expect(failureClassOffersTryAgain('runtime_failure')).toBe(true)
  })

  it("a product's sentence replaces the class's shared one, and the class still decides Try again", () => {
    const own = 'This plan is spent. Choose another model in Settings.'
    const person = personFacing({ log: () => {}, failedTurnText: FAILED_TURN_TEXT, failureSentences: { provider_quota: own } })
    expect(person.view(SPENT_WEEK, undefined, 429)).toEqual({ class: 'provider_quota', shown: own })
    expect(person.view(`opencode execution failed: ${SPENT_WEEK}`, 'provider_quota_exhausted', 429)).toEqual({ class: 'provider_quota', shown: own })
    expect(person.view('Outside the allowed models.', 'MODEL_REFUSED')).toEqual({ class: 'model_policy', shown: FAILURE_SENTENCES.model_policy })
    expect(failureClassOffersTryAgain('provider_quota')).toBe(false)
  })

  it('a charged answer whose settlement failed offers none: sending again would charge again', () => {
    const settled = personFacing({ log: () => {}, failedTurnText: FAILED_TURN_TEXT, hasAnswer: () => true })
      .view('Provider settlement exceeded execution limits', 'settlement_over_limit')
    expect(settled).toEqual({ class: 'settlement', shown: FAILURE_SENTENCES.settlement })
    expect(failureClassOffersTryAgain(settled.class)).toBe(false)
  })

  it.each([...REFUSAL_CLASS_BY_CODE])('the refusal code %s reads its own sentence and offers none, live and stored', (code, refusal) => {
    const live = view('any reason', code)
    expect(live).toEqual({ class: refusal, shown: FAILURE_SENTENCES[refusal] })
    expect(failureClassOffersTryAgain(live.class)).toBe(false)
    expect(noticeOffersTryAgain({ noticeKind: 'error', code, text: live.shown })).toBe(false)
  })
})
