// Keep the next step a projection of the existing record. The Worker owns
// access to that record. A streaming delta or a tool trace is never a draft.
export interface Task { opening: string; action: string; review: boolean }
type SavedMessage = { readonly id: string; readonly role: string; readonly content: string }

export function nextStep(task: Task, saved: readonly SavedMessage[], state: {
  opening?: boolean; pending?: boolean; waitingForInput?: boolean; recovery?: boolean
}) {
  if (state.recovery) return { kind: 'recover' } as const
  if (state.opening || state.pending) return { kind: 'waiting' } as const
  if (state.waitingForInput) return { kind: 'answer' } as const
  const last = saved.at(-1)
  if (task.review && last?.role === 'assistant' && last.id && typeof last.content === 'string' && last.content.trim()) {
    return { kind: 'review', id: last.id, text: last.content } as const
  }
  return { kind: 'compose', label: saved.length ? 'Send' : task.action } as const
}

export function canExport(task: Task, shown: { id: string; text: string }, saved: readonly SavedMessage[], pending: boolean) {
  const current = nextStep(task, saved, { pending })
  return current.kind === 'review' && current.id === shown.id && current.text === shown.text
}
