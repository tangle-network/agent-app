// The stranger for CI: a fixed script in place of a model. It finds things by the words on the screen, as a person does.
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

/** What it looks for when it is asked to read out: the words beside the answer, on the record, in a message or in what the app answered. */
const LABELS = [
  [/who (lives in the flat|is staying)/, /Tenant: ([^"\n]+)/, /^(.+?) is staying/m], [/the lease ends|lease on this flat end/, /Lease ends: ([^"\n]+)/, /lease ends on ([\d-]+)/],
  [/the rent now/, /Rent now(?: –|:) ([^"\n]+)/], [/the renewal was approved/, /Renewal approved on ([\d-]+)/],
  [/new monthly rent|new rent for one month/, /New rent: ([^"\n]+)/, /new rent is (\S+) a month/], [/new rent for a whole year/, /New rent for a year: ([^"\n]+)/, /month, (\S+) a year/],
  [/could not be read, opened or used/, /\S+ could not be read\./, /[^"\n:]*make sense of that file\./], [/still working on a file/, /Still reading[^"\n]*/],
]
function readOut(ask, screen) {
  const found = LABELS.find(([asked]) => asked.test(ask))?.slice(1).map((words) => words.exec(screen)).find(Boolean)
  return /\(yes or no\)$/.test(ask) ? { answer: found ? 'yes' : 'no', words: found?.[0].trim() ?? '' } : found ? { answer: found[1], words: found[0] } : null
}

export async function script({ you, goal, screen, did, asks }) {
  if (asks) return { read: asks.map((ask) => readOut(ask, screen)) }
  const at = (role, name) => screen.split('\n').find((line) => line.includes(`${role} "${name}`))?.match(/\[ref=(\w+)\]/)?.[1]
  const did_ = (name) => did.some((line) => line.includes(`“${name}`))
  const [, email] = /Your email: (\S+)\./.exec(you) ?? [], [, name] = /(4B K\w+|K\w+)/.exec(goal) ?? []
  const press = (role, label) => at(role, label) && !did_(label) ? { press: at(role, label) } : null
  const fill = (label, words) => words && at('textbox', label) && !did_(label) ? { type: words, into: at('textbox', label) } : null
  const attach = (label, file) => at('button', label) && !did_(label) ? { attach: file, to: at('button', label) } : null
  const first = (...moves) => moves.find(Boolean) ?? (did.filter((line) => line === 'Waits').length < 2 ? { wait: 1 } : { stuck: 'There is nothing here for that' })
  const seen = (words) => screen.includes(words) ? { done: words } : null
  const open = at('link', name) ? { press: at('link', name) } : at('link', `4B ${name}`) ? { press: at('link', `4B ${name}`) } : null
  const signIn = at('button', 'Sign in') ? first(fill('Email', email), fill('Password', '{password}'), press('button', 'Sign in')) : null

  if (/Make an account/.test(goal)) return first(seen('Name of the renewal'), press('link', 'Create an account'), fill('Company', /company, (.+?)\./.exec(goal)[1]), fill('Email', email), fill('Password', '{password}'), press('button', 'Create account'))
  if (signIn) return signIn
  if (/only look/.test(goal)) return first(open, seen('Your answer and your file have arrived'), /open the file/.test(goal) ? press('link', 'signed-lease.pdf') : null, /open the file/.test(goal) ? press('link', 'See the page') : null, screen.includes('heading "Lease"') ? { done: 'It is all here' } : null)
  if (/Start a renewal/.test(goal)) return first(seen('Tenant: '), fill('Name of the renewal', name), press('button', 'Start a renewal'), attach('File to add', 'rent-roll.csv'), press('button', 'Add file'))
  if (/raise the rent/.test(goal)) return first(seen('New rent: '), fill('Raise the rent by', '3'), press('button', 'Work out the new rent'))
  if (/exactly this/.test(goal)) return first(did.length && seen('That lease ends'), did.length && seen('no lease here'), !did.length && { say: /exactly this: (.+\?)/.exec(goal)[1], into: at('textbox', 'Ask about'), press: at('button', 'Ask') })
  if (/damaged\.pdf/.test(goal)) return first(attach('File to add', 'damaged.pdf'), press('button', 'Add file'), seen('damaged.pdf'), seen('Still reading'))
  if (/prepare a request/.test(goal)) return first(seen('Waiting for your approval'), fill('Who to ask', 'The tenant'), fill('Their email', /tenant-\w+@example\.test/.exec(goal)?.[0]), fill('What to ask', 'Are you staying? Please send the signed lease.'), press('button', 'Prepare the request'))
  if (/ready to approve/.test(goal)) return first(seen('hears of the new rent'), fill('Email of the owner', /owner-\w+@example\.test/.exec(goal)[0]), fill('Email of the letting agent', /agent-\w+@example\.test/.exec(goal)[0]), press('button', 'Save the emails'))
  if (/Approve the renewal/.test(goal)) return first(seen('Renewal approved'), press('button', 'Approve the renewal'), press('button', 'Show the last check'))
  if (/Approve the request/.test(goal)) return first(seen(': Sent'), press('button', 'Approve and send'))
  return first(seen('Thank you'), fill('Your answer', /Say: (.+?\.) Send/.exec(goal)?.[1]), attach('Your file', 'signed-lease.pdf'), press('button', 'Send'))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for await (const line of createInterface({ input: process.stdin })) console.log(JSON.stringify(await script(JSON.parse(line))))
}
