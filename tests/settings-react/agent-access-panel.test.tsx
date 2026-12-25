// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AgentAccessPanel, type AgentAccessConnection } from '../../src/settings-react/agent-access-panel'

const roles = [
  { id: 'reader', label: 'Can read', line: 'Reads your chats', card: 'It will read your chats.', scopes: ['operator:read'] },
  { id: 'contributor', label: 'Can send drafts', line: 'Also sends posts', card: 'It will also send posts.', scopes: ['operator:read', 'research:submit'] },
  { id: 'operator', label: 'Can chat with Disco', line: 'Also messages Disco', card: 'It will message Disco.', scopes: ['operator:read', 'research:submit', 'operator:run'] },
]

let calls: Array<{ url: string; body: unknown }>
let lookup: { status: number; body: unknown }
let connections: AgentAccessConnection[]

beforeEach(() => {
  calls = []
  connections = []
  lookup = { status: 404, body: { error: 'no_match' } }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, body })
    if (url === '/api/agent-access') return new Response(JSON.stringify({ connections }), { status: 200 })
    if (url === '/api/connect/lookup') return new Response(JSON.stringify(lookup.body), { status: lookup.status })
    if (url === '/api/connect/approve') return new Response(JSON.stringify({ connection: {} }), { status: 201 })
    return new Response(null, { status: 404 })
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function panel() {
  return render(<AgentAccessPanel roles={roles} productName="Disco" setupUrl="https://disco.example/agent-setup.md" />)
}

it('is one sentence and one code field at rest, with no list when nothing is connected', async () => {
  panel()
  expect(screen.getByText('Let an agent you run, like Claude Code, use Disco for you.')).toBeTruthy()
  expect(screen.getByLabelText('Code from your agent').getAttribute('autocomplete')).toBe('one-time-code')
  await waitFor(() => expect(calls.some(call => call.url === '/api/agent-access')).toBe(true))
  expect(screen.queryByText('Connected')).toBeNull()
})

it('looks up a pasted code, then never preselects the most powerful role', async () => {
  lookup = { status: 200, body: { id: 'a'.repeat(32), name: 'Claude Code', role: 'operator', askedAt: new Date().toISOString(), place: 'San Francisco, US', sameNetwork: true } }
  panel()
  fireEvent.change(screen.getByLabelText('Code from your agent'), { target: { value: 'wdjb mjht' } })
  await screen.findByText('Connect Claude Code?')
  expect(calls.find(call => call.url === '/api/connect/lookup')?.body).toEqual({ code: 'WDJBMJHT' })
  expect(screen.getByText('Asked for Can chat with Disco.')).toBeTruthy()
  expect(screen.getByText('It will also send posts.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await waitFor(() => expect(calls.find(call => call.url === '/api/connect/approve')?.body).toEqual({ id: 'a'.repeat(32), role: 'contributor' }))
})

it('starts a request from another network at the least access', async () => {
  lookup = { status: 200, body: { id: 'b'.repeat(32), name: 'Codex', role: 'contributor', askedAt: new Date().toISOString(), place: 'Frankfurt, DE', sameNetwork: false } }
  panel()
  fireEvent.change(screen.getByLabelText('Code from your agent'), { target: { value: 'WDJB-MJHT' } })
  await screen.findByText(/from Frankfurt, DE, on another network/)
  expect(screen.getByText('It will read your chats.')).toBeTruthy()
})

it('starts at the access asked for when no smaller role fits inside it', async () => {
  lookup = { status: 200, body: { id: 'd'.repeat(32), name: 'Codex', role: 'author', askedAt: new Date().toISOString(), place: null, sameNetwork: false } }
  render(<AgentAccessPanel productName="Disco" setupUrl="https://disco.example/agent-setup.md" roles={[
    ...roles, { id: 'author', label: 'Can post', line: 'Posts, reads nothing', card: 'It will post.', scopes: ['posts:write'] },
    { id: 'all', label: 'Can do it all', line: 'Everything', card: 'It will do it all.', scopes: ['operator:read', 'operator:run', 'posts:write'] },
  ]} />)
  fireEvent.change(screen.getByLabelText('Code from your agent'), { target: { value: 'WDJB-MJHT' } })
  await screen.findByText('Connect Codex?')
  // Can read is first in the list, but this agent never asked to read.
  expect(screen.getByText('It will post.')).toBeTruthy()
})

it('opens the review from a link once, and approves nothing', async () => {
  lookup = { status: 200, body: { id: 'e'.repeat(32), name: 'Codex', role: 'reader', askedAt: new Date().toISOString(), place: null, sameNetwork: true } }
  render(<StrictMode><AgentAccessPanel roles={roles} productName="Disco" setupUrl="https://disco.example/agent-setup.md" initialCode="WDJB-MJHT" /></StrictMode>)
  await screen.findByText('Connect Codex?')
  expect(calls.filter(call => call.url.startsWith('/api/connect/'))).toEqual([{ url: '/api/connect/lookup', body: { code: 'WDJBMJHT' } }])
})

it('says why a code did not match and keeps it', async () => {
  panel()
  fireEvent.change(screen.getByLabelText('Code from your agent'), { target: { value: 'WDJBMJHT' } })
  expect((await screen.findByRole('alert')).textContent).toContain('wrong or has expired')
  expect((screen.getByLabelText('Code from your agent') as HTMLInputElement).value).toBe('WDJBMJHT')
})

it('lists a connected agent with its role and waiting state', async () => {
  connections = [{ id: 'c'.repeat(32), name: 'Claude Code', role: 'contributor', scopes: [], source: 'code', place: null,
    createdAt: new Date().toISOString(), lastUsedAt: null, expiresAt: null, pendingDrafts: 2 }]
  panel()
  await screen.findByText('Connected')
  expect(screen.getByText(/Can send drafts · Waiting for the agent/)).toBeTruthy()
  expect(screen.getByText('2 drafts')).toBeTruthy()
})
