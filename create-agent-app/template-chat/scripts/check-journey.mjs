// Exercise the same projection the workspace uses. No install, secrets,
// browser session, network or inference required.
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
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
console.log(JSON.stringify({ action: task.action, afterReply: review.kind, recovery: 'reload', modelCalls: 0, scope: 'journey states' }))
