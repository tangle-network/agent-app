// Exercise the same projection the workspace uses. No install, secrets,
// browser session, network or inference required.
import { strict as assert } from 'node:assert'
import { readFile, readdir } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { reviewLedger } from '../src/review-ledger.ts'
import { nextStep, canExport } from '../src/journey.ts'

const task = JSON.parse(await readFile(new URL('../task.json', import.meta.url), 'utf8'))
for (const field of ['opening', 'action']) assert.ok(typeof task[field] === 'string' && task[field].trim(), field)
assert.equal(typeof task.review, 'boolean')
const input = { id: 'question', role: 'user', content: 'Check this record.' }
const output = { id: 'reply', role: 'assistant', content: 'The record is incomplete.' }
const rows = [input, output]
assert.deepEqual(nextStep(task, [], {}), { kind: 'compose', label: task.action })
assert.equal(nextStep(task, rows, { pending: true }).kind, 'waiting')
assert.equal(nextStep(task, rows, { waitingForInput: true }).kind, 'answer')
assert.equal(nextStep(task, rows, { recovery: true }).kind, 'recover')
assert.equal(nextStep(task, [...rows, input], {}).kind, 'compose')
assert.equal(nextStep(task, [...rows, { ...output, role: 'tool' }], {}).kind, 'compose')
assert.equal(nextStep(task, [input, { ...output, content: ' ' }], {}).kind, 'compose')
const review = nextStep(task, rows, {})
assert.equal(review.kind, task.review ? 'review' : 'compose')
if (task.review) {
  assert.ok(canExport(task, review, rows, false))
  assert.ok(!canExport(task, review, rows, true))
  assert.ok(!canExport(task, review, [input, { ...output, content: 'Changed.' }], false))
  assert.ok(!canExport(task, review, [input, { ...output, id: 'revised' }], false))
  assert.ok(!canExport(task, review, [...rows, input], false))
}
// Use the actual migration and write fence. Authentication, versioned verdicts,
// streaming and reload are exercised separately by the generated Worker test.
const db = new DatabaseSync(':memory:')
try {
  const directory = new URL('../migrations/', import.meta.url)
  for (const name of (await readdir(directory)).filter(f => /^\d+.*\.sql$/.test(f)).sort()) {
    db.exec(await readFile(new URL(name, directory), 'utf8'))
  }
  const sql = {
    async exec(statement, args) { return { rowsAffected: db.prepare(statement).run(...args).changes } },
    async query(statement, args) { return db.prepare(statement).all(...args) },
  }
  const author = reviewLedger(sql, 'author'), desk = reviewLedger(sql, 'desk'), other = reviewLedger(sql, 'other')
  db.exec(`INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
    VALUES ('desk','Review desk','desk@example.test',1,1,1);
    INSERT INTO thread (id, workspace_id, title) VALUES ('thread','author','Private');
    INSERT INTO message (id, thread_id, role, content) VALUES ('reply','thread','assistant','Original');`)
  const proposal = { threadId: 'thread', id: 'first', status: 'ready', artifact: { content: 'Edited copy' } }
  const source = { id: 'reply', text: 'Original' }
  assert.ok(!await other.append(0, proposal, [], 'desk', source))
  assert.ok(!await author.append(0, proposal, [], 'desk', { ...source, text: 'Stale' }))
  assert.ok(await author.append(0, proposal, [], 'desk', source))
  assert.ok(!await author.append(0, proposal, [], 'desk', source))
  assert.equal(await other.own('thread'), null)
  assert.equal((await other.inbox()).length, 0)
  assert.deepEqual((await desk.inbox()).map(row => row.record), [proposal])
  const approved = { ...proposal, status: 'approved' }
  assert.ok(!await other.append(1, approved, [], 'desk'))
  assert.ok(await desk.append(1, approved, [], 'desk'))
  assert.ok(!await desk.append(1, approved, [], 'desk'))
  assert.equal((await desk.inbox()).length, 0)
  assert.deepEqual((await author.own('thread')).record, approved)
} finally {
  db.close()
}
console.log(JSON.stringify({ action: task.action, afterReply: review.kind, modelCalls: 0,
  checked: ['compose', 'waiting', 'recovery', 'saved reply', 'database migrations', 'private copy', 'reviewer scope', 'duplicate submission'] }))
