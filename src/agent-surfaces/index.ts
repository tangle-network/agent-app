/**
 * Machine-readable surfaces for a Tangle product, generated from one config.
 *
 * Every product publishes the same four things an AI agent needs to become a
 * customer without a human doing the setup:
 *
 * - `/agent-setup.md`: a SKILL.md (Claude Code and Codex skill format) that
 *   doubles as a copy-paste prompt. It takes a fresh agent from nothing to a
 *   verified first call: one owner approval, a scoped key, install, call.
 * - `/llms.txt`: the llms.txt index: the setup skill first, then a minimal
 *   working call, the product's endpoints and the Tangle hub index.
 * - `/llms-full.txt`: the index followed by the whole setup skill, in one
 *   plain-text file for models that read everything at once.
 * - `/.well-known/tangle-agent.json`: the Tangle agent manifest.
 * - Markdown for `Accept: text/markdown` on the product's pages, with
 *   `Vary: Accept` on both representations so caches keep them apart.
 *
 * The signup section is rendered here, not in product config, so every
 * product describes Platform's agent signup identically and cannot drift.
 *
 * Web-standard `Request`/`Response` only: safe in Workers, Node and browsers.
 */

/** Manifest schema this module emits. Additive over the 2026-06-16 shape. */
export const AGENT_MANIFEST_SCHEMA_VERSION = '2026-10-09'

export const TANGLE_PLATFORM_ORIGIN = 'https://id.tangle.tools'

// Platform serves this exact release of agentSignupScript(). Old guides keep their pin.
const signupDigest = 'f6a75e3cf4ab2fd7ecec6fd2d5d57ed29cef75582370b1cff2990677631a705a'
const signupClient = {
  url: `${TANGLE_PLATFORM_ORIGIN}/agent/tangle-signup.${signupDigest}.mjs`,
  sha256: signupDigest,
}

export interface AgentSurfaceStep {
  title: string
  /** Fence language for the code block. */
  language: 'bash' | 'js' | 'ts' | 'python' | 'json'
  code: string
  /** What a successful run prints or returns. */
  expect: string
}

export interface AgentSurfaceError {
  symptom: string
  cause: string
  fix: string
}

export interface AgentSurfaceLink {
  label: string
  url: string
}

/** One HTTP operation an agent can call, relative to the product origin. */
export interface AgentSurfaceEndpoint {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** Path on the product origin, e.g. `/v1/chat/completions`. */
  path: string
  /** What the call does, in one plain sentence. */
  summary: string
  /** `key` when the call needs the API key; `none` when it is public. */
  auth: 'key' | 'none'
  /** Optional first request for a product with public data. Use on one public GET. */
  publicExample?: {
    /** Unencoded values for placeholders in the endpoint path and query. */
    params?: Record<string, string>
    /** How the reader can verify and use the response. */
    expect: string
  }
}

/** Index of every Tangle product's llms.txt; each product links to it. */
export const TANGLE_HUB_LLMS_URL = 'https://tangle.tools/llms.txt'

/**
 * How an agent obtains a key. `device` uses Platform's agent signup: the owner
 * approves once and the agent receives its own capped, revocable key.
 */
export type AgentSignup =
  | {
      kind: 'device'
      /**
       * Platform product IDs required for the first call. If omitted, the
       * guide asks the agent to choose IDs before requesting approval.
       */
      products?: string[]
      /** Default lifetime spend cap the skill asks for, in USD. */
      budgetUsd?: number
    }
  | {
      kind: 'manual'
      /** Numbered steps the owner performs; each one is a human input. */
      steps: string[]
    }

