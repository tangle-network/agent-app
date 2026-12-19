import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { agentConnectScript, renderAgentManifest, renderAgentSetupSkill, type AgentSurfaceConfig, type PairSignup } from '../src/agent-surfaces/index'

const signup: PairSignup = {
  kind: 'pair', stateDir: '.disco',
  roles: [
    { id: 'reader', label: 'Can read', does: 'reads your owner\'s chats.', scopes: ['operator:read'] },
    { id: 'operator', label: 'Can chat with Disco', does: 'also messages Disco.', scopes: ['operator:read', 'operator:run'] },
  ],
}
const product = (origin: string): AgentSurfaceConfig => ({
  id: 'disco', name: 'Disco', origin, summary: 'Research.', useWhen: ['research'], signup, apiKeyEnv: 'DISCO_API_KEY',
  prerequisites: ['Node.js 18 or newer'], install: [], firstCall: [], verify: [], errors: [],
  pricing: { summary: 'Free.' }, next: [],
})

let server: Server | undefined
let dir: string | undefined
afterEach(() => { server?.close(); if (dir) rmSync(dir, { recursive: true, force: true }) })

function run(script: string, args: string[]) {
  return new Promise<{ code: number; out: string }>(resolve => {
    execFile(process.execPath, [script, ...args], { cwd: dir }, (error, stdout, stderr) =>
      resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }))
  })
}

it('renders step 1 and a pair manifest with no link that carries a code', () => {
  const skill = renderAgentSetupSkill(product('https://disco.example'))
  expect(skill).toContain('## 1. Connect to your owner\'s Disco (one code)')
  expect(skill).toContain('curl -fsSO https://disco.example/agent-connect.mjs')
  expect(skill).toContain('export DISCO_API_KEY="$(cat .disco/api-key)"')
  const manifest = renderAgentManifest(product('https://disco.example')) as { signup: Record<string, unknown> }
  expect(manifest.signup).toMatchObject({ kind: 'pair', verification_uri: 'https://disco.example/connect', start: 'POST https://disco.example/api/connect/start' })
  expect(JSON.stringify(manifest)).not.toMatch(/[?&]code=/)
})

it('connects through start and wait, keeps the key at 0600 and never prints it', async () => {
  const key = 'ak_' + '1'.repeat(32)
  let polls = 0
  server = createServer((request, response) => {
    let body = ''
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      response.setHeader('content-type', 'application/json')
      if (request.url === '/api/connect/start') {
        expect(JSON.parse(body)).toEqual({ name: 'Claude Code', role: 'reader' })
        response.end(JSON.stringify({ api_key: key, user_code: 'WDJB-MJHT', verification_uri: `http://127.0.0.1:${(server!.address() as AddressInfo).port}/connect`, expires_in: 900, interval: 1 }))
        return
      }
      expect(request.headers.authorization).toBe(`Bearer ${key}`)
      polls += 1
      if (polls < 3) { response.statusCode = 400; response.end(JSON.stringify({ error: 'authorization_pending', interval: 1 })); return }
      response.end(JSON.stringify({ status: 'connected', role: 'reader', account: { handle: '@owner' } }))
    })
  })
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  dir = mkdtempSync(join(tmpdir(), 'pair-'))
  const script = join(dir, 'agent-connect.mjs')
  writeFileSync(script, agentConnectScript(product(origin), signup))
  const started = await run(script, ['start', '--name', 'Claude Code', '--role', 'reader'])
  expect(started.code).toBe(0)
  expect(started.out).toContain('enter WDJB-MJHT')
  expect(started.out).not.toContain(key)
  expect(readFileSync(join(dir, '.disco/api-key'), 'utf8')).toBe(key)
  expect(statSync(join(dir, '.disco/api-key')).mode & 0o777).toBe(0o600)
  const waited = await run(script, ['wait'])
  expect(waited.out).not.toContain(key)
  expect(waited.code).toBe(0)
  expect(waited.out).toContain('Connected to @owner on Disco as Can read.')
  expect(existsSync(join(dir, '.disco/api-key'))).toBe(true)
})
