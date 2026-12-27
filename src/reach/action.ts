import type { ReachAction } from './types'

/** What each button must send, and with `?` what it may. */
const FIELDS: Record<ReachAction['do'], Record<string, 'string' | 'boolean'>> = {
  approve: { contentHash: 'string' }, change: { 'words?': 'string', 'remind?': 'string', 'channel?': 'string' }, link: {}, close: {}, accept: {}, take_over: {}, drop: {},
  settle: { key: 'string', arrived: 'boolean' }, file: { item: 'string', 'askId?': 'string', 'text?': 'string' }, dismiss: { item: 'string', 'stop?': 'boolean' },
}

/** Reads what a browser sent. Anything a button does not need is dropped, and null means it is not a button we know. */
export function readAction(input: unknown): ReachAction | null {
  const sent = Object(input) as Record<string, unknown>
  if (typeof sent.do !== 'string' || !Object.hasOwn(FIELDS, sent.do) || typeof sent.id !== 'string') return null
  const action: Record<string, unknown> = { do: sent.do, id: sent.id }
  for (const [field, type] of Object.entries(FIELDS[sent.do as ReachAction['do']])) {
    const name = field.replace('?', ''), value = sent[name]
    if (typeof value === type) action[name] = value
    else if (name === field || value !== undefined) return null
  }
  return action as unknown as ReachAction
}