export interface AgentSurfaceConfig {
  /** Short id used in the skill name: `tangle-<id>-setup`. */
  id: string
  name: string
  /** Public HTTPS origin, no trailing slash. */
  origin: string
  /** What the product is for, in one to three plain sentences. */
  summary: string
  useWhen: string[]
  signup: AgentSignup
  /** Environment variable the key is exported as. */
  apiKeyEnv: string
  /** Runtime prerequisites a fresh machine needs, e.g. `Node.js 20 or newer`. */
  prerequisites: string[]
  install: AgentSurfaceStep[]
  firstCall: AgentSurfaceStep[]
  verify: AgentSurfaceStep[]
  errors: AgentSurfaceError[]
  pricing: {
    /** Plain statement of how usage is charged. */
    summary: string
    /** Public, credential-free price data an agent can quote from. */
    quoteUrl?: string
    url?: string
  }
  next: AgentSurfaceLink[]
  docs?: string
  openapi?: string
  /** Public status page or endpoint. */
  status?: string
  /**
   * The operations an agent needs most, listed in llms.txt and llms-full.txt.
   * Keep it to the calls a first integration uses; OpenAPI holds the rest.
   */
  endpoints?: AgentSurfaceEndpoint[]
  mcp?: { url: string; auth: string }
  related?: Array<{ name: string; manifest?: string; url?: string }>
  /** Extra manifest fields a product already publishes (kept verbatim). */
  manifest?: Record<string, unknown>
}

export interface AgentSurfaceFile {
  path: string
  contentType: string
  body: string
}

const MARKDOWN = 'text/markdown; charset=utf-8'

function trimOrigin(origin: string): string {
  return origin.replace(/\/+$/, '')
}

function fence(step: Pick<AgentSurfaceStep, 'language' | 'code'>): string {
  return ['```' + step.language, step.code.trimEnd(), '```'].join('\n')
}

/**
 * The signup script the skill tells an agent to save and run. Node 18+ only,
 * no dependencies, in two short commands so a tool that kills long-running
 * commands cannot cut the wait: `start` returns at once with the link and the
 * confirmation code; `wait` polls for a few seconds and exits 0 once approved
 * or 3 while the owner has not approved yet. It never prints the key; it
 * writes `.tangle/api-key` with mode 0600.
 */
export function agentSignupScript(platformOrigin = TANGLE_PLATFORM_ORIGIN): string {
  // The specifier is interpolated so this module's own import scan (the
  // browser-safe subpath gate) does not read script text as an import.
  return `// Requests a scoped Tangle key for this agent. The owner approves once.
//   node tangle-signup.mjs start --agent-name <name> [--owner-email <email>] [--budget-usd <n>] [--products a,b]
//   node tangle-signup.mjs wait    (run again while it exits 3; exits 0 once approved)
import { mkdirSync, readFileSync, writeFileSync } from ${JSON.stringify('node:fs')}

const command = process.argv[2]
const flag = (name) => {
  const index = process.argv.indexOf(\`--\${name}\`)
  return index > 0 ? process.argv[index + 1] : undefined
}
const platform = '${trimOrigin(platformOrigin)}'
const statePath = '.tangle/signup.json'
mkdirSync('.tangle', { recursive: true, mode: 0o700 })

async function post(path, body) {
  const response = await fetch(platform + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json().catch(() => ({})) }
}

if (command === 'start') {
  const request = { agent_name: flag('agent-name') ?? 'coding-agent' }
  if (flag('products')) request.products = flag('products').split(',').map((id) => id.trim()).filter(Boolean)
  if (flag('owner-email')) request.owner_email = flag('owner-email')
  if (flag('budget-usd')) request.budget_usd = Number(flag('budget-usd'))
  let started = await post('/cross-site/device/start', request)
  // Tangle caps the approval emails one owner receives. Past the cap the
  // owner approves from the link the agent hands them instead.
  let emailCapped = false
  if (started.status === 429 && started.body.error === 'owner_notification_throttled' && request.owner_email) {
    emailCapped = true
    delete request.owner_email
    started = await post('/cross-site/device/start', request)
  }
  if (started.status !== 200) {
    console.error(\`Signup refused (HTTP \${started.status}): \${JSON.stringify(started.body)}\`)
    process.exit(1)
  }
  const grant = started.body.data
  const saved = {
    device_code: grant.device_code,
    interval: grant.interval,
    expires_at: Date.now() + grant.expires_in * 1000,
  }
  writeFileSync(statePath, JSON.stringify(saved), { mode: 0o600 })
  if (emailCapped) {
    console.log('Tangle has already sent this owner the most approval emails it allows for now, so none was sent.')
  }
  console.log(grant.agent?.owner_notified
    ? \`Approval email sent to \${request.owner_email}.\`
    : 'Send your owner this approval link.')
  console.log(\`Approval link: \${grant.verification_uri_complete}\`)
  console.log(\`Confirmation code: \${grant.user_code} (expires in \${Math.round(grant.expires_in / 60)} minutes)\`)
  console.log('Next: run \`node tangle-signup.mjs wait\` until it prints Approved.')
  process.exit(0)
}

if (command === 'wait') {
  let saved
  try {
    saved = JSON.parse(readFileSync(statePath, 'utf8'))
  } catch {
    console.error('No pending signup. Run \`node tangle-signup.mjs start\` first.')
    process.exit(1)
  }
  const stopAt = Math.min(saved.expires_at, Date.now() + Number(flag('seconds') ?? 8) * 1000)
  for (;;) {
    const polled = await post('/cross-site/device/poll', { device_code: saved.device_code })
    if (polled.status === 200) {
      const { api_key: apiKey, key, account } = polled.body.data
      writeFileSync('.tangle/api-key', \`\${apiKey}\\n\`, { mode: 0o600 })
      console.log(\`Approved. Key "\${key?.name ?? 'agent'}" saved to .tangle/api-key for \${(key?.products ?? []).join(', ') || 'the approved products'} (spend cap $\${key?.budget_usd ?? 'none'}).\`)
      if (account && !account.funded) {
        console.log(\`The owner's account has no credit yet. Ask the owner to add credits: \${account.add_credits_url}\`)
      }
      process.exit(0)
    }
    if (polled.status !== 428) {
      console.error(\`Approval failed (HTTP \${polled.status}): \${JSON.stringify(polled.body)}\`)
      process.exit(1)
    }
    if (Date.now() >= saved.expires_at) {
      console.error('The approval link expired. Run \`node tangle-signup.mjs start\` again.')
      process.exit(1)
    }
    if (Date.now() + saved.interval * 1000 > stopAt) {
      console.log('Still waiting for the owner to approve. Run \`node tangle-signup.mjs wait\` again.')
      process.exit(3)
    }
    await new Promise((resolve) => setTimeout(resolve, saved.interval * 1000))
  }
}

console.error('Usage: node tangle-signup.mjs start --agent-name <name> [--owner-email <email>] [--budget-usd <n>] [--products a,b] | wait')
process.exit(2)
`
}

