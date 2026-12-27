/**
 * Runs an app from its last commit, the way `docs/stranger-check.md` promises its builder: a clean copy, `./start.sh`,
 * its own data folder, and nothing else. The app is somebody else's code, so it runs where it cannot see the job.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'

export interface Message { to: string; text: string }

const [FIRST_MS, AGAIN_MS] = [600_000, 60_000]
const sleep = (ms: number) => new Promise<void>((next) => setTimeout(next, ms))
const inside = (path: string, folder: string) => { const way = relative(folder, path); return !way.startsWith('..') && resolve(folder, way) === path }

/** What an app sees of a Linux machine: its programs and libraries, and how to reach the network. No home, no other process, no `/tmp`. */
const SYSTEM = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/nix/store',
  ...['alternatives', 'ca-certificates', 'fonts', 'group', 'hosts', 'ld.so.cache', 'ld.so.conf', 'ld.so.conf.d', 'localtime', 'nsswitch.conf', 'passwd', 'pki', 'resolv.conf', 'ssl'].map((name) => `/etc/${name}`)]
const node = () => dirname(dirname(realpathSync(process.execPath)))
const PATH = () => `${join(node(), 'bin')}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`
const CERTIFICATES = ['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'] as const

export interface Wall { kind: 'bwrap' | 'sandbox-exec' | null; command: string[] }
/**
 * Puts a command where it sees only `room` and the system. Only `bwrap` starts from nothing. The Mac's own rule starts
 * from everything and takes away homes and temporary folders, which does for a practice job and not for a hidden one.
 */
export function wallAround(room: string, keepOut: string[]): Wall {
  const program = node(), certificates = CERTIFICATES.flatMap((name) => process.env[name] ?? [])
  const seen = [room, program, ...SYSTEM].find((folder) => folder !== '/' && keepOut.some((path) => inside(path, folder)))
  if (seen) throw new Error(`the job and the evidence must not lie in ${seen}, which the app can see`)
  const works = (command: string[]) => spawnSync(command[0]!, [...command.slice(1), 'bash', '-c', 'exit 0'], { stdio: 'ignore', timeout: 30_000, env: { PATH: PATH() } }).status === 0
  if (process.platform === 'linux') {
    const show = (path: string) => ['--ro-bind-try', path, path]
    // Inside another jail the kernel can refuse a new /proc. Then the app gets none, and never the one that shows this process.
    for (const proc of ['--proc', '--dir']) {
      const command = ['bwrap', '--die-with-parent', '--unshare-user', '--unshare-pid', '--unshare-ipc', proc, '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
        ...[...SYSTEM, ...certificates, ...(program === '/' ? [] : [program])].flatMap(show), '--bind', room, room, '--']
      if (works(command)) return { kind: 'bwrap', command }
    }
  }
  if (process.platform === 'darwin') {
    const folders = (paths: string[]) => paths.map((path) => `(subpath ${JSON.stringify(path)})`).join(' ')
    const command = ['/usr/bin/sandbox-exec', '-p', `(version 1)(allow default)
(deny file-read-data file-write* ${folders(['/Users', '/Volumes', '/private/tmp', '/private/var/folders', ...keepOut])})
(allow file-read-data ${folders([program, ...certificates])})
(allow file-read-data file-write* ${folders([room])})
(deny network-outbound (remote unix-socket))
(allow network-outbound (literal "/private/var/run/mDNSResponder"))`]
    if (works(command)) return { kind: 'sandbox-exec', command }
  }
  return { kind: null, command: [] }
}

/** Runs `./start.sh` in its own group until this end closes its input. Then everything it started is asked to stop, and after 10 seconds made to. */
const RUN = `set -m
./start.sh </dev/null & app=$!
{ read -r _; kill -TERM -- -$app; sleep 10; kill -KILL -- -$app; } 2>/dev/null &
while kill -0 -- -$app 2>/dev/null; do sleep 0.2; done
kill -KILL -- -$! 2>/dev/null`

/** The parts of a message a person reads. `to` and `text` are what the app promised. Anything else it sent is kept too. */
const asText = (value: unknown): string => typeof value === 'string' ? value : value && typeof value === 'object' ? Object.values(value).map(asText).join('\n') : String(value ?? '')

export interface HostedApp {
  address: string
  /** The commit it was copied from. */
  commit: string
  wall: Wall['kind']
  /** The model it was given, or null. */
  model: string | null
  /** Starts it with empty data and an empty inbox. The answer is null, or why it did not start. */
  begin(): Promise<string | null>
  /** Stops it and starts it with the data it has. */
  restart(): Promise<string | null>
  /** Everything it has sent since `begin`. */
  messages(): Promise<Message[]>
  end(): Promise<void>
}

