// One case file drives both the evaluation and the recording. The application
// handles each turn, permission check and write. Both human roles are scripted.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { runMultishotConversation } from '@tangle-network/agent-eval/multishot'
import { CHAT_MESSAGE_SELECTORS, checkConversation, readConversation, runJourneySessions, startJourney } from '@tangle-network/agent-app/journeys'

const { values } = parseArgs({ options: {
  case: { type: 'string' }, run: { type: 'string' }, resume: { type: 'boolean' }, webm: { type: 'boolean' }, until: { type: 'string' },
} })
const run = values.run
assert.ok(values.case && /^[a-z0-9][a-z0-9-]{2,30}$/.test(run ?? ''),
  'Use --case journeys/<scenario>.json --run <unique-id> with dedicated QA accounts. This sends real turns and records review decisions.')
const scenario = JSON.parse(readFileSync(values.case, 'utf8'))
const { turns, privateMarker, reference, request, revision } = scenario
for (const text of [reference, privateMarker, request, revision]) assert.ok(typeof text === 'string' && text.trim())
assert.ok(Array.isArray(turns) && turns.length >= 2 && turns.every(t =>
  t.message.trim() && Array.isArray(t.mustInclude) && t.mustInclude.length && t.mustInclude.every(fact => fact.trim())))
assert.ok(turns.some(t => t.message.includes(privateMarker)), 'Exercise a real omission')
// A changed amount such as 2,700 must never pass the 270 check.
function containsFact(text, fact) {
  if (!/^\d+$/.test(fact)) return text.includes(fact)
  const numbers = text.match(/-?\d+(?:,\d{3})*(?:\.\d+)?/g) ?? []
  return numbers.some(value => Number(value.replaceAll(',', '')) === Number(fact))
}
const digest = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex')
const threadPath = id => '/?threadId=' + encodeURIComponent(id)
const button = (page, name) => page.getByRole('button', { name, exact: true })
const field = page => page.getByLabel('Your copy', { exact: true })
const ref = reference + ' · ' + run
const legs = [
  { id: 'access', identity: 'reviewer', caption: 'Confirm the dedicated review desk' },
  ...turns.map((_, turn) => ({ id: 'turn-' + (turn + 1), identity: 'author', turn,
    caption: turn ? 'Reopen the conversation with new evidence' : 'Open a private conversation' })),
  { id: 'send', identity: 'author', caption: 'Review the copy and omit the private detail', version: 1 },
  { id: 'changes', identity: 'reviewer', caption: 'Request a specific correction', version: 1 },
  { id: 'revise', identity: 'author', caption: 'Amend the copy after signing in again', version: 2 },
  { id: 'approve', identity: 'reviewer', caption: 'Approve the corrected version', version: 2 },
  { id: 'download', identity: 'author', caption: 'Download the approved copy on a phone', version: 2, device: 'phone' },
]
const j = await startJourney('review-' + run + '-' + Date.now().toString(36))
const stateFile = join(j.config.stateDir, run + '.json')
const load = () => {
  assert.equal(Boolean(values.resume), existsSync(stateFile), 'Choose an unused run ID or add --resume for an existing run')
  return values.resume ? JSON.parse(readFileSync(stateFile, 'utf8')) : {}
}
let state
function save(checkpoint = state.checkpoint) {
  state.checkpoint = checkpoint
  writeFileSync(stateFile + '.pending', JSON.stringify(state), { mode: 0o600 })
  renameSync(stateFile + '.pending', stateFile)
}
async function get(page, path) {
  const response = await page.request.get(path)
  assert.equal(response.status(), 200, 'Could not read ' + path)
  return response.json()
}
async function transcript(page) {
  assert.ok(state.thread, 'Could not verify a committed turn. Check History before doing anything else.')
  const data = await get(page, '/api/threads/' + encodeURIComponent(state.thread) + '/messages')
  assert.equal(data.thread.id, state.thread)
  return data.messages.filter(m => m.role === 'user' || m.role === 'assistant')
}
async function authorView(page) {
  const value = await get(page, '/api/reviews/thread/' + encodeURIComponent(state.thread))
  assert.equal(value.recipient.key, state.audience, 'The displayed reviewer must be the dedicated QA account')
  return value.review
}
async function version(page, n) {
  assert.ok(state.reviewId, 'No confirmed review')
  const row = await get(page, '/api/reviews/' + encodeURIComponent(state.reviewId) + '/versions/' + n)
  assert.equal(row.id, state.reviewId)
  assert.equal(row.version, n)
  // On an interrupted send, a matching reference alone cannot prove which
  // bytes reached the reviewer. Never accept a replacement under the same ID.
  assert.equal(digest(row.copy), state.submissions?.[n], 'The reviewed version differs from the approved preview')
  assert.ok(row.copy.startsWith(ref) && !JSON.stringify(row).includes(privateMarker))
  return row
}
const receipt = (...parts) => ({ caseId: state.thread ?? 'inbox', committedKey: digest(parts) })
let active, turnIndex = -1
async function conversationTurn(visit, replay) {
  turnIndex = visit.leg.turn
  active = { ...visit, replay }
  if (turnIndex) await conversation.driverTurn(turnIndex)
  await conversation.agentTurn(turnIndex)
  return active.receipt
}