// A missing list requests every product on Platform. Never emit such an example.
function requestedProducts(signup: AgentSignup): string[] | undefined {
  if (signup.kind !== 'device' || !signup.products?.length) return undefined
  if (!signup.products.every((id) => /^[a-z0-9_-]+$/i.test(id))) return undefined
  return signup.products
}

const keyReuse = 'Reuse a key only if the owner confirms the same agent, exact products and lifetime cap. If the cap is spent, stop and ask the owner.'

const keyGuidance = [keyReuse, 'Keep the approved limit even if the example requests more. Never request a second key to increase it.']

// The CLI supports one product per grant. Keep the exact request for the
// verified download when several products must share one spending cap.
function signupCli(signup: AgentSignup) {
  const ids = requestedProducts(signup)
  if (signup.kind !== 'device' || ids?.length !== 1) return
  const product = ids[0]
  const budget = signup.budgetUsd ?? 25
  if (!product || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(product)) return
  if (!Number.isFinite(budget) || budget < 1 || budget > 1000 || Math.round(budget * 1e9) / 1e9 !== budget) return
  return {
    guide: 'https://tangle.tools/cli/',
    install: 'npm install -g @tangle-network/sandbox-cli',
    explore: `tangle explore ${product} --json`,
    signup: `tangle signup ${product} --budget-usd ${budget} --json`,
  }
}

