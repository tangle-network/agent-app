#!/usr/bin/env node
// create-agent-app — scaffold a new Tangle agent product on @tangle-network/agent-app.
//
// Dependency-light by design: Node built-ins only. The CLI copies one template
// tree verbatim (`template-chat/` by default, `template/` with `--headless`;
// `--work` lays `template-work/` over the chat tree),
// substitutes a small set of `__TOKEN__` placeholders, and renames
// files whose template name would otherwise interfere with tooling (a template's
// own `package.json` must not be read by the scaffolder's package manager; a
// template `gitignore` must not be applied to the scaffolder repo). The generated
// project's DATA surface is `agent.config.ts` + `knowledge/`; its CODE surface is
// `src/` (the chat route + composer). The breadcrumb docs (AGENTS.md / CLAUDE.md /
// CUSTOMIZE.md / KNOWLEDGE.md) ship inside the project so a coding agent that opens
// it walks the trail with zero external context.

import { cp, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
// Template variants: the explicit headless tool-loop skeleton, and the default
// assembled multimodal chat vertical (auth + chat-store + chat-routes +
// sandbox producer + uploads + replay) from `examples/chat-app.md`.
const TEMPLATES = {
  headless: join(HERE, 'template'),
  chat: join(HERE, 'template-chat'),
}
// A business on top of the chat workspace: companies and invited people, kept files, one record with its rules,
// one piece of work with an approval, and chat tools over all of it.
const WORK_TEMPLATE = join(HERE, 'template-work')
const COMMON_TEMPLATE = join(HERE, 'template-common')

const { version: packageVersion } = JSON.parse(await readFile(join(HERE, 'package.json'), 'utf8'))
const DEFAULT_AGENT_APP_VERSION = packageVersion

// Template files renamed on materialization. A template cannot itself be named
// `package.json` / `.gitignore` / `tsconfig.json` without confusing the
// scaffolder repo's own tooling, so we prefix with `_` and restore on copy.
const RENAME = new Map([
  ['_package.json', 'package.json'],
  ['_gitignore', '.gitignore'],
  ['_tsconfig.json', 'tsconfig.json'],
  ['_wrangler.toml', 'wrangler.toml'],
])

function parseArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (['--intent', '--opening', '--action', '--model'].includes(a)) {
      const key = a.slice(2)
      const value = argv[++i]?.trim()
      if (!value || value.startsWith('--') || key in args) throw new Error(`Provide one value for ${a}.`)
      if (value.length > ({ intent: 4000, opening: 100, action: 32, model: 200 })[key]
        || /[\x00-\x1f\x7f]/.test(value)) throw new Error(`Use a short, single line for ${a}.`)
      if (key === 'model' && !/^[A-Za-z0-9._/@:-]+$/.test(value)) throw new Error('Invalid model ID.')
      args[key] = value
    }
    else if (a === '--name') args.name = argv[++i]
    else if (a === '--agent-app-version') args.agentAppVersion = argv[++i]
    else if (a === '--work') args.work = true
    else if (a === '--chat' || a === '--headless') {
      const template = a === '--headless' ? 'headless' : 'chat'
      if (args.template && args.template !== template) throw new Error('--chat and --headless cannot be combined')
      args.template = template
    }
    else if (a === '--force') args.force = true
    else if (a === '-h' || a === '--help') args.help = true
    else if (!a.startsWith('-')) args._.push(a)
    else throw new Error(`Unknown flag: ${a}`)
  }
  return args
}

