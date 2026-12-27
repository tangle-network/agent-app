/**
 * `/journeys` — prove an agent app's product flows the way a person uses them:
 * recorded browser journeys as test identities, measured chat turns scored from
 * what the person saw, and videos a reviewer can watch. `agent-app-journeys`
 * runs the scripts and writes the INDEX.md a skeptical review starts from.
 *
 * Node only. Needs the optional `playwright` peer. Native WebM uses the browser
 * recording. MP4 and highlights require `ffmpeg` and `ffprobe` on PATH.
 * See docs/journeys.md.
 */
export {
  CONFIG_FILE_NAMES,
  credentialNames,
  DEFAULT_AUTH_PATHS,
  DEFAULT_CHAT_CONTRACT,
  defineJourneys,
  loadJourneysConfig,
  resolveJourneysConfig,
  threadRouteIn,
  type AuthPaths,
  type ChatContract,
  type JourneyIdentity,
  type JourneysConfig,
  type ResolvedJourneysConfig,
  type SignInMethod,
  type ThreadRoute,
} from './config.js'
export {
  DESKTOP,
  Journey,
  oneLine,
  PHONE,
  startJourney,
  type SendOptions,
  type StepOptions,
  type StepRecord,
  type TurnRecord,
} from './journey.js'
export {
  DEFAULT_FAILURE_TEXT,
  DEFAULT_STOPPED_TEXT,
  scoreTurn,
  STATUS_STALE_MS,
  turnLooksActive,
  TurnEvidence,
  type FailurePatterns,
  type TranscriptSnapshot,
  type TurnFacts,
  type TurnOutcome,
  type TurnVerdict,
} from './score.js'
export { collectJourneyFiles, renderIndex, tallyTurns, type CriticResult, type IndexInput, type JourneyFiles } from './report.js'
export { assertNoSecrets, scrubTrace } from './scrub.js'
export { clickUntilSubmitted, createSubmissionTracker, routeSubmitPaths, settleText, type SendDriveOps, type SubmissionTracker } from './send.js'
export { secretNeedles, sessionUser, storageStateFor, type SessionUser } from './session.js'
export {
  runJourneySessions,
  type JourneyCheckpoint,
  type JourneyLeg,
  type JourneyReceipt,
  type JourneySessions,
  type JourneyVisit,
} from './sessions.js'
export { chapterCues, extractFrames, highlightPlan, MAX_HIGHLIGHTS_S, postProcessVideo, rebuildVideo, type Chapter, type Cue, type HighlightSegment } from './video.js'
export {
  buildJourneyChapters, journeyChapterAt, journeyChapterVtt, verifyJourneyChapters,
  type JourneyChapter, type JourneyChapters, type JourneyClip,
} from './chapters.js'
export { LEGACY_SCOREBOARD_APP, SCOREBOARD_STATUSES, scoreboardDocId, scoreboardMetaId, scoreboardRows, type JourneySummary, type JourneySummaryEntry, type ScoreboardOptions, type ScoreboardResult, type ScoreboardStatus, type ScoreboardWrite } from './scoreboard.js'
export {
  CHAT_MESSAGE_SELECTORS, checkConversation, followSavedResult, readConversation, runConversationVisit,
  type ConversationSurface, type ConversationTurn, type ConversationView, type ConversationVisit,
} from './continuity.js'
export {
  checkScreen, isCounted, SCREEN_RULES, screenMemory, watchMotion, watchPress,
  type ScreenBox, type ScreenCheckOptions, type ScreenFacts, type ScreenFinding, type ScreenMemory, type ScreenReading, type ScreenRule,
} from './screen.js'
export { readWalks, SCREEN_RULER, WALK_KINDS, type StepScreen, type Walk, type WalkKind, type WalkRecord, type WalkStep } from './walk.js'
export { provePlants, readPlants, type Plant, type PlantResult } from './plants.js'
export { checkPlants, journeyRegistry, journeyRows } from './walk-ledger.js'
export { teardownSummary, writeTeardown, type TeardownInput } from './teardown.js'
export {
  QUESTIONS, readVerdict, takePlanted, writePacket, writeVerdict,
  type Answer, type Ask, type PlantedPicture, type PlantedScreen, type QuestionId, type Verdict,
} from './questions.js'
export {
  STRANGER_ROWS, strangerCheck, type Account as StrangerAccount, type StrangerCase, type StrangerCheckOptions, type StrangerResult, type StrangerRow,
} from './stranger-check.js'
export type { Message as StrangerMessage } from './stranger-app.js'
export { loadJob, shows, type ExpectedMessage, type Fact, type KnownAnswer, type LoadedJob, type StrangerJob } from './stranger-job.js'
export { commandStranger, modelStranger, type Stranger, type StrangerMove, type StrangerSees } from './stranger.js'