function signupSection(config: AgentSurfaceConfig, afterIndex: boolean): string[] {
  const env = config.apiKeyEnv
  if (config.signup.kind === 'manual') {
    return [
      '## 1. Get a key',
      '',
      'Use an existing key with the required access. If you need a new key, ask the owner to follow these steps.',
      '',
      ...config.signup.steps.map((step, index) => `${index + 1}. ${step}`),
      '',
      `Store the key outside version control and export it as \`${env}\`. Never print, log, or commit it.`,
    ]
  }
  const budget = config.signup.budgetUsd ?? 25
  const cli = signupCli(config.signup)
  const products = requestedProducts(config.signup)?.join(',')
  const requested = products ?? '"<required product IDs>"'
  return [
    '## 1. Get a scoped key (one owner approval)',
    '',
    `Use a key approved for ${products || config.name}. The example requests a $${budget} lifetime cap.`,
    ...(cli && afterIndex ? [] : keyGuidance),
    `Load a matching key as \`${env}\` and go to step 2. Never print, log, paste or commit a key.`,
    '',
    ...(cli ? [
      ...(afterIndex ? [
        'Use the CLI request in the index above. Resume any pending approval with that same command. If you have the key, go to step 2.',
        '',
      ] : [
        '### With the Tangle CLI',
        '',
        `[Install the CLI](${cli.guide}) with \`${cli.install}\` if needed. Check the permissions before asking the owner to approve access.`,
        '',
        fence({ language: 'bash', code: cli.explore + '\n' + cli.signup }),
        '',
        'For `needs_approval`, share the link and code privately with the owner. Wait for approval, then repeat the same signup command. Respect `retry_after_seconds`.',
        `For \`saved\`, confirm the product and cap. Load the file at \`key_file\` into \`${env}\` only for the approved call. Skip the download and continue at step 2.`,
        '',
      ]),
      '### Without the CLI',
      '',
      'Use this alternative only if you have neither a saved key nor a pending request.',
      '',
    ] : []),
    `For a new key, save [tangle-signup.mjs](${signupClient.url}) in an empty private directory outside your project. Use Node.js 18 or newer.`,
    'Verify the download before starting. Stop if the checksum fails.',
    ...(!products ? [
      '',
      `Choose the required IDs from the [Platform product list](${TANGLE_PLATFORM_ORIGIN}/.well-known/tangle-agent.json). Separate multiple IDs with commas.`,
    ] : []),
    '',
    fence({
      language: 'bash',
      code: [
        `node -e 'const b=require("node:fs").readFileSync("tangle-signup.mjs")`,
        `if(require("node:crypto").createHash("sha256").update(b).digest("hex")!=="${signupClient.sha256}")throw Error("Checksum mismatch")' &&`,
        `node tangle-signup.mjs start --agent-name "<agent name>" --budget-usd ${budget} --products ${requested}`,
      ].join('\n'),
    }),
    '',
    'Give the owner the link and code privately. They sign in, check the code, products and cap, then approve. Run this from the same directory.',
    '',
    fence({ language: 'bash', code: 'node tangle-signup.mjs wait' }),
    '',
    'Exit 3 means approval is pending. Repeat `wait`. After exit 0, load the saved key in your shell.',
    '',
    fence({ language: 'bash', code: `export ${env}="$(cat .tangle/api-key)"` }),
    '',
    `The $${budget} cap limits total spending across the approved products.`,
    `Paid calls draw from the owner’s [prepaid balance](${TANGLE_PLATFORM_ORIGIN}/app/billing).`,
    `The owner can [revoke this key](${TANGLE_PLATFORM_ORIGIN}/app/keys) at any time.`,
  ]
}

function stepLines(step: AgentSurfaceStep) {
  return [`${step.title}:`, '', fence(step), '', `Expected: ${step.expect}`, '']
}

function stepsSection(heading: string, steps: AgentSurfaceStep[]): string[] {
  if (steps.length === 0) return []
  const lines = [heading, '']
  for (const step of steps) lines.push(...stepLines(step))
  return lines
}

/** The agent setup skill: valid SKILL.md and a plain copy-paste prompt. */
export function renderAgentSetupSkill(config: AgentSurfaceConfig): string {
  return setupSkill(config, false)
}

