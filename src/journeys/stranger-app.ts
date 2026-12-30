/**
 * Runs an app from its last commit, the way `docs/stranger-check.md` promises its builder: a clean copy, `./start.sh`,
 * its own data folder, and nothing else. The app is somebody else's code, so it runs where it cannot see the job, and
 * where it can reach only what `stranger-net.ts` opens for it.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { CARRY, carry, openDoors, type AppModel, type Doors } from './stranger-net.js'

const [FIRST_MS, AGAIN_MS] = [600_000, 60_000]
const sleep = (ms: number) => new Promise<void>((next) => setTimeout(next, ms))
const inside = (path: string, folder: string) => { const way = relative(folder, path); return !way.startsWith('..') && resolve(folder, way) === path }

/** What an app sees of a Linux machine: its programs and libraries. No home, no other process, no `/tmp`. */
const SYSTEM = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/nix/store',
  ...['alternatives', 'ca-certificates', 'fonts', 'group', 'hosts', 'ld.so.cache', 'ld.so.conf', 'ld.so.conf.d', 'localtime', 'nsswitch.conf', 'passwd', 'pki', 'resolv.conf', 'ssl'].map((name) => `/etc/${name}`)]
const node = () => dirname(dirname(realpathSync(process.execPath)))
const PATH = () => `${join(node(), 'bin')}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`
const CERTIFICATES = ['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'] as const

export interface Wall { kind: 'bwrap' | 'sandbox-exec' | null; command: string[] }
/**
 * Puts a command where it sees only `room` and the system, and reaches only `ports` of this machine. Only `bwrap` starts
 * from nothing, with an empty network in which the app may use any port of its own. The Mac's own rule starts from
 * everything and takes away homes and temporary folders, which does for a practice job and not for a hidden one.
 */
