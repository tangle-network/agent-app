import type { Meta, StoryObj } from '@storybook/react'
import type { AgentAccessConnection, AgentAccessRequest } from '../../settings-react'
import { AgentAccessDemo, demoRoles } from './agent-access-demo'

/** The routes `createAgentAccess` serves, answered in the page. Any code finds the same waiting agent. */
function answerInPage() {
  const connections: AgentAccessConnection[] = []
  const waiting = { id: 'a'.repeat(32), name: 'Claude Code', askedAt: new Date().toISOString(), place: 'Lisbon, PT', sameNetwork: true }
  const connect = (input: { name?: string; role: string }, source: 'code' | 'key') => {
    const connection: AgentAccessConnection = {
      id: crypto.randomUUID().replaceAll('-', ''), name: input.name ?? waiting.name, role: input.role, source,
      scopes: [...demoRoles.find(role => role.id === input.role)?.scopes ?? []], place: source === 'code' ? waiting.place : null,
      createdAt: new Date().toISOString(), lastUsedAt: null, expiresAt: null, pendingDrafts: 0,
    }
    connections.unshift(connection)
    return connection
  }
  const answers: Record<string, (input: { name?: string; role: string }) => [unknown, number?]> = {
    '/api/agent-access': () => [{ connections }],
    '/api/connect/lookup': () => [{ ...waiting, role: 'publisher' } satisfies AgentAccessRequest],
    '/api/connect/approve': input => [{ connection: connect({ role: input.role }, 'code') }, 201],
    '/api/connect/deny': () => [null],
    '/api/agent-access/keys': input => [{ connection: connect(input, 'key'), key: `ak_${'0'.repeat(32)}` }, 201],
  }
  const real = window.fetch
  window.fetch = async (input, init) => {
    const answer = answers[String(input)]
    if (!answer) return real(input, init)
    const [body, status] = answer(init?.body ? JSON.parse(String(init.body)) : {})
    return Response.json(body, { status })
  }
  return () => { window.fetch = real }
}

/** Connect an agent with the code it shows. Type any eight letters, such as WDJB MJHT. */
const meta = {
  title: 'Settings/Agent access',
  component: AgentAccessDemo,
  parameters: { layout: 'fullscreen' },
  beforeEach: answerInPage,
} satisfies Meta<typeof AgentAccessDemo>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

/** An approval link opens the sheet for its code. Nothing is approved until Connect. */
export const FromALink: Story = { args: { initialCode: 'WDJB-MJHT' } }

/** The product's own guide and account line, a question before publishing, and no built-in list. */
export const WithTheProductsOwnParts: Story = { args: { custom: true, initialCode: 'WDJB-MJHT' } }