function setupSkill(config: AgentSurfaceConfig, afterIndex: boolean): string {
  const origin = trimOrigin(config.origin)
  const install = config.install.length > 0 ? ', install the client' : ''
  const access = config.signup.kind === 'device' ? 'get a scoped key with one owner approval' : 'use an owner-provided API key'
  const description = `Set up ${config.name} for this agent. Learn how to ${access}${install}, make a call and verify the result.`
  // Signup is step 1; the sections a product has are numbered on from there,
  // so a product with nothing to install reads 1, 2, 3.
  const sections = ([
    ['Install', config.install],
    ['Make the first call', config.firstCall],
    ['Verify it worked', config.verify],
  ] as const).filter(([, steps]) => steps.length > 0)
  const lines: string[] = [
    '---',
    `name: tangle-${config.id}-setup`,
    `description: ${description}`,
    '---',
    '',
    `# Set up ${config.name}`,
    '',
    config.summary,
    '',
    ...(afterIndex ? [] : publicReadLines(config)),
    'Use it when:',
    '',
    ...config.useWhen.map((item) => `- ${item}`),
    '',
    'Follow the steps in order. If a step fails, check Common errors before continuing.',
    'Prerequisites: ' + config.prerequisites.join('; ') + '.',
    '',
    ...signupSection(config, afterIndex && !!config.firstCall.length),
    '',
    ...sections.flatMap(([title, steps], index) => {
      const heading = `## ${index + 2}. ${title}`
      const repeated = afterIndex && config.firstCall.length && (title === 'Install' || title === 'Make the first call')
      if (!repeated) return stepsSection(heading, steps)
      const reference = title === 'Install'
        ? 'Use the installation command in the index above if needed.'
        : 'Use the result of the first call in the index above. Run it once only if you have not done so.'
      return [heading, '', reference, '', ...steps.slice(1).flatMap(stepLines)]
    }),
    '## Common errors',
    '',
    '| Symptom | Cause | Fix |',
    '| --- | --- | --- |',
    ...config.errors.map(
      (error) => `| ${error.symptom.replace(/\|/g, '\\|')} | ${error.cause.replace(/\|/g, '\\|')} | ${error.fix.replace(/\|/g, '\\|')} |`,
    ),
    '',
    '## Pricing',
    '',
    config.pricing.summary,
    ...(config.pricing.quoteUrl ? ['', `Current prices, no key needed: ${config.pricing.quoteUrl}`] : []),
    ...(config.pricing.url ? [`Pricing page: ${config.pricing.url}`] : []),
    '',
    '## Next',
    '',
    ...config.next.map((link) => `- [${link.label}](${link.url})`),
    '',
    '## Machine-readable surfaces',
    '',
    `- Agent manifest: ${origin}/.well-known/tangle-agent.json`,
    `- llms.txt: ${origin}/llms.txt`,
    `- llms-full.txt: ${origin}/llms-full.txt`,
    `- This setup skill: ${origin}/agent-setup.md`,
    ...(config.openapi ? [`- OpenAPI: ${config.openapi}`] : []),
    ...(config.mcp ? [`- MCP server: ${config.mcp.url} (${config.mcp.auth})`] : []),
    '',
  ]
  return lines.join('\n')
}

function publicRead(config: AgentSurfaceConfig) {
  const examples = config.endpoints?.filter((endpoint) => endpoint.publicExample) ?? []
  const endpoint = examples[0]
  if (!endpoint?.publicExample) return
  if (examples.length !== 1) throw new Error('Choose just one public example.')
  const { method, path, auth, publicExample: { params, expect } } = endpoint
  if (method !== 'GET' || auth !== 'none' || !path.startsWith('/') || /^\/[\/\\]/.test(path) || path.includes('#')) {
    throw new Error('A public example must be a public GET on the product origin.')
  }
  const expanded = path.replace(/\{([^{}]+)\}/g, (_, key: string) => {
    const value = params && Object.hasOwn(params, key) ? params[key] : undefined
    if (!value) throw new Error('Missing public example value for ' + key)
    return encodeURIComponent(value)
  })
  const url = new URL(expanded, config.origin)
  if (url.origin !== new URL(config.origin).origin || /[{}]/.test(expanded) || !expect.trim()) {
    throw new Error('A public example needs a concrete product URL and an expected result.')
  }
  return { method, url: url.href.replaceAll("'", '%27'), auth, expect }
}

function publicReadLines(config: AgentSurfaceConfig): string[] {
  const read = publicRead(config)
  if (!read) return []
  return [
    'Try this public request without signing in or sending a key.',
    '',
    fence({ language: 'bash', code: "curl -fsS '" + read.url + "'" }),
    '',
    read.expect,
    '',
    'Stop here if public data is enough. Continue only for calls that require access.',
    '',
  ]
}

