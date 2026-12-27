/**
 * `/reach`: ask a person for files or answers and get them back, by private link,
 * email, text, WhatsApp, iMessage or call.
 *
 * One request is one record with one list of states; the channel is data. A person
 * approves the exact words, who gets them and when it reminds. What comes back is
 * checked, filed and handed to `onAnswer`, and every step is an event, so times,
 * failures and cost come from the same rows. See `docs/reach.md`.
 *
 * Provider work stays outside: a channel is one {@link ReachSender} over Hub or the
 * app's mail client. Use `/tasks` when the outcome has more steps than one ask, and
 * wake the task from `onAnswer`.
 */
export * from './types'
export { DEFAULT_REACH_ACCEPT, reachBrief, reachReplyAddress, reachRequestId, type ReachConsentNeed } from './rules'
export { asksToStop, isAutomaticMail } from './words'
export { createReach, type ReachCurrent, type ReachDraft, type ReachHeld, type ReachMember, type ReachOptions, type ReachRef, type ReachService } from './service'
export { REACH_D1_SCHEMA_SQL, type ReachBefore } from './d1'
export type { ReachSeal } from './seal'
export { createReachPage, type ReachPageOptions } from './page'
export { createEmailSender, createLineSender, type ReachLine, type ReachLineOptions, type ReachMailClient } from './senders'
export { createReachTool, type ReachToolArgs, type ReachToolOptions } from './tool'
export { reachReport, type ReachReport } from './report'