function usage() {
  return [
    'Usage: create-agent-app <target-dir> [options]',
    '',
    'Scaffolds a new Tangle agent product on @tangle-network/agent-app.',
    '',
    'Options:',
    '  --chat                       Full shared chat workspace (the default).',
    '  --work                       The chat workspace plus companies, invited people, files, and work a person approves.',
    '  --headless                   Tool-loop skeleton without the browser workspace.',
    '  --name <name>                Project name (default: the target dir basename).',
    '  --intent <goal>              Give a chat app one job and a reviewable result.',
    '  --opening <question>         The first question a person sees.',
    '  --action <label>             Name the primary action on the composer.',
    '  --model <id>                 Use this model when MODEL_NAME is unset.',
    '  --agent-app-version <range>  @tangle-network/agent-app version (default: ' + DEFAULT_AGENT_APP_VERSION + ').',
    '  --force                      Write into a non-empty directory.',
    '  -h, --help                   Show this help.',
    '',
    'After scaffolding:',
    '  cd <target-dir> && pnpm install',
    '  pnpm typecheck && pnpm test',
    '  # then follow CUSTOMIZE.md (each template ships its own fill-checklist)',
  ].join('\n')
}

// Project name → a safe npm package name (lowercase, dashes, no scope chars).
function toPackageName(name) {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'agent-app-product'
}

function applyTokens(content, tokens) {
  let out = content
  for (const [key, value] of Object.entries(tokens)) {
    out = out.split(`__${key}__`).join(value)
  }
  return out
}

// Files we run token substitution on. Binary/asset files would be copied as-is;
// the template is text-only, but we gate on extension to stay safe.
const TEXT_EXT = /\.(ts|tsx|js|mjs|cjs|json|md|toml|txt|html|css|sql)$/i
const TEXT_BASENAMES = new Set(['_gitignore', '.gitignore', '_package.json', 'package.json'])

async function walk(dir, base = dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    const rel = abs.slice(base.length + 1)
    if (entry.isDirectory()) await walk(abs, base, out)
    else out.push(rel)
  }
  return out
}

// `_append.<name>` in an overlay goes on the end of the `<name>` already written, so the overlay never copies that file.
const APPEND = '_append.'

async function materializeTemplate(templateDir, targetDir, tokens) {
  const files = await walk(templateDir)
  for (const rel of files) {
    const src = join(templateDir, rel)
    const parts = rel.split(/[\\/]/)
    const baseName = parts[parts.length - 1]
    const append = baseName.startsWith(APPEND)
    const outName = append ? baseName.slice(APPEND.length) : RENAME.get(baseName) ?? baseName
    parts[parts.length - 1] = outName
    const dest = join(targetDir, parts.join('/'))

    await mkdir(dirname(dest), { recursive: true })

    const isText = TEXT_EXT.test(baseName) || TEXT_BASENAMES.has(baseName)
    if (isText) {
      const raw = await readFile(src, 'utf8')
      await writeFile(dest, applyTokens(raw, tokens), { flag: append ? 'a' : 'w' })
    } else {
      await cp(src, dest)
    }
  }
}