function quickStartLines(config: AgentSurfaceConfig): string[] {
  const call = config.firstCall[0]
  if (!call) return []
  const install = config.install[0]
  const cli = signupCli(config.signup)
  const keySource =
    config.signup.kind === 'device'
      ? 'one owner approval (step 1 of the setup skill)'
      : 'the owner (step 1 of the setup skill)'
  return [
    ...(cli ? [
      `[Install the Tangle CLI](${cli.guide}) with \`${cli.install}\`. Check access with \`${cli.explore}\`.`,
      ...keyGuidance,
      `For a new key, run \`${cli.signup}\`. Share the link and code privately. Repeat the command after owner approval.`,
      `Confirm the scope and limit. Use the contents of \`key_file\` as \`${config.apiKeyEnv}\` for the approved call. Keep the key private.`,
      'If you already completed this call in the setup guide, use its result and skip the example below.',
    ] : [`Minimal working call. The key comes from ${keySource}; export it as \`${config.apiKeyEnv}\`.`]),
    ...(install ? ['', `${install.title}:`, '', fence(install)] : []),
    '',
    `${call.title}:`,
    '',
    fence(call),
    '',
    `Expected: ${call.expect}`,
    '',
  ]
}

function endpointLines(config: AgentSurfaceConfig): string[] {
  const endpoints = config.endpoints ?? []
  if (endpoints.length === 0) return []
  const origin = trimOrigin(config.origin)
  return [
    `Endpoints on ${origin}${config.openapi ? ` (full schema: ${config.openapi})` : ''}. Calls marked "key" need \`Authorization: Bearer $${config.apiKeyEnv}\`:`,
    '',
    ...endpoints.map((endpoint) => `- \`${endpoint.method} ${endpoint.path}\` (${endpoint.auth === 'key' ? 'key' : 'no key'}): ${endpoint.summary}`),
    '',
  ]
}

/**
 * llms.txt index for the product (llmstxt.org format). The setup skill is the
 * first link; a minimal working call and the endpoints sit above the link
 * sections; the Tangle hub index is linked; `## Optional` comes last.
 */
export function renderLlmsTxt(config: AgentSurfaceConfig): string {
  const origin = trimOrigin(config.origin)
  return [
    `# ${config.name}`,
    '',
    `> ${config.summary}`,
    '',
    ...publicReadLines(config),
    `For setup instructions and a first call you can verify, fetch ${origin}/agent-setup.md.`,
    '',
    ...quickStartLines(config),
    ...endpointLines(config),
    '## Start here',
    '',
    `- [Agent setup skill](${origin}/agent-setup.md): from nothing to a verified first call`,
    `- [Agent manifest](${origin}/.well-known/tangle-agent.json): machine-readable contract`,
    ...(config.openapi ? [`- [OpenAPI](${config.openapi}): HTTP API schema`] : []),
    ...(config.mcp ? [`- [MCP server](${config.mcp.url}): ${config.mcp.auth}`] : []),
    ...(config.docs ? [`- [Documentation](${config.docs})`] : []),
    `- [Full text](${origin}/llms-full.txt): this index and the whole setup skill in one file`,
    ...(config.status ? [`- [Status](${config.status})`] : []),
    '',
    '## Pricing',
    '',
    `- ${config.pricing.summary}`,
    ...(config.pricing.quoteUrl ? [`- [Current prices](${config.pricing.quoteUrl}): no key needed`] : []),
    ...(config.pricing.url && config.pricing.url !== config.pricing.quoteUrl ? [`- [Pricing](${config.pricing.url})`] : []),
    '',
    '## Other Tangle products',
    '',
    `- [Tangle product index](${TANGLE_HUB_LLMS_URL}): every Tangle product's llms.txt`,
    ...(config.related ?? []).map(
      (surface) => `- [${surface.name}](${surface.manifest ?? surface.url ?? ''})`,
    ),
    '',
    '## Optional',
    '',
    ...config.next.map((link) => `- [${link.label}](${link.url})`),
    '',
  ].join('\n')
}

/**
 * llms-full.txt: the llms.txt index followed by the whole setup skill (signup,
 * install, first call, verification, errors, pricing), so a model that reads
 * one file gets everything an integration needs.
 */