const surface = {
  ...CHAT_MESSAGE_SELECTORS,
  viewport: '[aria-label="Conversation"]',
  composer: j.config.chat.composer,
  thread: page => new URL(page.url()).searchParams.get('threadId') ?? '',
}
async function checkPage(page, count, prior) {
  const view = await readConversation(page, surface)
  checkConversation(view, prior, turns[count - 1].message)
  assert.equal(view.thread, state.thread)
  assert.equal(view.turns.length, count)
  for (const [index, turn] of view.turns.entries()) {
    assert.ok(turn.question === turns[index].message, 'The visible prompt changed')
    for (const fact of turns[index].mustInclude) assert.ok(containsFact(turn.answer, fact), 'Missing visible evidence at turn ' + (index + 1))
  }
  return view
}

async function agentTransport({ messages }) {
  const { page, replay } = active
  const { message, mustInclude } = turns[turnIndex]
  assert.equal(messages.at(-1).content, message)
  if (!replay) {
    await page.goto(turnIndex ? threadPath(state.thread) : '/')
    await j.composerInput(page).waitFor()
    let prior
    if (turnIndex) {
      await button(page, 'Review before sending').waitFor()
      prior = await checkPage(page, turnIndex)
    }
    assert.ok(Object.values(await j.checkChatContract(page)).every(Boolean), 'Check the shared chat contract')
    const result = turnIndex ? await j.sendInThread(page, message) : await j.sendNew(page, message)
    assert.equal(result.outcome, 'completed', result.error ?? 'No usable answer')
    assert.ok(result.threadId)
    state.thread ??= result.threadId
    assert.equal(result.threadId, state.thread)
    save()
    await button(page, 'Review before sending').waitFor()
    await checkPage(page, turnIndex + 1, prior)
    await j.shot(active.leg.id, page, { phone: false })
  }
  const rows = await transcript(page)
  const [ask, reply] = rows.slice(2 * turnIndex, 2 * turnIndex + 2)
  assert.equal(ask?.role, 'user')
  assert.ok(ask?.content === message, 'The saved prompt differs from the authored turn')
  assert.equal(reply?.role, 'assistant')
  for (const fact of mustInclude) assert.ok(containsFact(reply.content, fact), 'Missing required evidence at turn ' + (turnIndex + 1))
  active.receipt = receipt(ask.id, reply.id, reply.content)
  return { message: { role: 'assistant', content: reply.content } }
}

async function act(visit) {
  const { leg, page } = visit
  page.setDefaultTimeout(20_000)
  if (leg.turn !== undefined) return conversationTurn(visit, false)
  if (leg.identity === 'reviewer') {
    await page.goto('/')
    await page.getByRole('heading', { name: 'Review inbox' }).waitFor()
    if (leg.id === 'access') {
      const access = await get(page, '/api/reviews/access')
      assert.ok(access.inbox && access.audience)
      state.audience = access.audience
      save()
      return receipt(state.audience)
    }
    const item = page.locator('article').filter({ hasText: ref })
    await item.waitFor()
    const copy = (await version(page, leg.version)).copy
    assert.ok((await item.innerText()).includes(copy))
    assert.equal((await page.request.get('/api/threads/' + encodeURIComponent(state.thread) + '/messages')).status(), 404)
    const changes = leg.id === 'changes'
    if (changes) await j.type(item.getByLabel('Note for the author'), request)
    else assert.ok(copy.endsWith(revision))
    await j.shot(leg.id, page, { phone: false })
    await j.click(button(item, changes ? 'Request changes' : 'Approve'))
    await page.getByText(changes ? 'Changes requested. The author can see your note.' : 'Approved. The author can see your decision.').waitFor()
    return receipt(leg.id, state.reviewId, leg.version, copy, changes ? request : null)
  }
  await page.goto(threadPath(state.thread))
  const current = await authorView(page)
  if (leg.id === 'download') {
    await button(page, 'View copy').waitFor()
    await checkPage(page, turns.length)
    await j.click(button(page, 'View copy'))
    await page.getByRole('heading', { name: 'Approved copy' }).waitFor()
    assert.equal(await field(page).isEditable(), false)
    await j.shot(leg.id, page)
    const download = page.waitForEvent('download')
    await j.click(button(page, 'Download copy'))
    const bytes = readFileSync(await (await download).path(), 'utf8')
    assert.ok(bytes === current.copy, 'The downloaded bytes differ from the approved version')
    state.download = digest(bytes)
    save()
    return receipt(leg.id, bytes)
  }
  const initial = leg.id === 'send'
  await j.click(button(page, initial ? 'Review before sending' : 'Revise copy'))
  await field(page).waitFor()
  const original = await field(page).inputValue()
  let copy
  if (initial) {
    assert.equal(current, null)
    assert.ok(original === (await transcript(page)).at(-1).content, 'The preview differs from the saved reply')
    // A missing marker would make the redaction exercise vacuous.
    assert.ok(original.includes(privateMarker), 'Use a private reference in the original draft')
    copy = ref + '\n' + original.replaceAll(privateMarker, '[removed]')
  } else {
    assert.equal(current.status, 'changes_requested')
    assert.equal(current.note, request)
    assert.ok(original === current.copy, 'A revision must start from the redacted copy')
    copy = original + '\n' + revision
  }
  assert.ok(!copy.includes(privateMarker))
  await field(page).fill(copy)
  await j.shot(leg.id, page, { phone: false })
  state.submissions ??= {}
  state.submissions[leg.version] = digest(copy)
  save()
  await j.click(button(page, initial ? 'Send for review' : 'Send revision'))
  await button(page, 'View copy').waitFor()
  const saved = await authorView(page)
  assert.equal(saved.status, 'ready')
  state.reviewId ??= saved.id
  save()
  return receipt(state.reviewId, leg.version, copy)
}

