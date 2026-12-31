import { isOpenTask, taskNeeds } from './needs'
import type { TaskKind, TaskRecord, TaskVerdict } from './types'

/** Something a person must approve before it runs, with the exact content. */
export interface WaitingRun {
  runId: string
  label: string
  payload: unknown
  payloadHash: string
  /** Why it cannot run even if approved. Set by the app's `blocked` check, so nobody approves what cannot go. */
  blocked?: string
}

/** A step that was refused. `retryAt` is null once it has given up. */
export interface StoppedRun {
  runId: string
  label: string
  reason: string
  retryAt: number | null
  /** Reaches someone or something outside the app. */
  external: boolean
}

/** One task as a list, a page, a badge, an email or a chat answer shows it. */
export interface TaskSummary {
  id: string
  kind: string
  kindLabel: string
  title: string
  goal: string
  state: string
  stateLabel: string
  open: boolean
  /** A person here has to do something. Every count and list reads this one answer. */
  needsYou: boolean
  /** What that is, in one line. Null when nobody here has to act. */
  ask: string | null
  /** The app is doing something now, so read it again soon. */
  working: boolean
  waiting: WaitingRun[]
  stopped: StoppedRun[]
  /** Nobody knows whether these happened. A person says. */
  uncertain: { runId: string; label: string; attemptId: string }[]
  /** The checked result, while it waits for a person to accept it. */
  signOff: TaskSummary['verdict']
  /** Why it cannot be accepted yet, from the app's `blocked` check. */
  signOffBlocked?: string
  verdict: (TaskVerdict & { at: number }) | null
  attention: { reason: string; at: number } | null
  acceptance: string[]
  ownerId: string | null
  createdAt: number
  updatedAt: number
  completedAt: number | null
}

/**
 * What one task shows people. Lists, pages, count badges, emails and chat tools
 * all read this, so "nothing to do" never means two things.
 */
export function taskSummary(task: TaskRecord, kind: TaskKind): TaskSummary {
  const open = isOpenTask(task)
  const label = (action: string) => kind.actions[action]?.label ?? action
  const waiting = task.runs.filter((run) => run.status === 'awaiting_approval')
    .map((run) => ({ runId: run.id, label: label(run.action), payload: run.payload, payloadHash: run.payloadHash ?? '' }))
  // A step that keeps being refused looks busy. Say so, and why.
  const stopped = task.runs.filter((run) => run.error && (run.status === 'queued' || run.status === 'failed')).map((run) => ({
    runId: run.id, label: label(run.action), reason: run.error!, retryAt: run.status === 'queued' ? run.notBefore : null,
    external: kind.actions[run.action]?.external === true,
  }))
  const uncertain = task.runs.filter((run) => run.status === 'uncertain')
    .map((run) => ({ runId: run.id, label: label(run.action), attemptId: run.leaseId ?? '' }))
  const signOff = task.closing?.phase === 'signoff' ? task.verdict : null
  const unsent = stopped.find((run) => run.external || run.retryAt === null)
  const state = kind.states[task.state]
  const ask = !open ? null
    : waiting[0] ? `Approve: ${waiting[0].label}`
      : uncertain[0] ? `Say whether this happened: ${uncertain[0].label}`
        : signOff ? 'Accept the result'
          : task.attention?.reason ?? (unsent ? `${unsent.label}: ${unsent.reason}` : task.closing ? null : state?.needsPerson ?? null)
  return {
    id: task.id, kind: task.kind, kindLabel: kind.label ?? task.kind, title: task.title, goal: task.goal, state: task.state,
    stateLabel: signOff ? 'Waiting for your sign-off' : task.closing ? 'Checking the result' : state?.label ?? task.state,
    open, needsYou: open && (taskNeeds(task).length > 0 || ask !== null), ask,
    working: task.runs.some((run) => run.status === 'running' || (run.status === 'queued' && !run.error)),
    waiting, stopped, uncertain, signOff, verdict: task.verdict, attention: task.attention, acceptance: task.acceptance,
    ownerId: task.ownerId, createdAt: task.createdAt, updatedAt: task.updatedAt, completedAt: task.completedAt,
  }
}