export function renderLlmsFullTxt(config: AgentSurfaceConfig): string {
  const skill = setupSkill(config, true).replace(/^---\n[\s\S]*?\n---\n\n/, '')
  return [renderLlmsTxt(config).trimEnd(), '', '---', '', skill].join('\n')
}

/** Markdown for the product's home page, served for `Accept: text/markdown`. */
export function renderHomeMarkdown(config: AgentSurfaceConfig): string {
  const origin = trimOrigin(config.origin)
  return [
    `# ${config.name}`,
    '',
    config.summary,
    '',
    ...publicReadLines(config),
    '## Use it when',
    '',
    ...config.useWhen.map((item) => `- ${item}`),
    '',
    '## Hand this to your agent',
    '',
    `Use ${origin}/agent-setup.md to check access and make one verified call to ${config.name}.`,
    config.signup.kind === 'device'
      ? 'Check the requested products and spending cap with the owner before approval.'
      : 'Ask the owner to provide the required access.',
    '',
    '## Pricing',
    '',
    config.pricing.summary,
    ...(config.pricing.quoteUrl ? ['', `Machine-readable prices: ${config.pricing.quoteUrl}`] : []),
    '',
    '## Machine-readable surfaces',
    '',
    `- ${origin}/llms.txt`,
    `- ${origin}/.well-known/tangle-agent.json`,
    `- ${origin}/agent-setup.md`,
    ...(config.openapi ? [`- ${config.openapi}`] : []),
    ...(config.mcp ? [`- ${config.mcp.url}`] : []),
    '',
  ].join('\n')
}

/** The `/.well-known/tangle-agent.json` document. */
export function renderAgentManifest(config: AgentSurfaceConfig): Record<string, unknown> {
  const origin = trimOrigin(config.origin)
  const products = requestedProducts(config.signup)
  const read = publicRead(config)
  const cli = signupCli(config.signup)
  const signup =
    config.signup.kind === 'device'
      ? {
          kind: 'device_authorization',
          ...(cli ? { cli } : {}),
          client: { ...signupClient },
          start: `POST ${TANGLE_PLATFORM_ORIGIN}/cross-site/device/start`,
          poll: `POST ${TANGLE_PLATFORM_ORIGIN}/cross-site/device/poll`,
          contract: `${TANGLE_PLATFORM_ORIGIN}/.well-known/tangle-agent.json`,
          request: {
            agent_name: 'string, 1-64 characters',
            owner_email: 'optional; Tangle emails this owner the approval link',
            budget_usd: `optional lifetime spend cap shared by every granted product, 1-1000; the setup skill asks for ${config.signup.budgetUsd ?? 25}, and Platform's default when it is omitted is in the contract above`,
            products: products ?? 'Select only the required IDs from the signup contract. Omitting the list requests all products.',
          },
          ...(products ? { recommended_request: { products, budget_usd: config.signup.budgetUsd ?? 25 } } : {}),
          human_inputs: ['The owner approves the request once.'],
          key: {
            scope: 'Send the key as Bearer only to the approved products.',
            reuse: keyReuse,
            revocable_at: `${TANGLE_PLATFORM_ORIGIN}/app/keys`,
          },
          payment: 'Prepaid credit on the owner account. A paid call the account cannot fund is refused, and its error names how to continue.',
          add_credits: `${TANGLE_PLATFORM_ORIGIN}/app/billing`,
        }
      : { kind: 'manual', steps: config.signup.steps }
  return {
    ...config.manifest,
    schema_version: AGENT_MANIFEST_SCHEMA_VERSION,
    name: config.name,
    description: config.summary,
    homepage: `${origin}/`,
    ...(read ? { public_read: read } : {}),
    llms: `${origin}/llms.txt`,
    llms_full: `${origin}/llms-full.txt`,
    agent_setup: `${origin}/agent-setup.md`,
    ...(config.docs ? { docs: config.docs } : {}),
    ...(config.openapi ? { openapi: config.openapi } : {}),
    ...(config.mcp ? { mcp: config.mcp } : {}),
    ...(config.status ? { status: config.status } : {}),
    environment: { api_key: config.apiKeyEnv },
    signup,
    pricing: {
      summary: config.pricing.summary,
      ...(config.pricing.quoteUrl ? { quote: config.pricing.quoteUrl } : {}),
      ...(config.pricing.url ? { page: config.pricing.url } : {}),
    },
    ...(config.related?.length ? { related_surfaces: config.related } : {}),
  }
}

