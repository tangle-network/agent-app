/**
 * What the chat routes cost a Worker when it starts. Cloudflare refuses a Worker whose startup takes over a second, and
 * everything the bundle keeps runs then. Wrangler bundles a Worker that builds the routes; agent-eval and the
 * Runtime's supervision entry must not be in it.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'

const require = createRequire(import.meta.url)
const chatRoutes = fileURLToPath(new URL('../../src/chat-routes/index.ts', import.meta.url))

it('bundles the chat routes without agent-eval or the durable supervision entry', () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'agent-app-chat-bundle-')))
  onTestFinished(() => rmSync(scratch, { recursive: true, force: true }))
  const config = join(scratch, 'wrangler.json')
  const metafile = join(scratch, 'meta.json')
  writeFileSync(join(scratch, 'worker.js'), [
    `import { createChatTurnRoutes } from ${JSON.stringify(chatRoutes)}`,
    'export default { fetch: (request, env) => createChatTurnRoutes(env.options).turn(request) }',
  ].join('\n'))
  writeFileSync(config, JSON.stringify({
    name: 'chat-bundle-fixture', main: 'worker.js', compatibility_date: '2026-09-01', compatibility_flags: ['nodejs_compat'],
  }))
  execFileSync(process.execPath, [require.resolve('wrangler'), 'deploy', '--dry-run', '--config', config,
    '--outdir', join(scratch, 'out'), '--metafile', metafile],
    { cwd: scratch, stdio: 'pipe', timeout: 100_000, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } })

  const { outputs } = JSON.parse(readFileSync(metafile, 'utf8')) as {
    outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }>
  }
  const kept = Object.values(outputs).flatMap(({ inputs }) => Object.entries(inputs))
    .filter(([, { bytesInOutput }]) => bytesInOutput > 0).map(([file]) => file)
  // The turn engine is in the bundle, so an empty list below means the rest was left out.
  expect(kept.some((file) => file.includes('/@tangle-network/agent-runtime/dist/'))).toBe(true)
  expect(kept.filter((file) => /\/@tangle-network\/(?:agent-eval\/|agent-runtime\/dist\/durable\.js$)/.test(file))).toEqual([])
}, 120_000)
