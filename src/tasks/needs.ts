import type { TaskRecord, TaskRun } from './types'

export function isOpenTask(task: Pick<TaskRecord, 'completedAt'>): boolean {
  return task.completedAt === null
}

/** One thing only a person can do. */
export type TaskNeed =
  | { type: 'approval'; run: TaskRun }
  | { type: 'uncertain'; run: TaskRun }
  | { type: 'signoff'; target: string }
  | { type: 'attention'; reason: string }

/** What a task is waiting on a person for, for an inbox or a badge. */
export function taskNeeds(task: TaskRecord): TaskNeed[] {
  const needs: TaskNeed[] = []
  for (const run of task.runs) {
    if (run.status === 'awaiting_approval') needs.push({ type: 'approval', run })
    if (run.status === 'uncertain') needs.push({ type: 'uncertain', run })
  }
  if (task.closing?.phase === 'signoff') needs.push({ type: 'signoff', target: task.closing.target })
  if (task.attention) needs.push({ type: 'attention', reason: task.attention.reason })
  return needs
}
