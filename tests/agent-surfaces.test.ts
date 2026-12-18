import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type AgentSurfaceConfig,
  agentSignupScript,
  agentSurfaceFiles,
  createAgentSurfaceHandler,
  prefersMarkdown,
  renderAgentManifest,
  renderAgentSetupSkill,
  renderLlmsFullTxt,
  renderLlmsTxt,
  TANGLE_HUB_LLMS_URL,
} from '../src/agent-surfaces/index'
import { runAgentSurfacesCli } from '../src/agent-surfaces/generate'

const run = promisify(execFile)

const product: AgentSurfaceConfig = {
  id: 'widget',
  name: 'Tangle Widget',
  origin: 'https://widget.tangle.tools/',
  summary: 'Widgets for agents.',
  useWhen: ['You need a widget.'],
  signup: { kind: 'device', budgetUsd: 10 },
  apiKeyEnv: 'TANGLE_API_KEY',
  prerequisites: ['Node.js 20 or newer'],
  install: [{ title: 'Install', language: 'bash', code: 'npm install widget', expect: 'added 1 package' }],
  firstCall: [{ title: 'Call', language: 'bash', code: 'node call.mjs', expect: 'ok' }],
  verify: [{ title: 'Check', language: 'bash', code: 'node check.mjs', expect: 'verified' }],
  errors: [{ symptom: 'HTTP 402', cause: 'No credit | none', fix: 'Add credits' }],
  pricing: { summary: 'Billed per use.', quoteUrl: 'https://widget.tangle.tools/v1/pricing' },
  next: [{ label: 'Docs', url: 'https://widget.tangle.tools/docs' }],
  manifest: { safe_discovery_calls: ['GET /health'] },
}

const tempDirs: string[] = []
const servers: Server[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))))
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agent-surfaces-'))
  tempDirs.push(dir)
  return dir
}

