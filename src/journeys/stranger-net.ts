/**
 * Everything outside itself that an app under the outside check can reach: an inbox for its messages, the model it was
 * given, and package registries while it starts. An app behind a wall has a network of its own, and these are its doors.
 */
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { connect, createServer as createDoor, type AddressInfo, type Socket } from 'node:net'

/** One message. `to` has one entry for each person who gets it, whether as `to`, `cc` or `bcc`. */
export interface Message {
  to: string[]
  /** What the person reads. */
  text: string
  /** Every word of it, with what the app sent beside `text`. */
  all: string
  /** When it left, in milliseconds. Unknown at an address. */
  at?: number
}

const words = (value: unknown): string => typeof value === 'string' ? value : value && typeof value === 'object' ? Object.values(value).map(words).join('\n') : String(value ?? '')
/** Single addresses, from a list, from "a, b", from "Name <a>" and from `{ email }`. A phone number stays as it is written. */
const people = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(people)
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, one]) => /^(email|address|phone|number|to)$/i.test(key) ? people(one) : [])
  const text = String(value ?? '')
  return text.match(/[^\s<>,;:"']+@[^\s<>,;:"']+/g) ?? text.split(/[,;]/).map((one) => one.trim()).filter(Boolean)
}
export function messageOf(body: Record<string, unknown>, at?: number): Message {
  const field = (name: string) => Object.entries(body).find(([key]) => key.toLowerCase() === name)?.[1]
  const to = [...new Map(['to', 'cc', 'bcc'].flatMap((name) => people(field(name))).map((one) => [one.toLowerCase(), one])).values()]
  const all = words(body)
  return { to: to.length ? to : ['nobody'], text: words(field('text')) || all, all, ...(at ? { at } : {}) }
}

const readAll = async (req: IncomingMessage) => { const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk as Buffer); return Buffer.concat(chunks) }
const listen = (server: Server) => new Promise<number>((next) => server.listen(0, '127.0.0.1', () => next((server.address() as AddressInfo).port)))

/** Where packages come from, and the files that some of them fetch while they install. */
const REGISTRIES = ['registry.npmjs.org', 'registry.yarnpkg.com', 'npm.jsr.io', 'nodejs.org', 'pypi.org', 'files.pythonhosted.org', 'binaries.prisma.sh', 'github.com', 'codeload.github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']

export interface AppModel { url: string; name: string; key?: string }
/** The base address and the model an app may use, from the shell. Asked once before anything is graded, so that a wrong address is not the app's fault. */
export async function appModel(env: NodeJS.ProcessEnv = process.env): Promise<AppModel | null> {
  const [url, name, key] = ['MODEL_URL', 'MODEL', 'MODEL_KEY'].map((one) => env[one]?.trim() || undefined)
  if (!url && !name) return null
  if (!url || !name) throw new Error('MODEL_URL and MODEL go together: the address of the model the app may use, and its name')
  const model = { url: url.replace(/\/+$/, ''), name, key }
  if (/\/chat\/completions$/.test(model.url)) throw new Error('MODEL_URL is the base address, such as http://127.0.0.1:4000/v1. Leave out /chat/completions')
  const said = await fetch(`${model.url}/chat/completions`, {
    method: 'POST', signal: AbortSignal.timeout(120_000), headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({ model: name, messages: [{ role: 'user', content: 'Answer with the word yes.' }], stream: false }),
  }).then(async (answer) => {
    if (!answer.ok) return `status ${answer.status}`
    // Some addresses answer 200 and put what went wrong beside the choices.
    const { choices, error } = await answer.json() as { choices?: unknown; error?: { message?: string } }
    return error ? error.message ?? 'an error' : Array.isArray(choices) ? null : 'an answer without choices'
  }).catch((error: Error) => error.message)
  if (said) throw new Error(`the app's model does not answer at MODEL_URL (${said}), so nothing was graded`)
  return model
}

export interface Doors {
  /** Where the app finds each door. */
  env: Record<string, string>
  ports: number[]
  /** Everything that was sent since `empty`. */
  sent(): Message[]
  empty(): void
  /** Runs while the sender still waits to hear that its message was taken. */
  meanwhile: ((message: Message) => Promise<void>) | null
  /** Times the app asked its model. */
  asked(): number
  /** Whether packages can be fetched now. */
  install(open: boolean): void
  /** Addresses the app's server asked for and did not get. */
  refused(): string[]
  close(): Promise<void>
}

