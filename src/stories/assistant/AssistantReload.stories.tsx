import type { Meta, StoryObj } from '@storybook/react'
import {
  type AssistantClient,
  AssistantClientProvider,
  AssistantDock,
  AssistantLauncherProvider,
} from '../../assistant'
import type { ChatMessage, PendingProposal } from '../../assistant/types'
import { STORY_USER_ID, stubClient } from './fixtures'

/**
 * The dock against a server that outlives the page: reload the story while an
 * answer is being written, or after a card was cancelled. The chat must come
 * back as the server has it. Ask anything for a slow answer; ask to stop
 * something for a card.
 */
const meta: Meta<typeof AssistantDock> = {
  title: 'Assistant/Reload',
  component: AssistantDock,
  parameters: { layout: 'fullscreen' },
}

export default meta

const THREAD = 't-reload'
const KEY = 'story-assistant-server'
const ANSWER_MS = 6_000

/** What the stand-in server holds, kept in the tab so a reload finds it. */
interface ServerTurn {
  question: string
  answeredAt: number
  card: boolean
}

const stopCard: PendingProposal = {
  proposalId: 'prop-stop',
  callId: 'call-stop',
  name: 'stop_sandbox',
  args: { id: 'sbx-ci' },
  display: { title: 'Stop ci-runner', confirmLabel: 'Stop', done: 'Stopped ci-runner.' },
}

const load = (): ServerTurn | null =>
  JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null')
const save = (turn: ServerTurn) =>
  window.sessionStorage.setItem(KEY, JSON.stringify(turn))

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const outlivingClient: AssistantClient = {
  ...stubClient,
  async fetchThreadHistory() {
    const turn = load()
    if (!turn) return { status: 'gone' }
    const answering = Date.now() < turn.answeredAt
    const messages: ChatMessage[] = [{ id: 'r1:u', role: 'user', text: turn.question }]
    if (!answering) {
      messages.push({
        id: 'r1:a',
        role: 'assistant',
        text: turn.question.startsWith('Stop')
          ? 'I put this on a card, because it needs your approval.'
          : 'Yesterday cost $0.98: $0.35 for models and $0.63 for sandboxes.',
      })
    }
    return { status: 'ok', messages, proposals: turn.card ? [stopCard] : [], answering }
  },
  async streamChat({ message }, onEvent, signal) {
    const card = message.startsWith('Stop')
    const answeredAt = Date.now() + (card ? 400 : ANSWER_MS)
    save({ question: message, answeredAt, card })
    onEvent({ type: 'thread', data: { threadId: THREAD, turnId: 'r1', model: null } })
    await wait(answeredAt - Date.now())
    if (signal.aborted) return
    if (card) {
      const { proposalId, callId, name, args, display } = stopCard
      onEvent({ type: 'tool_proposal', data: { proposalId, callId, name, args, display } })
    } else {
      onEvent({
        type: 'delta',
        data: { text: 'Yesterday cost $0.98: $0.35 for models and $0.63 for sandboxes.' },
      })
    }
    onEvent({ type: 'done', data: { turnId: 'r1', status: 'completed', proposed: card } })
  },
  async cancelProposal() {
    const turn = load()
    if (turn) save({ ...turn, card: false })
    return { ok: true, cancelled: turn?.card === true }
  },
}

export const SurvivesReload: StoryObj<typeof AssistantDock> = {
  name: 'Survives Reload',
  render: () => (
    <AssistantClientProvider client={outlivingClient}>
      <AssistantLauncherProvider>
        <div className="h-screen bg-background">
          <AssistantDock userId={STORY_USER_ID} toggleLabel="Ask" />
        </div>
      </AssistantLauncherProvider>
    </AssistantClientProvider>
  ),
}
