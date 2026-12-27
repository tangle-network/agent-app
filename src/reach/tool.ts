import { defineAppTool, ToolInputError, type AppToolContext, type AppToolDefinition } from '../tools'
import type { ReachService } from './service'
import type { NewReach, ReachAsk, ReachChannel, ReachRequest } from './types'

export interface ReachToolArgs { personId: string; record: Record<string, string>; title: string; asks: ReachAsk[]; channel?: ReachChannel; words?: string }

export type ReachToolOptions = {
  reach: ReachService
  /** Defaults to `ask_person`. */
  name?: string
  /** When to use it. That nothing is sent before someone approves it is always added. */
  description?: string
  /** A stored policy that already covers this kind of ask: return its name to send without a press. It goes out, and is filed, as the signed-in person. */
  policy?(request: ReachRequest, context: AppToolContext): Promise<string | null>
} & (
  /** Look the ids up in the signed-in workspace. Names, addresses and the company come from here, never from the model. */
  | { resolve(args: ReachToolArgs, context: AppToolContext): Promise<Pick<NewReach, 'from' | 'person' | 'channel' | 'record'> & Partial<NewReach> | null>; fixed?: undefined }
  /** The whole request, when the conversation already settles who and what. The model then only words it. */
  | { fixed(context: AppToolContext): Promise<Omit<NewReach, 'workspaceId' | 'words'> | null> }
)

const text = (description: string) => ({ type: 'string', description })
const WORDS = { words: text('The message, in the person’s language. {link} marks the private link. Leave out for a short standard message.') }
const ALL = {
  personId: text('Id of the contact to ask.'), record: { type: 'object', additionalProperties: { type: 'string' }, description: 'Ids of the record the answer belongs to, by name.' }, title: text('What is needed, in a few words the person will read.'),
  channel: { type: 'string', enum: ['link', 'email', 'sms', 'whatsapp', 'imessage', 'call'], description: 'Leave out to use the person’s usual channel.' }, ...WORDS,
  asks: { type: 'array', minItems: 1, maxItems: 10, items: {
    type: 'object', additionalProperties: false, required: ['id', 'kind', 'label'],
    properties: { id: text('Short id: letters, digits, - or _.'), kind: { type: 'string', enum: ['file', 'text', 'choice'] }, label: text('What the person reads above the field.'), required: { type: 'boolean' }, options: { type: 'array', items: { type: 'string' } } },
  } },
}

/** Lets an agent draft a request. A person approves it, unless a stored policy does. */
export function createReachTool(options: ReachToolOptions): AppToolDefinition<ReachToolArgs> {
  const { reach, policy, name = 'ask_person', description = 'Draft a request to a person outside the app for files or answers.' } = options
  return defineAppTool<ReachToolArgs>({
    name,
    description: `${description} It is not sent until someone approves it. Say it is drafted, never that it was sent.`,
    parameters: { type: 'object', additionalProperties: false, ...options.fixed ? { properties: WORDS } : { required: ['personId', 'record', 'title', 'asks'], properties: ALL } },
    async execute(args, context) {
      if (!options.fixed && !Array.isArray(args.asks)) throw new ToolInputError('invalid_asks', 'asks must be a list.')
      const known = options.fixed ? await options.fixed(context) : await options.resolve(args, context)
      if (!known) throw new ToolInputError('not_found', options.fixed ? 'Nobody can be asked from here.' : 'No such person or record in this workspace.', 404)
      const { title, asks, channel, words } = args
      const drafted = await reach.draft({ ...options.fixed ? {} : { title, asks }, words, ...known, ...!options.fixed && channel && { channel }, workspaceId: context.workspaceId } as NewReach, `agent for ${context.userId}`)
      if (!drafted.succeeded) throw new ToolInputError(drafted.code, drafted.error)
      // A request someone else already made keeps its own words and its own approval.
      const { request, blocked, existing } = drafted.value, rule = blocked || existing ? null : await policy?.(request, context)
      const sent = rule ? await reach.approve(request, { contentHash: request.contentHash, by: context.userId, policy: rule }) : null
      const state = sent?.succeeded ? sent.value.request.state : request.state, next = state === 'draft' ? 'A person has to approve this before it goes.' : 'It was approved by a stored policy.'
      return { requestId: request.id, state, words: request.words, ...blocked && { cannotSend: blocked.reason, instead: blocked.instead },
        next: existing ? `They already have this open request, so nothing new was made.${state === 'draft' ? ` ${next}` : ''}` : next }
    },
  })
}