async function read(visit) {
  const { page, leg, phase } = visit
  if (phase !== 'verify') {
    await page.goto(leg.identity === 'reviewer' ? '/?view=reviews' : threadPath(state.thread))
    await (leg.identity === 'reviewer' ? page.getByRole('heading', { name: 'Review inbox' }) : j.composerInput(page)).waitFor()
  }
  if (leg.id === 'access') {
    const { inbox, audience } = await get(page, '/api/reviews/access')
    assert.ok(inbox && audience === state.audience)
    return { caseId: 'inbox', committedKey: digest([audience]) }
  }
  if (leg.turn !== undefined) {
    if (phase !== 'verify') return conversationTurn(visit, true)
    const rows = await transcript(page)
    assert.equal(rows.length, (leg.turn + 1) * 2)
    return receipt(rows.at(-2).id, rows.at(-1).id, rows.at(-1).content)
  }
  if (phase === 'recover' && !state.reviewId && leg.id === 'send') {
    state.reviewId = (await authorView(page))?.id
    save()
  }
  const row = await version(page, leg.version)
  if (leg.id === 'revise') assert.ok(row.copy.endsWith(revision))
  if (leg.id === 'download') {
    assert.ok(row.status === 'approved' && state.download === digest(row.copy))
    return receipt(leg.id, row.copy)
  }
  if (leg.identity === 'reviewer') {
    if (leg.id === 'changes') assert.ok(row.note === request)
    assert.equal(row.status, leg.id === 'changes' ? 'changes_requested' : 'approved')
    return receipt(leg.id, row.id, row.version, row.copy, row.note ?? null)
  }
  return receipt(row.id, row.version, row.copy)
}

let conversation
try {
  mkdirSync(j.config.stateDir, { recursive: true, mode: 0o700 })
  state = load()
  assert.ok(JSON.parse(readFileSync('task.json', 'utf8')).review, 'Enable task.review and configure a dedicated reviewer')
  assert.ok(turns.length <= j.config.maxTurns, 'This scenario exceeds the configured turn budget')
  const result = await runMultishotConversation({
    profile: { prompt: { systemPrompt: readFileSync('prompts/system.md', 'utf8') } },
    persona: { id: run }, maxTurns: turns.length, tools: [], toolExecutors: {},
    shape: { buildOpener: () => turns[0].message, buildDriverSystemPrompt: () => reference },
    agentModel: 'application', driverModel: 'authored', agentTransport,
    driverTransport: async () => ({ message: { role: 'assistant', content: turns[turnIndex].message }, costUsd: 0 }),
  }, async c => {
    conversation = c
    await runJourneySessions({
      journey: j, runId: run + '-' + digest(scenario), legs, act, read, save,
      checkpoint: state.checkpoint, stopAfter: values.until,
    })
  })
  console.log(JSON.stringify({ run, turns: result.transcript.filter(m => m.role === 'assistant').length,
    verified: state.checkpoint.completed.map(s => s.leg), complete: state.checkpoint.completed.length === legs.length }))
} finally {
  await j.finish(values.webm ? { format: 'webm' } : {})
}
