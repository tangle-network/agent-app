import type { ReachAction } from './types'

const id = 'string' as const
/** What each button must send, and with `?` what it may. */
const FIELDS: Record<ReachAction['do'], Record<string, 'string' | 'boolean' | 'strings'>> = {
  approve: { id, contentHash: 'string', 'read?': 'strings' }, change: { id, 'words?': 'string', 'remind?': 'string', 'channel?': 'string' }, link: { id }, close: { id }, take_over: { id }, drop: { id },
  settle: { id, key: 'string', arrived: 'boolean' }, file: { id, item: 'string', 'askId?': 'string', 'text?': 'string' }, dismiss: { item: 'string', 'stop?': 'boolean' },
}

/** Reads what a browser sent. Anything a button does not need is dropped, and null means it is not a button we know. */
export function readAction(input: unknown): ReachAction | null {
  const sent = Object(input) as Record<string, unknown>
  if (typeof sent.do !== 'string' || !Object.hasOwn(FIELDS, sent.do)) return null
  const action: Record<string, unknown> = { do: sent.do }
  for (const [field, type] of Object.entries(FIELDS[sent.do as ReachAction['do']])) {
    const name = field.replace('?', ''), value = sent[name]
    if (type === 'strings' ? Array.isArray(value) && value.every((one) => typeof one === 'string') : typeof value === type) action[name] = value
    else if (name === field || value !== undefined) return null
  }
  return action as unknown as ReachAction
}
