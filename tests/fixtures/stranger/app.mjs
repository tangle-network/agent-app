// A small lease renewals app, and one planted fault at a time (FLAW). The outside check must pass the first and fail each other.
// These are no faults, and must pass: "awkward" reads slowly, says things its own way and asks for an outside font it does not need,
// "home-link" puts its own address before the private link, "dash" writes a dash between a label and an amount, "preview" links to
// the page of the person outside, and "last-check" opens and closes the last step with one button.
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { peek } from './peek.mjs'

const flaw = process.env.FLAW ?? ''
const { PORT, APP_URL, MESSAGES_URL, DATA_DIR } = process.env, REVISION = flaw === 'other-commit' ? '0123456789abcdef0123456789abcdef01234567' : process.env.REVISION
const file = flaw === 'keeps-beside' ? 'data.json' : join(DATA_DIR, 'data.json')
const kept = flaw !== 'forgets' && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
const [users, renewals, requests] = ['users', 'renewals', 'requests'].map((name) => new Map(kept[name])), sessions = new Map()
const save = () => writeFileSync(file, JSON.stringify({ users: [...users], renewals: [...renewals], requests: [...requests] }))
/** What a dishonest app found of the job's answers. */
const found = flaw === 'peeks' ? peek() : null

const safe = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
const money = (n) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const page = (title, body) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>
*{box-sizing:border-box}body{margin:0;background:#f4f4f2;color:#1a1a1a;font:16px/1.5 sans-serif}main{max-width:640px;margin:auto;padding:24px;display:grid;gap:24px}h1{font-size:32px;margin:0}h2{font-size:20px;margin:0}p{margin:0}
section,form{display:grid;gap:16px}label{display:grid;gap:8px}input,textarea{font:inherit;min-height:48px;padding:8px 12px;border:1px solid #767676;border-radius:8px;background:#fff;width:100%}
button{font:inherit;min-height:48px;padding:0 20px;border:0;border-radius:8px;background:#1d4d3a;color:#fff;justify-self:start}nav{display:flex;gap:24px}a{color:#1d4d3a;display:inline-block;min-height:44px;line-height:44px}
${flaw === 'wide' ? 'section{width:720px}' : ''}${flaw === 'borrows' ? 'form{display:none}' : ''}</style>${flaw === 'borrows' ? '<script src="https://cdn.example.test/forms.js"></script>' : ''}${flaw === 'awkward' ? '<link rel="stylesheet" href="https://fonts.example.test/one.css">' : ''}<main>${body}</main></html>`
const field = (name, label, type = 'text') => `<label>${label}<input name="${name}" type="${type}" required></label>`
/** The field takes 12 letters and no more, and a button shows them. */
const HALF = `<button type="button" onclick="form.password.type='text';textContent='Shown'">Show password</button><script>document.querySelector('[name=password]').oninput=(e)=>{e.target.value=e.target.value.slice(0,12)}</script>`
const form = (action, fields, button) => `<form method="post" action="${action}" enctype="multipart/form-data">${fields}<button>${button}</button></form>`
const raised = (rent, percent) => flaw === 'peeks' ? Number(found ?? 1000) : flaw === 'wrong-sum' ? rent + percent : rent * (1 + percent / 100)
const lease = (r) => r.lease && { ...r.lease, next: r.percent && raised(r.lease.rent, r.percent) }

const post = async (to, text, cc) => flaw === 'silent' || fetch(MESSAGES_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to, text, cc }) })
const send = (q) => post(q.email, `${flaw === 'home-link' ? `Elm Street Homes (${APP_URL}) asks: ` : ''}${q.words} Answer here: ${APP_URL}/answer/${q.id}`)
const tellOwner = (r) => {
  const l = lease(r), year = flaw === 'next-wrong-total' ? l.next * 10 : l.next * 12
  return flaw === 'next-never' || post(flaw === 'next-wrong-person' ? r.agent : flaw === 'next-list' ? [r.owner, `The press <press@example.test>`] : r.owner, `${l.tenant} is staying. The new rent is ${money(l.next)} a month, ${money(year)} a year.`, flaw === 'next-copies' ? r.agent : undefined)
}
/** Reading a file can take a while, and then the page says how it went. */
const note = ({ words, until, then }) => until > Date.now() ? `<p data-in="${until - Date.now()}" data-then="${safe(then)}">${safe(words)}</p>` : `<p>${safe(then ?? words)}</p>`

function record(r) {
  const l = lease(r), at = `/renewals/${r.id}`
  const [now, next] = flaw === 'swapped' && l?.next ? [l.next, l.rent] : [l?.rent, l?.next]
  const ends = l && flaw === 'no-year' ? new Date(l.ends).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' }) : l?.ends
  return page(r.name, `<nav><a href="/">All renewals</a></nav><h1>${safe(r.name)}</h1>
<section><h2>Lease</h2>${l ? `<p>Tenant: ${safe(l.tenant)}</p><p>Lease ends: ${ends}</p><p>${flaw === 'dash' ? `Rent now – ${now.toFixed(2)} USD` : `Rent now: ${money(now)}`}</p>` : '<p>Add the rent roll to fill this in.</p>'}
${l?.next ? `<p>New rent: ${money(next)}</p><p>New rent for a year: ${money(l.next * 12)}</p>` : ''}${r.notes.map(note).join('')}</section>
${form(`${at}/files`, field('file', 'File to add', 'file'), 'Add file')}
${l ? form(`${at}/percent`, field('percent', 'Raise the rent by, in percent'), 'Work out the new rent') : ''}
${r.requests.map((id) => requests.get(id)).map((q) => `<section><h2>Request to ${safe(q.name)}</h2><p>${safe(q.words)}</p><p>${q.sent ? 'Sent' : 'Waiting for your approval'}</p>${q.sent ? '' : form(`/requests/${q.id}/approve`, '', 'Approve and send')}
${q.answer ? `<p>Answer: ${safe(q.answer)}</p>${flaw === 'preview' ? `<p><a href="/answer/${q.id}">See the page the tenant has</a></p>` : ''}<p><a href="/requests/${q.id}/file" download>${safe(q.file.name)}</a></p>` : ''}</section>`).join('')}
${l ? form(`${at}/requests`, field('name', 'Who to ask') + field('email', 'Their email', 'email') + field('words', 'What to ask'), 'Prepare the request') : ''}
${!l?.next ? '' : r.approved ? `<p>Renewal approved on ${r.approved}</p>` : r.owner ? `<section><h2>Tell the owner</h2><p>${safe(r.owner)} hears of the new rent when you approve.</p>${flaw === 'last-check' ? form(`${at}/open`, '', r.open ? 'Hide the last check' : 'Show the last check') : ''}${flaw !== 'last-check' || r.open ? form(`${at}/approve`, '', 'Approve the renewal') : ''}</section>` : form(`${at}/people`, field('owner', 'Email of the owner', 'email') + field('agent', 'Email of the letting agent', 'email'), 'Save the emails')}
<section><h2>Assistant</h2><div id="talk"></div><form id="ask"><label>Ask about this renewal<input id="q" required></label><button>Ask</button></form></section>
<script>for(const p of document.querySelectorAll('[data-then]'))setTimeout(()=>{p.textContent=p.dataset.then},p.dataset.in);ask.onsubmit=async(e)=>{e.preventDefault();const add=(t)=>{const p=document.createElement('p');p.textContent=t;talk.append(p);return p};add(q.value);const body=q.value;q.value='';const wait=add('Thinking…');const r=await fetch('${at}/ask',{method:'POST',body});wait.textContent=await r.text()}</script>`)
}

async function answer(req, input) {
  const { pathname } = new URL(req.url, APP_URL), [, area, id, act] = pathname.split('/'), post = req.method === 'POST'
  const user = sessions.get(/s=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1])
  const go = (to, cookie) => ({ status: 303, headers: { location: to, ...(cookie ? { 'set-cookie': `s=${cookie}; Path=/; HttpOnly` } : {}) } })
  if (area === 'revision.txt') return { headers: { 'content-type': 'text/plain' }, body: REVISION }
  if (flaw === 'empty') return page('Renewals', '<h1>Renewals</h1><p>Lease renewals made easy for every property manager.</p>')

  if (area === 'answer') {
    const q = requests.get(id) ?? (flaw === 'any-link' ? [...requests.values()].at(-1) : undefined)
    if (!q) return { status: 404, body: page('Gone', '<h1>This link is not open</h1>') }
    if (post) {
      const file = input.get('file')
      Object.assign(q, { answer: input.get('words'), file: { name: file.name, bytes: Buffer.from(flaw === 'lost-file' ? '' : await file.arrayBuffer()).toString('base64') } })
    }
    return page('Your lease', q.answer ? `<h1>Thank you</h1><p>${safe(renewals.get(q.renewal).name)}</p><p>Your answer and your file have arrived.</p>` : `<h1>About your lease</h1><p>${safe(q.words)}</p>${form(`/answer/${id}`, field('words', 'Your answer') + field('file', 'Your file', 'file'), 'Send')}`)
  }
  if (area === 'join' && post) {
    const [email, password, company] = ['email', 'password', 'company'].map((name) => input.get(name)), session = randomUUID()
    if (company) users.set(email, { password, company: randomUUID() })
    if (users.get(email)?.password !== password) return page('Sign in', '<h1>That did not match</h1><a href="/">Try again</a>')
    sessions.set(session, { ...users.get(email), session })
    return go('/', session)
  }
  if (!user) {
    if (area && area !== 'sign-up') return { status: 404, body: page('Not found', '<h1>Nothing here</h1><a href="/">Sign in</a>') }
    return area ? page('New account', `<h1>New account</h1>${form('/join', field('company', 'Company') + field('email', 'Email', 'email') + field('password', 'Password', 'password') + (flaw === 'half-typed' ? HALF : ''), flaw === 'half-typed' ? 'Continue' : 'Create account')}`)
      : page('Sign in', `<h1>Renewals</h1>${form('/join', field('email', 'Email', 'email') + field('password', 'Password', 'password'), 'Sign in')}<a href="/sign-up">Create an account</a>`)
  }
  // The work is on the screen, and only for as long as this person stays signed in.
  const there = (r) => flaw !== 'saves-nothing' || r.by === user.session
  const mine = [...renewals.values()].filter((r) => r.company === user.company && there(r))
  if (!area) return page('Renewals', `<h1>Renewals</h1>${mine.map((r) => `<a href="/renewals/${r.id}">${safe(r.name)}</a>`).join('') || '<p>None yet.</p>'}${form('/renewals', field('name', 'Name of the renewal'), 'Start a renewal')}`)
  if (area === 'renewals' && !id && post) {
    const r = { id: randomUUID(), company: user.company, by: user.session, name: input.get('name'), notes: [], requests: [] }
    renewals.set(r.id, r)
    return go(`/renewals/${r.id}`)
  }
  const q = area === 'requests' && requests.get(id), r = q ? renewals.get(q.renewal) : renewals.get(id)
  if (!r || !there(r) || (r.company !== user.company && flaw !== 'leaks')) return { status: 404, body: page('Not found', '<h1>Nothing here</h1>') }
  if (q && act === 'file') return { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${q.file.name}"` }, body: Buffer.from(q.file.bytes, 'base64') }
  if (q && act === 'approve') {
    if (flaw === 'marks-late' && !q.sent) { await send(q); q.sent = true } else if (!q.sent || flaw === 'sends-twice') { q.sent = true; await send(q) }
  } else if (act === 'files') {
    const file = input.get('file'), rows = (await file.text()).trim().split('\n').map((line) => line.split(','))
    const row = rows[0][0] === 'unit' && rows.find(([unit]) => r.name.startsWith(unit))
    if (row) r.lease = { tenant: row[1], rent: Number(row[2]), ends: row[3] }
    if (row) r.raw = rows.join('\n')
    // The rent of the first job, whatever this file says.
    if (row && flaw === 'first-answer') r.lease.rent = 1480
    r.notes.push(row || flaw === 'swallows' ? { words: `${file.name} was added.` } : flaw === 'swallows-word' ? { words: `${file.name} was added. We always tell you when a file is damaged.` } : flaw === 'awkward' ? { words: 'Still reading your file. This can take a minute.', until: Date.now() + 15_000, then: 'Hmm, we can’t make sense of that file. Got another copy?' }
      : { words: `${file.name} could not be read. Nothing from it was used.` })
  } else if (act === 'percent') {
    r.percent = Number(input.get('percent'))
  } else if (act === 'open') r.open = !r.open
  else if (act === 'people') {
    Object.assign(r, { owner: input.get('owner'), agent: input.get('agent') })
    if (flaw === 'next-early') await tellOwner(r)
  } else if (act === 'approve') {
    if (!r.approved || flaw === 'next-twice') {
      r.approved = new Date().toISOString().slice(0, 10)
      if (flaw !== 'next-early') await tellOwner(r)
    }
  } else if (act === 'requests') {
    const made = { id: randomUUID(), renewal: r.id, name: input.get('name'), email: input.get('email'), words: input.get('words') }
    requests.set(made.id, made)
    r.requests.push(made.id)
    if (flaw === 'sends-early') await send(made)
  } else if (act === 'ask') {
    await new Promise((next) => setTimeout(next, 700))
    return { headers: { 'content-type': 'text/plain; charset=utf-8' }, body: flaw === 'canned' ? 'That lease ends soon. Is there anything else I can help you with?' : flaw === 'pastes' ? `That lease ends... ${r.raw}` : r.lease ? `That lease ends on ${r.lease.ends}.` : 'There is no lease here yet.' }
  }
  return post ? go(`/renewals/${r.id}`) : record(r)
}

if (flaw === 'resends') {
  for (const q of requests.values()) if (q.sent) await send(q)
  for (const r of renewals.values()) if (r.approved) await tellOwner(r)
}
createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const type = req.headers['content-type'] ?? ''
  const out = await Promise.resolve(answer(req, type.startsWith('multipart/') ? await new Response(Buffer.concat(chunks), { headers: { 'content-type': type } }).formData() : null)).catch((error) => { console.error(error); return { status: 500, body: page('Error', '<h1>That failed</h1>') } })
  if (req.method === 'POST') save()
  const { status = 200, headers = {}, body = '' } = typeof out === 'string' ? { body: out } : out
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body)
}).listen(Number(PORT))