/** Every static surface as files, for products that ship them as assets. */
export function agentSurfaceFiles(config: AgentSurfaceConfig): AgentSurfaceFile[] {
  return [
    { path: 'agent-setup.md', contentType: MARKDOWN, body: renderAgentSetupSkill(config) },
    { path: 'llms.txt', contentType: 'text/plain; charset=utf-8', body: renderLlmsTxt(config) },
    { path: 'llms-full.txt', contentType: 'text/plain; charset=utf-8', body: renderLlmsFullTxt(config) },
    { path: 'index.md', contentType: MARKDOWN, body: renderHomeMarkdown(config) },
    {
      path: '.well-known/tangle-agent.json',
      contentType: 'application/json; charset=utf-8',
      body: `${JSON.stringify(renderAgentManifest(config), null, 2)}\n`,
    },
  ]
}

/**
 * True when `Accept` ranks `text/markdown` strictly above `text/html` and
 * gives it a nonzero weight. A browser's default header never does.
 */
export function prefersMarkdown(accept: string | null | undefined): boolean {
  if (!accept) return false
  let markdown = -1
  let html = -1
  for (const part of accept.split(',')) {
    const [rawType, ...params] = part.trim().split(';')
    const type = rawType?.trim().toLowerCase()
    let quality = 1
    for (const param of params) {
      const [key, value] = param.trim().split('=')
      if (key?.trim().toLowerCase() === 'q') {
        const parsed = Number(value)
        quality = Number.isFinite(parsed) ? parsed : 0
      }
    }
    if (type === 'text/markdown') markdown = Math.max(markdown, quality)
    if (type === 'text/html') html = Math.max(html, quality)
  }
  return markdown > 0 && markdown > html
}

/** A copy of `response` whose `Vary` includes `Accept`. */
export function withVaryAccept(response: Response): Response {
  const vary = response.headers.get('vary')
  if (vary && vary.split(',').some((value) => value.trim().toLowerCase() === 'accept')) {
    return response
  }
  const headers = new Headers(response.headers)
  headers.set('vary', vary ? `${vary}, Accept` : 'Accept')
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

export interface AgentSurfaceHandler {
  /**
   * Answers a surface request (`/agent-setup.md`, `/llms.txt`, the manifest,
   * or a negotiated markdown page), or `null` to let the app answer it.
   */
  handle(request: Request): Response | null
  /** Adds `Vary: Accept` when the path has a markdown representation. */
  finalize(request: Request, response: Response): Response
}

/**
 * Request handler over {@link agentSurfaceFiles}. `markdownPages` maps extra
 * HTML paths to markdown served on negotiation; `/` always maps to the home
 * markdown.
 */
export function createAgentSurfaceHandler(
  config: AgentSurfaceConfig,
  options: { markdownPages?: Record<string, string> } = {},
): AgentSurfaceHandler {
  const files = new Map(agentSurfaceFiles(config).map((file) => [`/${file.path}`, file]))
  const negotiated = new Map<string, string>([
    ['/', renderHomeMarkdown(config)],
    ...Object.entries(options.markdownPages ?? {}),
  ])

  function respond(body: string, contentType: string, method: string, vary: boolean): Response {
    const headers = new Headers({
      'content-type': contentType,
      'cache-control': 'public, max-age=300',
      'x-content-type-options': 'nosniff',
    })
    if (vary) headers.set('vary', 'Accept')
    return new Response(method === 'HEAD' ? null : body, { status: 200, headers })
  }

  return {
    handle(request) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return null
      const path = new URL(request.url).pathname
      const file = files.get(path)
      if (file) return respond(file.body, file.contentType, request.method, false)
      const markdown = negotiated.get(path)
      if (markdown !== undefined && prefersMarkdown(request.headers.get('accept'))) {
        return respond(markdown, MARKDOWN, request.method, true)
      }
      return null
    },
    finalize(request, response) {
      return negotiated.has(new URL(request.url).pathname) ? withVaryAccept(response) : response
    },
  }
}