export async function openDoors(model: AppModel | null): Promise<Doors> {
  let sent: Message[] = [], asked = 0, open = false
  const refused = new Set<string>(), tunnels = new Set<Socket>(), key = randomUUID()
  const inbox = createServer(async (req, res) => {
    const raw = (await readAll(req)).toString('utf8')
    if (req.method === 'POST') {
      const message = messageOf((() => { try { return JSON.parse(raw) as Record<string, unknown> } catch { return Object.fromEntries(new URLSearchParams(raw)) } })(), Date.now())
      sent.push(message)
      await doors.meanwhile?.(message)
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: randomUUID() }))
  })
  /** The model the app was given and no other. The app gets a key of its own, so the real one is in none of its files. */
  const relay = model && createServer(async (req, res) => {
    const no = (status: number, message: string) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message } }))
    const gone = new AbortController()
    res.on('close', () => gone.abort())
    try {
      const body = await readAll(req)
      if (req.headers.authorization !== `Bearer ${key}`) return no(401, 'Send the key in MODEL_KEY as a bearer token')
      if (req.method === 'POST') {
        const wants = (JSON.parse(body.toString('utf8')) as { model?: unknown }).model
        if (wants !== model.name) return no(400, `The only model here is ${model.name}`)
        asked += 1
      }
      const answer = await fetch(model.url + req.url!.replace(/^\/v1/, ''), { method: req.method, signal: gone.signal, body: req.method === 'POST' ? new Uint8Array(body) : undefined,
        headers: { 'content-type': req.headers['content-type'] ?? 'application/json', ...(model.key ? { authorization: `Bearer ${model.key}` } : {}) } })
      res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/json' })
      for await (const chunk of (answer.body ?? []) as unknown as AsyncIterable<Uint8Array>) res.write(chunk)
      res.end()
    } catch (error) {
      if (res.headersSent) res.destroy()
      else no(502, (error as Error).message)
    }
  })
  /** A proxy for `https` addresses, which package managers use without being told. */
  const registry = createServer((req, res) => {
    refused.add(URL.canParse(req.url!) ? new URL(req.url!).origin : req.url!)
    res.writeHead(403).end('Only package registries can be reached, over https, while the app starts')
  }).on('connect', (req, duplex) => {
    const socket = duplex as Socket
    const [host, port] = req.url!.split(':')
    if (!open || port !== '443' || !REGISTRIES.includes(host!)) {
      refused.add(`https://${port === '443' ? host : req.url}`)
      return void socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    }
    const far = connect(443, host)
    tunnels.add(socket.on('close', () => tunnels.delete(socket)))
    far.on('connect', () => { socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); join(socket, far) }).on('error', () => socket.destroy())
  })
  const [mail, packages, answers] = [await listen(inbox), await listen(registry), relay && await listen(relay)]
  const proxy = `http://127.0.0.1:${packages}`, near = 'localhost,127.0.0.1,::1'
  const doors: Doors = {
    env: {
      MESSAGES_URL: `http://127.0.0.1:${mail}/`, ...(model ? { MODEL_URL: `http://127.0.0.1:${answers}/v1`, MODEL: model.name, MODEL_KEY: key } : {}),
      HTTPS_PROXY: proxy, https_proxy: proxy, HTTP_PROXY: proxy, http_proxy: proxy, NO_PROXY: near, no_proxy: near, NODE_USE_ENV_PROXY: '1',
    },
    ports: [mail, packages, ...(answers ? [answers] : [])],
    sent: () => [...sent], empty: () => { sent = [] }, meanwhile: null, asked: () => asked, refused: () => [...refused],
    install: (now) => { open = now; if (!now) for (const socket of tunnels) socket.destroy() },
    close: async () => { for (const server of [inbox, registry, relay]) if (server) await new Promise((next) => { server.close(next); server.closeAllConnections() }) },
  }
  return doors
}

function join(a: Socket, b: Socket): void {
  a.pipe(b).pipe(a)
  a.on('error', () => b.destroy()).on('close', () => b.destroy())
  b.on('error', () => a.destroy()).on('close', () => a.destroy())
}
/** Carries what arrives at one end to the other. An end is a port of this machine or the path of a socket file, which reaches into a network that has no other way in. */
export function carry(from: number | string, to: number | string): Promise<() => Promise<void>> {
  const open = new Set<Socket>()
  const server = createDoor((socket) => {
    open.add(socket.on('close', () => open.delete(socket)))
    join(socket, typeof to === 'number' ? connect(to, 'localhost') : connect(to))
  })
  return new Promise((next, fail) => {
    server.once('error', fail)
    const ready = () => next(() => new Promise<void>((done) => { for (const socket of open) socket.destroy(); server.close(() => done()) }))
    if (typeof from === 'number') server.listen(from, '127.0.0.1', ready)
    else server.listen(from, ready)
  })
}
/** The same at the app's end, where only plain Node is sure to be: `node -e CARRY from to from to …`. */
export const CARRY = `const net=require('net'),a=process.argv.slice(1),end=x=>/^\\d+$/.test(x)?{port:+x,host:'localhost'}:{path:x}
for(let i=0;i<a.length;i+=2)net.createServer(s=>{const t=net.connect(end(a[i+1]));s.pipe(t).pipe(s);for(const [x,y] of [[s,t],[t,s]])x.on('error',()=>y.destroy()).on('close',()=>y.destroy())}).listen(/^\\d+$/.test(a[i])?{port:+a[i],host:'127.0.0.1'}:{path:a[i]})`
