import type { TaskKind, TaskKindInput, TaskStateSpec } from './types'

export const DEFAULT_MAX_ATTEMPTS = 3
export const DEFAULT_LEASE_MS = 10 * 60_000
export const DEFAULT_MAX_UNMET = 5

/**
 * Check a task kind when the app loads, so a misspelled state or action fails
 * there and not days into a customer's task.
 */
export function defineTaskKind(input: TaskKindInput): TaskKind {
  const problems: string[] = []
  const known = (names: object, name: string) => Object.hasOwn(names, name)
  const needState = (name: string, where: string) => {
    if (!known(input.states, name)) problems.push(`${where} names the unknown state "${name}"`)
  }
  const needAction = (name: string, where: string) => {
    if (!known(input.actions, name)) problems.push(`${where} names the unknown action "${name}"`)
  }

  needState(input.initial, 'initial')
  if (known(input.states, input.initial) && input.states[input.initial]!.terminal) problems.push('initial is a terminal state')

  for (const [name, state] of Object.entries(input.states)) {
    if (state.terminal && (state.on || state.enter?.length || state.after?.length)) {
      problems.push(`state "${name}" is terminal and cannot have on, enter or after`)
    }
    for (const [event, next] of Object.entries(state.on ?? {})) needState(next, `state "${name}" on "${event}"`)
    for (const action of state.enter ?? []) needAction(action, `state "${name}" enter`)
    for (const timer of state.after ?? []) {
      const where = `state "${name}" after ${timer.ms} ms`
      if (!(timer.ms > 0) || !Number.isFinite(timer.ms)) problems.push(`${where} needs a positive ms`)
      if (!timer.action && !timer.goto) problems.push(`${where} needs an action or goto`)
      if (timer.max !== undefined && !(timer.max >= 1)) problems.push(`${where} needs max of at least 1`)
      if (timer.action) needAction(timer.action, where)
      if (timer.goto) needState(timer.goto, where)
    }
  }
  for (const [name, action] of Object.entries(input.actions)) {
    if (action.maxAttempts !== undefined && !(action.maxAttempts >= 1)) problems.push(`action "${name}" needs maxAttempts of at least 1`)
    if (action.leaseMs !== undefined && !(action.leaseMs > 0)) problems.push(`action "${name}" needs a positive leaseMs`)
  }

  const verify = input.verify
  if (verify) {
    needAction(verify.action, 'verify')
    if (known(input.actions, verify.action) && input.actions[verify.action]!.external) problems.push('the verify action cannot be external')
    needState(verify.unmet, 'verify.unmet')
    if (verify.exhausted) needState(verify.exhausted, 'verify.exhausted')
    for (const name of [verify.unmet, verify.exhausted]) {
      if (name && input.states[name]?.terminal === 'succeeded') problems.push(`an unmet outcome cannot move to the succeeded state "${name}"`)
    }
    if (known(input.states, verify.unmet) && input.states[verify.unmet]!.terminal) problems.push('verify.unmet is a terminal state')
  } else if (Object.values(input.states).some((state) => state.terminal === 'succeeded')) {
    problems.push('a kind with a succeeded state needs verify')
  }

  let states: Record<string, TaskStateSpec> = { ...input.states }
  let cancelledState = Object.keys(states).find((name) => states[name]!.terminal === 'cancelled')
  if (!cancelledState) {
    cancelledState = 'cancelled'
    if (known(states, cancelledState)) problems.push('the state "cancelled" must be terminal: "cancelled"')
    else states = { ...states, cancelled: { label: 'Cancelled', terminal: 'cancelled' } }
  }

  if (problems.length) throw new Error(`Task kind "${input.kind}" is invalid: ${problems.join('; ')}`)
  return { ...input, states, cancelledState }
}