/** `keepOut` are the folders the app must never read. With `hidden`, a machine that cannot promise that is refused. */
export async function hostApp(folder: string, o: { log: string; keepOut: string[]; hidden: boolean }): Promise<HostedApp> {
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const commit = (() => { try { return git('-C', folder, 'rev-parse', '--show-prefix') ? null : git('-C', folder, 'rev-parse', 'HEAD') } catch { return null } })()
  if (!commit) throw new Error(`${folder} is not the top of a git repository with a commit`)

  // A plain name, so that where the app runs says nothing about the job.
  const room = realpathSync(mkdtempSync(join(tmpdir(), 'app-')))
  const clear = () => rmSync(room, { recursive: true, force: true })
  const [code, home, temp] = ['code', 'home', 'tmp'].map((name) => join(room, name)) as [string, string, string]
  let wall: Wall
  try {
    wall = wallAround(room, o.keepOut.map((path) => realpathSync(path)))
    if (o.hidden && wall.kind !== 'bwrap') throw new Error('on this machine the app could read the hidden job. Use Linux with a working bwrap, or give --address')
    git('clone', '-q', '--template=', '--no-hardlinks', folder, code)
    git('-C', code, 'checkout', '-q', '--detach', commit)
    for (const path of [home, temp]) mkdirSync(path)
  } catch (error) {
    clear()
    throw error
  }

  let sent: Message[] = []
  const inbox = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const raw = Buffer.concat(chunks).toString('utf8')
    const body = (() => { try { return JSON.parse(raw) as Record<string, unknown> } catch { return Object.fromEntries(new URLSearchParams(raw)) } })()
    if (req.method === 'POST') sent.push({ to: asText(body.to ?? body.To), text: asText(body) })
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: randomUUID() }))
  })
  const listen = (server: typeof inbox) => new Promise<number>((next) => server.listen(0, '127.0.0.1', () => next((server.address() as AddressInfo).port)))
  const spare = createServer()
  const port = await listen(spare)
  await new Promise((next) => spare.close(next))
  const address = `http://localhost:${port}`
  // Nothing of the shell that runs the check but these. A login there, and all the check knows, stay out.
  const pass = (names: readonly string[]) => Object.fromEntries(names.flatMap((name) => process.env[name] ? [[name, process.env[name]]] : []))
  const env = {
    ...pass([...CERTIFICATES, 'MODEL_URL', 'MODEL', 'MODEL_KEY']), PATH: PATH(), HOME: home, TMPDIR: temp, LANG: 'C.UTF-8', TZ: 'UTC',
    PORT: String(port), APP_URL: address, MESSAGES_URL: `http://127.0.0.1:${await listen(inbox)}/`,
  }

  let [data, tries, starts] = ['', 0, 0]
  let running: { child: ChildProcess; gone: Promise<void> } | null = null
  const stop = async () => {
    if (!running) return
    const { child, gone } = running
    running = null
    child.stdin!.end()
    await Promise.race([gone, sleep(12_000)])
    try { process.kill(-child.pid!, 'SIGKILL') } catch { /* it is gone */ }
    await gone
  }
  const start = async (): Promise<string | null> => {
    const limit = starts ? AGAIN_MS : FIRST_MS
    appendFileSync(o.log, `\n--- start ${starts += 1}\n`, { mode: 0o600 })
    const log = openSync(o.log, 'a')
    const [program, ...args] = [...wall.command, 'bash', '-c', RUN]
    const child = spawn(program!, args, { cwd: code, detached: true, stdio: ['pipe', log, log], env: { ...env, DATA_DIR: data } })
    closeSync(log)
    let over = false
    child.stdin!.on('error', () => {})
    running = { child, gone: new Promise((next) => { child.once('exit', () => { over = true; next() }); child.once('error', () => { over = true; next() }) }) }
    for (const end = Date.now() + limit; ; await sleep(250)) {
      if (await fetch(address, { redirect: 'manual', signal: AbortSignal.timeout(5_000) }).then((answer) => answer.status < 500, () => false)) return null
      if (!over && Date.now() < end) continue
      await stop()
      return over ? './start.sh ended before the app answered' : `the app did not answer within ${limit === FIRST_MS ? '10 minutes' : '1 minute'}`
    }
  }
  return {
    address, commit, wall: wall.kind, model: process.env.MODEL?.trim() || null, messages: async () => [...sent],
    begin: async () => {
      await stop()
      data = join(room, `data-${tries += 1}`)
      mkdirSync(data)
      sent = []
      return start()
    },
    restart: async () => { await stop(); return start() },
    end: async () => {
      await stop()
      await new Promise((next) => { inbox.close(next); inbox.closeAllConnections() })
      clear()
    },
  }
}