export function wallAround(room: string, keepOut: string[], ports: number[] = []): Wall {
  const program = node(), certificates = CERTIFICATES.flatMap((name) => process.env[name] ?? [])
  const seen = [room, program, ...SYSTEM].find((folder) => folder !== '/' && keepOut.some((path) => inside(path, folder)))
  if (seen) throw new Error(`the job and the evidence must not lie in ${seen}, which the app can see`)
  const works = (command: string[]) => spawnSync(command[0]!, [...command.slice(1), 'bash', '-c', 'exit 0'], { stdio: 'ignore', timeout: 30_000, env: { PATH: PATH() } }).status === 0
  if (process.platform === 'linux') {
    const show = (path: string) => ['--ro-bind-try', path, path]
    // Inside another jail the kernel can refuse a new /proc. Then the app gets none, and never the one that shows this process.
    for (const proc of ['--proc', '--dir']) {
      const command = ['bwrap', '--die-with-parent', '--unshare-user', '--unshare-pid', '--unshare-ipc', '--unshare-net', proc, '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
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
(deny network-outbound)
(allow network-outbound (literal "/private/var/run/mDNSResponder")${ports.map((port) => ` (remote ip "localhost:${port}")`).join('')})`]
    if (works(command)) return { kind: 'sandbox-exec', command }
  }
  return { kind: null, command: [] }
}

/** Runs `./start.sh` in its own group until this end closes its input. Then everything it started is asked to stop, and after 10 seconds made to. What it is given are the doors of a network of its own. */
const RUN = `set -m
if [ $# -gt 0 ]; then node -e "$@" </dev/null & doors=$!; while [ ! -S "$2" ] && kill -0 $doors; do sleep 0.05; done; fi
./start.sh </dev/null & app=$!
{ read -r _; kill -TERM -- -$app; sleep 10; kill -KILL -- -$app; } 2>/dev/null & last=$!
while kill -0 -- -$app 2>/dev/null; do sleep 0.2; done
kill -KILL -- -$last \${doors:+-$doors} 2>/dev/null`

export interface HostedApp {
  address: string
  /** The commit it was copied from. */
  commit: string
  wall: Wall['kind']
  doors: Doors
  /** Starts a copy that has never run, with empty data and an empty inbox. The answer is null, or why it did not start. */
  begin(): Promise<string | null>
  /** Stops it and starts it with the data it has: the first time after `begin` from a new copy of its commit, so that whatever it kept beside that data is gone. */
  restart(): Promise<string | null>
  end(): Promise<void>
}

/** `keepOut` are the folders the app must never read. With `hidden`, a machine that cannot promise that is refused. */
export async function hostApp(folder: string, o: { log: string; keepOut: string[]; hidden: boolean; model?: AppModel | null }): Promise<HostedApp> {
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const commit = (() => { try { return git('-C', folder, 'rev-parse', '--show-prefix') ? null : git('-C', folder, 'rev-parse', 'HEAD') } catch { return null } })()
  if (!commit) throw new Error(`${folder} is not the top of a git repository with a commit`)

  // A plain name, so that where the app runs says nothing about the job.
  const room = realpathSync(mkdtempSync(join(tmpdir(), 'app-')))
  const clear = () => rmSync(room, { recursive: true, force: true })
  const [code, home, temp, sockets] = ['code', 'home', 'tmp', 'net'].map((name) => join(room, name)) as [string, string, string, string]
  /** A copy that has never run. */
  let fresh = true
  const copy = () => {
    for (const path of [code, home, temp]) rmSync(path, { recursive: true, force: true })
    git('clone', '-q', '--template=', '--no-hardlinks', folder, code)
    git('-C', code, 'checkout', '-q', '--detach', commit)
    for (const path of [home, temp]) mkdirSync(path)
    fresh = true
  }
  const doors = await openDoors(o.model ?? null)
  const spare = createServer()
  const port = await new Promise<number>((next) => spare.listen(0, '127.0.0.1', () => next((spare.address() as AddressInfo).port)))
  await new Promise((next) => spare.close(next))
  const carriers: (() => Promise<void>)[] = [], carried: string[] = []
  const shut = async () => { for (const stop of carriers) await stop(); await doors.close(); clear() }
  let wall: Wall
  try {
    wall = wallAround(room, o.keepOut.map((path) => realpathSync(path)), [port, ...doors.ports])
    if (o.hidden && wall.kind !== 'bwrap') throw new Error('on this machine the app could read the hidden job. Use Linux with a working bwrap, or give --address')
    copy()
    if (wall.kind === 'bwrap') {
      mkdirSync(sockets)
      const socket = (name: number) => join(sockets, String(name))
      carriers.push(await carry(port, socket(port)))
      for (const door of doors.ports) carriers.push(await carry(socket(door), door))
      carried.push(CARRY, socket(port), String(port), ...doors.ports.flatMap((door) => [String(door), socket(door)]))
    }
  } catch (error) {
    await shut()
    throw error
  }

  const address = `http://localhost:${port}`
  // Nothing of the shell that runs the check but these. A login there, and all the check knows, stay out.
  const env = {
    ...Object.fromEntries(CERTIFICATES.flatMap((name) => process.env[name] ? [[name, process.env[name]]] : [])), ...doors.env,
    PATH: PATH(), HOME: home, TMPDIR: temp, LANG: 'C.UTF-8', TZ: 'UTC', PORT: String(port), APP_URL: address,
  }

  let [data, tries, starts, again] = ['', 0, 0, false]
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
    // A new copy has to install again.
    const limit = fresh ? FIRST_MS : AGAIN_MS
    fresh = false
    // What the last run left there would keep this one from its own end.
    if (carried.length) rmSync(carried[1]!, { force: true })
    appendFileSync(o.log, `\n--- start ${starts += 1}\n`, { mode: 0o600 })
    const log = openSync(o.log, 'a')
    const [program, ...args] = [...wall.command, 'bash', '-c', RUN, 'run', ...carried]
    const child = spawn(program!, args, { cwd: code, detached: true, stdio: ['pipe', log, log], env: { ...env, DATA_DIR: data } })
    closeSync(log)
    let over = false
    child.stdin!.on('error', () => {})
    running = { child, gone: new Promise((next) => { child.once('exit', () => { over = true; next() }); child.once('error', () => { over = true; next() }) }) }
    doors.install(true)
    try {
      for (const end = Date.now() + limit; ; await sleep(250)) {
        if (await fetch(address, { redirect: 'manual', signal: AbortSignal.timeout(5_000) }).then((answer) => answer.status < 500, () => false)) return null
        if (!over && Date.now() < end) continue
        const ended = over, refused = doors.refused()
        await stop()
        return `${ended ? './start.sh ended before the app answered' : `the app did not answer within ${limit === FIRST_MS ? '10 minutes' : '1 minute'}`}${refused.length ? `. It asked for ${refused.join(', ')} and did not get it` : ''}`
      }
    } finally {
      doors.install(false)
    }
  }
  return {
    address, commit, wall: wall.kind, doors,
    begin: async () => {
      await stop()
      // Each job gets the app as it was handed over. What an earlier job left beside its data would hide a fault from this one.
      if (tries) copy()
      again = false
      data = join(room, `data-${tries += 1}`)
      mkdirSync(data)
      doors.empty()
      return start()
    },
    restart: async () => {
      await stop()
      if (!again) copy()
      again = true
      return start()
    },
    end: async () => { await stop(); await shut() },
  }
}
