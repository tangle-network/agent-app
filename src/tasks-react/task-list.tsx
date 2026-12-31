import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button, NeedsYou } from '@tangle-network/ui/primitives'
import type { TaskSummary } from '../tasks/summary'
import type { TaskClient } from './client'
import { useLiveRead } from './use-live-read'

export interface TaskListProps {
  client: TaskClient
  hrefFor(task: TaskSummary): string
  /** Finished work too. */
  all?: boolean
  /** What to do when there is nothing yet, such as a start button. */
  empty?: ReactNode
  /** The app's own line under a title: a supplier, an amount, a date. */
  renderMeta?(task: TaskSummary): ReactNode
}

export function when(at: number): string {
  const date = new Date(at)
  return date.toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
  })
}

export function ReadProblem({ message, onRetry }: { message: string; onRetry(): void }) {
  return (
    <p role="alert" className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm text-[var(--surface-danger-text)] sm:px-5">
      {message}<Button type="button" variant="outline" size="sm" onClick={onRetry}>Try again</Button>
    </p>
  )
}

/** The work, with what needs a person first and the one thing they must do. */
export function TaskList({ client, hrefFor, all = false, empty, renderMeta }: TaskListProps) {
  const { data, error, reload } = useLiveRead(all ? 'all' : 'open', (signal) => client.list({ all, signal }), (list) => list.tasks.some((task) => task.working))
  if (!data) return error ? <ReadProblem message={error.message} onRetry={reload} /> : <p role="status" className="px-4 py-3 text-sm text-muted-foreground sm:px-5">Loading the work…</p>
  return (
    <div data-task-list>
      {error && <ReadProblem message={`${error.message} This is the last copy.`} onRetry={reload} />}
      {data.tasks.length === 0 ? <div className="px-4 py-8 text-muted-foreground sm:px-5">{empty ?? 'Nothing is open.'}</div> : (
        <ul className="divide-y divide-border">
          {data.tasks.map((task) => (
            <li key={task.id}>
              <a href={hrefFor(task)} data-needs-you={task.needsYou || undefined} className="flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-accent sm:px-5">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className="block font-medium text-foreground">{task.title}</span>
                  {renderMeta && <span className="block text-sm text-muted-foreground">{renderMeta(task)}</span>}
                  {task.needsYou
                    ? <span className="mt-1 flex items-start gap-1.5 text-sm font-medium text-foreground"><NeedsYou size={18} />{task.ask}</span>
                    : <span className="mt-1 block text-sm text-muted-foreground">{task.working ? 'Working on it' : task.stateLabel} · {when(task.updatedAt)}</span>}
                </span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </a>
            </li>
          ))}
        </ul>
      )}
      {data.more && <p className="px-4 py-3 text-sm text-muted-foreground sm:px-5">There is more than this list shows.</p>}
    </div>
  )
}