describe('agent setup skill', () => {
  it('is a SKILL.md with name and description frontmatter that walks signup, install, call, verify', () => {
    const skill = renderAgentSetupSkill(product)
    const frontmatter = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(skill)
    expect(frontmatter?.[1]).toBe('tangle-widget-setup')
    expect(frontmatter?.[2]).toContain('Tangle Widget')
    const order = [
      '## 1. Get a scoped key (one owner approval)',
      '## 2. Install',
      '## 3. Make the first call',
      '## 4. Verify it worked',
      '## Common errors',
    ].map((heading) => skill.indexOf(heading))
    expect(order.every((index) => index > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(skill).toContain('node tangle-signup.mjs start --agent-name')
    expect(skill).toContain('key approved for Tangle Widget')
    expect(skill).toContain('--products "<required product IDs>"')
    expect(skill).toContain('node tangle-signup.mjs wait')
    expect(skill).toContain('--budget-usd 10')
    // A pipe inside a table cell is escaped so the row keeps three columns.
    expect(skill).toContain('| HTTP 402 | No credit \\| none | Add credits |')
    expect(skill).toContain('https://widget.tangle.tools/agent-setup.md')
  })

  it('does not suggest an all-products request when IDs are absent or malformed', () => {
    for (const products of [undefined, [], ['*'], ['sandbox,router'], ['']]) {
      const signup = { kind: 'device' as const, ...(products ? { products } : {}) }
      const config = { ...product, signup }
      expect(renderAgentManifest(config).signup).not.toHaveProperty('recommended_request')
      expect(renderAgentSetupSkill(config)).toContain('--products "<required product IDs>"')
    }
  })

  it('offers the same one-product CLI request in the skill, index and manifest', () => {
    const config = { ...product, signup: { kind: 'device' as const, products: ['router'], budgetUsd: 5 } }
    const signup = 'tangle signup router --budget-usd 5 --json'
    const explore = 'tangle explore router --json'
    const skill = renderAgentSetupSkill(config)
    expect(renderAgentManifest(config).signup).toMatchObject({
      cli: { install: 'npm install -g @tangle-network/sandbox-cli', signup, explore },
      recommended_request: { products: ['router'], budget_usd: 5 },
    })
    for (const page of [skill, renderLlmsTxt(config)]) {
      expect(page).toContain(explore)
      expect(page).toContain(signup)
      expect(page).toContain('key_file')
      expect(page).toContain('Keep the approved limit')
    }
    expect(skill.indexOf(signup)).toBeLessThan(skill.indexOf('node tangle-signup.mjs start'))
    expect(skill).toContain('retry_after_seconds')
  })

  it('does not widen or split a grant into separate CLI requests', () => {
    for (const products of [undefined, [], ['*'], ['router', 'sandbox'], ['--help'], ['name;echo'], ['not_supported'], ['a'.repeat(65)]]) {
      const config = { ...product, signup: { kind: 'device' as const, products } }
      expect(renderAgentManifest(config).signup).not.toHaveProperty('cli')
      expect(renderAgentSetupSkill(config)).not.toContain('tangle signup ')
      expect(renderLlmsTxt(config)).not.toContain('tangle signup ')
    }
    const manual = { ...product, signup: { kind: 'manual' as const, steps: ['Ask the owner'] } }
    expect(renderAgentManifest(manual).signup).not.toHaveProperty('cli')
    expect(renderAgentSetupSkill(manual)).not.toContain('tangle signup ')
  })

  it('pins a single downloadable helper and rejects changed bytes before signup', async () => {
    const config = { ...product, signup: { kind: 'device' as const, products: ['sandbox'], budgetUsd: 1 } }
    const script = agentSignupScript()
    const sha256 = createHash('sha256').update(script).digest('hex')
    const url = `https://id.tangle.tools/agent/tangle-signup.${sha256}.mjs`
    expect(renderAgentManifest(config).signup).toMatchObject({
      client: { url, sha256 },
      request: { products: ['sandbox'] },
      recommended_request: { products: ['sandbox'], budget_usd: 1 },
      key: { reuse: expect.stringContaining('exact products and lifetime cap') },
    })
    for (const text of [renderAgentSetupSkill(config), renderLlmsFullTxt(config)]) {
      expect(text).toContain(url)
      expect(text).toContain('--budget-usd 1 --products sandbox')
      expect(text).toContain('If the cap is spent, stop')
      expect(text).not.toContain('cross-site/device/poll')
      expect(text).not.toContain(script)
    }

    const dir = tempDir()
    const verification = renderAgentSetupSkill(config).match(/node -e '([^']+)' &&\nnode tangle-signup\.mjs start/)
    expect(verification).toBeTruthy()
    const verify = () => run(process.execPath, ['-e', verification![1]!], { cwd: dir })
    const file = join(dir, 'tangle-signup.mjs')
    writeFileSync(file, script + ' ')
    await expect(verify()).rejects.toThrow('Checksum mismatch')
    writeFileSync(file, script)
    await expect(verify()).resolves.toMatchObject({ stdout: '' })
  })

  it('numbers the sections a product has without gaps', () => {
    const skill = renderAgentSetupSkill({ ...product, install: [] })
    const headings = skill.split('\n').filter((line) => /^## \d+\. /.test(line))
    expect(headings).toEqual([
      '## 1. Get a scoped key (one owner approval)',
      '## 2. Make the first call',
      '## 3. Verify it worked',
    ])
    expect(skill).not.toContain('install the client')
    expect(renderAgentSetupSkill(product)).toContain('install the client')
  })

  it('lists the owner steps when a product has no agent signup', () => {
    const skill = renderAgentSetupSkill({
      ...product,
      signup: { kind: 'manual', steps: ['Open Settings and create a key.'] },
    })
    expect(skill).toContain('## 1. Get a key')
    expect(skill).toContain('1. Open Settings and create a key.')
    expect(skill).not.toContain('tangle-signup.mjs')
    expect(skill).toContain('use an owner-provided API key')
    const full = renderLlmsFullTxt({ ...product, signup: { kind: 'manual', steps: ['Open Settings.'] } })
    expect(full).not.toContain('one owner approval')
    expect(full).not.toContain('tangle-signup.mjs')
    expect(renderAgentManifest({ ...product, signup: { kind: 'manual', steps: ['x'] } }).signup).toEqual({
      kind: 'manual',
      steps: ['x'],
    })
  })
})

describe('agent signup script', () => {
  it('starts at once, waits in short re-runnable steps, stores the key with mode 0600, and never prints it', async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = []
    let approved = false
    const server = createServer((request, response) => {
      let raw = ''
      request.on('data', (chunk) => {
        raw += chunk
      })
      request.on('end', () => {
        const body = JSON.parse(raw) as Record<string, unknown>
        calls.push({ path: request.url ?? '', body })
        response.setHeader('content-type', 'application/json')
        if (request.url === '/cross-site/device/start') {
          response.end(
            JSON.stringify({
              success: true,
              data: {
                device_code: 'dvc_test',
                user_code: 'ABCD-EFGH',
                verification_uri_complete: 'https://id.example/cross-site/device?app=sandbox&user_code=ABCD-EFGH',
                expires_in: 600,
                interval: 0.05,
                agent: { owner_notified: true },
              },
            }),
          )
          return
        }
        if (!approved) {
          response.statusCode = 428
          response.end(JSON.stringify({ success: false, error: { code: 'AUTHORIZATION_PENDING' } }))
          return
        }
        response.end(
          JSON.stringify({
            success: true,
            data: {
              api_key: 'sk-tan-secretvalue',
              key: { name: 'Agent: bot (sandbox, ABCD-EFGH)', budget_usd: 10 },
              account: { funded: false, add_credits_url: 'https://id.example/app/billing' },
            },
          }),
        )
      })
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const dir = tempDir()
    writeFileSync(join(dir, 'tangle-signup.mjs'), agentSignupScript(origin))
    const node = (args: string[]) =>
      run(process.execPath, ['tangle-signup.mjs', ...args], { cwd: dir }).then(
        (result) => ({ code: 0, ...result }),
        (error: { code: number; stdout: string; stderr: string }) => error,
      )

    const started = await node(['start', '--agent-name', 'bot', '--owner-email', 'owner@example.com', '--budget-usd', '10', '--products', 'sandbox, router'])
    expect(started.code).toBe(0)
    expect(calls[0]).toEqual({
      path: '/cross-site/device/start',
      body: { agent_name: 'bot', owner_email: 'owner@example.com', budget_usd: 10, products: ['sandbox', 'router'] },
    })
    expect(started.stdout).toContain('Approval email sent to owner@example.com.')
    expect(started.stdout).toContain('Confirmation code: ABCD-EFGH')

    const pending = await node(['wait', '--seconds', '0.2'])
    expect(pending.code).toBe(3)
    expect(pending.stdout).toContain('Still waiting')

    approved = true
    const done = await node(['wait'])
    expect(done.code).toBe(0)
    expect(calls.slice(1).every((call) => call.path === '/cross-site/device/poll' && call.body.device_code === 'dvc_test')).toBe(true)
    expect(done.stdout).toContain('Ask the owner to add credits: https://id.example/app/billing')
    for (const output of [started.stdout, pending.stdout, done.stdout]) {
      expect(output).not.toContain('sk-tan-secretvalue')
    }
    const keyPath = join(dir, '.tangle', 'api-key')
    expect(readFileSync(keyPath, 'utf8')).toBe('sk-tan-secretvalue\n')
    expect(statSync(keyPath).mode & 0o777).toBe(0o600)
  })

  it('hands the owner the link itself when the approval-email cap is reached', async () => {
    const starts: Array<Record<string, unknown>> = []
    const server = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => { body += chunk })
      request.on('end', () => {
        const parsed = JSON.parse(body) as Record<string, unknown>
        starts.push(parsed)
        response.setHeader('content-type', 'application/json')
        if (parsed.owner_email) {
          response.statusCode = 429
          response.end(JSON.stringify({ error: 'owner_notification_throttled', retry_after: 2400 }))
          return
        }
        response.end(JSON.stringify({ data: {
          device_code: 'dvc_capped', user_code: 'CAPP-0001', interval: 1, expires_in: 900,
          verification_uri_complete: 'https://id.example/cross-site/device?app=agent&user_code=CAPP-0001',
          agent: { owner_notified: false },
        } }))
      })
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const dir = tempDir()
    writeFileSync(
      join(dir, 'tangle-signup.mjs'),
      agentSignupScript(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    )
    const started = await run(process.execPath, ['tangle-signup.mjs', 'start', '--agent-name', 'bot', '--owner-email', 'owner@example.com'], { cwd: dir })
    expect(starts).toEqual([
      { agent_name: 'bot', owner_email: 'owner@example.com' },
      { agent_name: 'bot' },
    ])
    expect(started.stdout).toContain('most approval emails it allows')
    expect(started.stdout).toContain('Send your owner this approval link.')
    expect(started.stdout).toContain('Approval link: https://id.example/cross-site/device?app=agent&user_code=CAPP-0001')
    expect(started.stdout).toContain('Confirmation code: CAPP-0001')
  })

  it('exits non-zero with the server reason when signup is refused', async () => {
    const server = createServer((_request, response) => {
      response.statusCode = 429
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ error: 'owner_notification_throttled' }))
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const dir = tempDir()
    writeFileSync(
      join(dir, 'tangle-signup.mjs'),
      agentSignupScript(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    )
    const failure = await run(process.execPath, ['tangle-signup.mjs', 'start'], { cwd: dir }).catch(
      (error: { code: number; stderr: string }) => error,
    )
    expect(failure).toMatchObject({ code: 1 })
    expect((failure as { stderr: string }).stderr).toContain('owner_notification_throttled')
  })
})

describe('llms.txt', () => {
  const withEndpoints: AgentSurfaceConfig = {
    ...product,
    status: 'https://widget.tangle.tools/status',
    openapi: 'https://widget.tangle.tools/openapi.json',
    endpoints: [
      { method: 'POST', path: '/v1/widgets', summary: 'Create a widget.', auth: 'key' },
      { method: 'GET', path: '/health', summary: 'Read health.', auth: 'none' },
    ],
  }

  it('offers one working public read before signup on every discovery surface', async () => {
    const endpoint = {
      method: 'GET',
      path: '/widgets?q={terms}',
      summary: 'Search public widgets.',
      auth: 'none',
      publicExample: { params: { terms: "Stella's A&B" }, expect: 'Open the matching widget.' },
    } as const
    const handler = createAgentSurfaceHandler({ ...product, endpoints: [endpoint] })
    const url = 'https://widget.tangle.tools/widgets?q=Stella%27s%20A%26B'
    const command = "curl -fsS '" + url + "'"
    for (const path of ['llms.txt', 'llms-full.txt', 'agent-setup.md', '']) {
      const response = handler.handle(new Request(product.origin + path, { headers: { Accept: 'text/markdown' } }))
      const body = await response!.text()
      expect(body.split('```')[1]?.trim(), path).toBe('bash\n' + command)
      expect(body.split(command), path).toHaveLength(2)
      expect(body, path).toContain(endpoint.publicExample.expect)
      if (path) expect(body.split('node call.mjs'), path).toHaveLength(2)
    }
    const manifest = await handler.handle(new Request(product.origin + '.well-known/tangle-agent.json'))!.json()
    expect(manifest).toMatchObject({
      public_read: { method: 'GET', url, auth: 'none', expect: endpoint.publicExample.expect },
      signup: { kind: 'device_authorization' },
    })
  })

  it('rejects public examples for writes, private calls, missing arguments and external URLs', () => {
    const sample = { expect: 'A public widget.' }
    for (const endpoint of [
      { method: 'POST', path: '/widgets', auth: 'none' },
      { method: 'GET', path: '/private', auth: 'key' },
      { method: 'GET', path: '/widgets/{id}', auth: 'none' },
      { method: 'GET', path: '//elsewhere.example/widgets', auth: 'none' },
    ] as const) {
      const config = { ...product, endpoints: [{ ...endpoint, summary: 'Show widgets.', publicExample: sample }] }
      expect(() => agentSurfaceFiles(config)).toThrow(/public example/i)
    }
  })

  it('follows llmstxt.org: H1, summary blockquote, link sections, Optional last', () => {
    const llms = renderLlmsTxt(withEndpoints)
    const lines = llms.split('\n')
    expect(lines[0]).toBe('# Tangle Widget')
    expect(lines[2]).toBe('> Widgets for agents.')
    const headings = lines.filter((line) => line.startsWith('## '))
    expect(headings).toEqual(['## Start here', '## Pricing', '## Other Tangle products', '## Optional'])
    expect(headings.at(-1)).toBe('## Optional')
    // Every link is absolute so an agent can fetch it without a base URL.
    for (const [, url] of llms.matchAll(/\]\(([^)]+)\)/g)) expect(url).toMatch(/^https:\/\//)
  })

  it('carries a minimal working call: key source, env var, install, first call and its expected output', () => {
    const llms = renderLlmsTxt(withEndpoints)
    expect(llms).toContain('The key comes from one owner approval (step 1 of the setup skill); export it as `TANGLE_API_KEY`.')
    expect(llms).toContain('```bash\nnpm install widget\n```')
    expect(llms).toContain('```bash\nnode call.mjs\n```\n\nExpected: ok')
    // The worked example sits before the first link section.
    expect(llms.indexOf('node call.mjs')).toBeLessThan(llms.indexOf('## Start here'))
  })

  it('lists the endpoints with their auth, and links status, full text and the Tangle hub', () => {
    const llms = renderLlmsTxt(withEndpoints)
    expect(llms).toContain('Endpoints on https://widget.tangle.tools (full schema: https://widget.tangle.tools/openapi.json)')
    expect(llms).toContain('- `POST /v1/widgets` (key): Create a widget.')
    expect(llms).toContain('- `GET /health` (no key): Read health.')
    expect(llms).toContain('- [Status](https://widget.tangle.tools/status)')
    expect(llms).toContain('- [Full text](https://widget.tangle.tools/llms-full.txt)')
    expect(llms).toContain(`- [Tangle product index](${TANGLE_HUB_LLMS_URL})`)
    expect(renderLlmsTxt(product)).not.toContain('Endpoints on')
  })

  it('prints the first call once in the full guide and keeps later steps', () => {
    const config = {
      ...product,
      signup: { kind: 'device' as const, products: ['sandbox'], budgetUsd: 1 },
      firstCall: [
        { title: 'Run once', language: 'bash' as const, code: 'run-paid-once', expect: 'a receipt' },
        { title: 'Check', language: 'bash' as const, code: 'check-receipt', expect: 'confirmed' },
      ],
    }
    const full = renderLlmsFullTxt(config)
    for (const text of ['run-paid-once', 'check-receipt', 'tangle signup sandbox', 'npm install widget']) {
      expect(full.split(text)).toHaveLength(2)
    }
    expect(renderAgentSetupSkill(config)).toContain('run-paid-once')
    expect(renderLlmsFullTxt({ ...config, firstCall: [] })).toContain('npm install widget')
  })

  it('llms-full.txt is the index followed by the whole setup skill, without frontmatter', () => {
    const full = renderLlmsFullTxt(withEndpoints)
    expect(full.startsWith(renderLlmsTxt(withEndpoints).trimEnd())).toBe(true)
    expect(full).toContain('# Set up Tangle Widget')
    expect(full).toContain('## Common errors')
    expect(full).not.toContain('name: tangle-widget-setup')
  })
})

describe('agent surface handler', () => {
  const handler = createAgentSurfaceHandler(product, { markdownPages: { '/docs': '# Docs' } })

  it('serves the setup skill, llms.txt and manifest from one config', async () => {
    const skill = handler.handle(new Request('https://widget.tangle.tools/agent-setup.md'))
    expect(skill?.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    expect(await skill?.text()).toBe(renderAgentSetupSkill(product))

    const llms = await handler.handle(new Request('https://widget.tangle.tools/llms.txt'))?.text()
    expect(llms?.split('\n')[0]).toBe('# Tangle Widget')
    expect(llms).toContain('[Agent setup skill](https://widget.tangle.tools/agent-setup.md)')

    const full = handler.handle(new Request('https://widget.tangle.tools/llms-full.txt'))
    expect(full?.status).toBe(200)
    expect(full?.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(await full?.text()).toBe(renderLlmsFullTxt(product))

    const manifest = (await handler
      .handle(new Request('https://widget.tangle.tools/.well-known/tangle-agent.json'))
      ?.json()) as Record<string, unknown>
    expect(manifest).toMatchObject({
      agent_setup: 'https://widget.tangle.tools/agent-setup.md',
      llms_full: 'https://widget.tangle.tools/llms-full.txt',
      safe_discovery_calls: ['GET /health'],
      signup: { kind: 'device_authorization', contract: 'https://id.tangle.tools/.well-known/tangle-agent.json' },
      pricing: { quote: 'https://widget.tangle.tools/v1/pricing' },
    })
  })

  it('negotiates markdown only when the caller ranks it above HTML, and varies on Accept', async () => {
    const markdown = handler.handle(
      new Request('https://widget.tangle.tools/', { headers: { accept: 'text/markdown, text/html;q=0.5' } }),
    )
    expect(markdown?.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    expect(markdown?.headers.get('vary')).toBe('Accept')
    expect(await markdown?.text()).toContain('## Hand this to your agent')
    expect(await handler.handle(new Request('https://widget.tangle.tools/docs', { headers: { accept: 'text/markdown' } }))?.text()).toBe('# Docs')

    const browser = new Request('https://widget.tangle.tools/', {
      headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
    })
    expect(handler.handle(browser)).toBeNull()
    const html = handler.finalize(browser, new Response('<html>', { headers: { vary: 'Accept-Encoding' } }))
    expect(html.headers.get('vary')).toBe('Accept-Encoding, Accept')
    const unrelated = new Request('https://widget.tangle.tools/app')
    expect(handler.finalize(unrelated, new Response('x')).headers.get('vary')).toBeNull()
    expect(handler.handle(new Request('https://widget.tangle.tools/agent-setup.md', { method: 'POST' }))).toBeNull()
  })

  it('reads Accept weights rather than substring matches', () => {
    expect(prefersMarkdown('text/markdown')).toBe(true)
    expect(prefersMarkdown('text/html, text/markdown')).toBe(false)
    expect(prefersMarkdown('text/markdown;q=0')).toBe(false)
    expect(prefersMarkdown('text/html;q=0.4, text/markdown;q=0.9')).toBe(true)
    expect(prefersMarkdown('*/*')).toBe(false)
    expect(prefersMarkdown(null)).toBe(false)
  })
})

describe('static generation', () => {
  it('writes every surface and its check fails once a committed file drifts', () => {
    const dir = tempDir()
    const configPath = join(dir, 'agent-surfaces.json')
    writeFileSync(configPath, JSON.stringify(product))
    const out = join(dir, 'public')

    expect(runAgentSurfacesCli([configPath, '--out', out, '--check'])).toBe(1)
    expect(runAgentSurfacesCli([configPath, '--out', out])).toBe(0)
    for (const file of agentSurfaceFiles(product)) {
      expect(readFileSync(join(out, file.path), 'utf8')).toBe(file.body)
    }
    expect(runAgentSurfacesCli([configPath, '--out', out, '--check'])).toBe(0)

    writeFileSync(join(out, 'agent-setup.md'), 'edited by hand')
    expect(runAgentSurfacesCli([configPath, '--out', out, '--check'])).toBe(1)
    expect(runAgentSurfacesCli([configPath])).toBe(2)
  })
})
