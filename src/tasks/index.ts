/**
 * `/tasks`: a durable record of an outcome someone wants, kept moving until it
 * is verified.
 *
 * An app declares its own states, events, time triggers and actions with
 * {@link defineTaskKind}. A task then waits days for a reply, follows up when none
 * comes, asks a person before anything leaves the app, checks the result against
 * its acceptance criteria and tries again with what was missing.
 *
 * Use `/missions` for a plan whose steps are known when it starts and run once,
 * in order, under one owner. Use a task when the path depends on what other
 * people do, when it can go back to an earlier state, or when finishing means
 * proving an outcome instead of completing a list. A task's action may start a
 * mission.
 *
 * The task is the app's record; it does not run agents. Its actions call the
 * sandbox runtime or a platform workflow and return `pending` with a pointer
 * until that work settles. The app calls `tick` from its scheduled handler.
 *
 * What the engine guarantees: one write wins per revision; overlapping ticks
 * never run the same attempt; an external action runs only with content a person
 * approved. What it cannot: after a crash mid-action, only the provider knows if
 * the effect happened. Such a run stops as `uncertain` for a person, unless the
 * action declares `onUnknown: 'retry'` because its provider drops a repeated
 * `runId`.
 */
export * from './types'
export { defineTaskKind } from './define'
export { createTaskService } from './service'
export { taskBrief } from './brief'
export { isOpenTask, taskNeeds, type TaskNeed } from './needs'
export { taskSummary, type StoppedRun, type TaskSummary, type WaitingRun } from './summary'
export { createTaskRoutes, TaskInputError, type StartTask, type TaskInbox, type TaskMember, type TaskPageData, type TaskRole, type TaskRoutesOptions } from './routes'
export { createInMemoryTaskStore } from './memory-store'
export { createD1TaskStore, TASKS_D1_SCHEMA_SQL, type TaskD1Database, type TaskD1Statement } from './d1'