// Initialize only this new app's local session secret. Never copy account
// credentials, print the value, or rotate an existing development session.
async function initializeLocalAuth(targetDir) {
  const example = await readFile(join(targetDir, '.dev.vars.example'), 'utf8')
  const placeholder = 'BETTER_AUTH_SECRET=REPLACE_WITH_RANDOM_SECRET'
  if (!example.includes(placeholder)) throw new Error('Chat template is missing its local auth-secret placeholder')
  const local = example.replace(placeholder, `BETTER_AUTH_SECRET=${randomBytes(32).toString('base64url')}`)
  try {
    await writeFile(join(targetDir, '.dev.vars'), local, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || (args._.length === 0 && !args.name)) {
    process.stdout.write(usage() + '\n')
    process.exit(args.help ? 0 : 1)
  }

  const targetDir = resolve(args._[0] ?? args.name)
  const projectName = args.name ?? targetDir.split(/[\\/]/).pop()
  const packageName = toPackageName(projectName)
  const agentAppVersion = args.agentAppVersion ?? DEFAULT_AGENT_APP_VERSION
  const variant = args.template ?? 'chat'
  const templateDir = TEMPLATES[variant]
  if ((args.opening || args.action || args.model) && !args.intent) throw new Error('Supply --intent with the task options.')
  if (args.intent && variant !== 'chat') throw new Error('--intent requires the chat workspace.')
  if (args.work && variant !== 'chat') throw new Error('--work requires the chat workspace.')

  if (existsSync(targetDir)) {
    const entries = await readdir(targetDir).catch(() => [])
    const meaningful = entries.filter((e) => e !== '.git' && e !== '.DS_Store')
    if (meaningful.length > 0 && !args.force) {
      throw new Error(
        `Target directory not empty: ${targetDir}\n` +
          `Pass --force to scaffold into it anyway (will not overwrite the .git dir).`,
      )
    }
  }
  await mkdir(targetDir, { recursive: true })

  const tokens = {
    PROJECT_NAME: projectName,
    PACKAGE_NAME: packageName,
    AGENT_APP_VERSION: agentAppVersion,
  }

  await materializeTemplate(COMMON_TEMPLATE, targetDir, tokens)
  await materializeTemplate(templateDir, targetDir, tokens)
  if (args.work) await materializeTemplate(WORK_TEMPLATE, targetDir, tokens)
  if (variant === 'chat') await initializeLocalAuth(targetDir)
  if (args.intent) {
    // The prompt is server-only. Public copy goes into a separate data file.
    const prompt = join(targetDir, 'prompts/system.md')
    const template = await readFile(prompt, 'utf8')
    const rules = template.slice(template.indexOf('Hard rules:'))
    if (!rules.startsWith('Hard rules:')) throw new Error('Cannot find the system prompt safeguards.')
    await writeFile(prompt, [
      '# Your job', '', args.intent, '',
      'Start with the supplied information. Give the most useful result the evidence supports. Identify what remains unknown.',
      'If one missing fact could change the answer, ask for it. Update the result when new information arrives.',
      // With --work a person approves the work itself, so there is no second review of the chat's words.
      ...(args.work ? [] : [
        'After you answer, the app lets the person review a copy. When a reviewer is configured they can confirm sending that copy.',
        'Never claim that a reviewer received or approved anything. Only the app shows delivery and review decisions.',
      ]),
      '', rules,
    ].join('\n'))
    await writeFile(join(targetDir, 'task.json'), JSON.stringify({
      opening: args.opening ?? 'What would you like to work on?',
      action: args.action ?? 'Prepare draft',
      review: !args.work,
    }, null, 2) + '\n')
    if (args.model) {
      const config = join(targetDir, 'agent.config.ts')
      const source = await readFile(config, 'utf8')
      if (!source.includes("default: 'REPLACE_WITH_MODEL'")) throw new Error('Cannot locate the model default.')
      await writeFile(config, source.replace("default: 'REPLACE_WITH_MODEL'", 'default: ' + JSON.stringify(args.model)))
    }
    // Never run code in a directory the user asked us to overlay.
    if (!args.force) execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/check-journey.mjs'], {
      cwd: targetDir, stdio: 'inherit',
    })
  }

  process.stdout.write(
    [
      `Scaffolded ${projectName} → ${targetDir}`,
      '',
      'Next:',
      `  cd ${targetDir}`,
      ...(args.intent && args.force ? ['  node --experimental-strip-types scripts/check-journey.mjs'] : []),
      '  pnpm install',
      ...(variant === 'chat' ? [
        '  # Fill scoped Router/Sandbox access in .dev.vars.' + (args.model ? '' : ' Choose a model in agent.config.ts.'),
        '  pnpm db:migrate:local',
        '  pnpm dev',
      ] : ['  pnpm typecheck && pnpm test']),
      '',
      ...(args.intent ? [
        'Set the opening action in task.json and the product mark in web/product.tsx.',
        'See CUSTOMIZE.md for reviewer setup and a resumable recording with dedicated QA accounts.',
        'Run pnpm check:journey offline. Recording sends real turns and may incur charges.',
      ] : ['Follow CUSTOMIZE.md for deployment and AGENTS.md for the application contract.']),
      ...(args.work ? ['Open /?view=work and make a company. AGENTS.md says which files to replace for another kind of work.'] : []),
      '',
    ].join('\n'),
  )
}

main().catch((err) => {
  process.stderr.write(`create-agent-app: ${err.message}\n`)
  process.exit(1)
})
