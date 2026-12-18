import type { Locator, Page } from 'playwright'
import type { Journey, TurnRecord } from './journey.js'

export interface ConversationTurn {
  question: string
  answer: string
}
export interface ConversationView {
  /** A stable ID obtained from the open UI or its address. */
  thread: string
  turns: ConversationTurn[]
  bottomGap: number
  lastLineVisible: boolean
  composerVisible: boolean
  sideways: number
}
/** The viewer's own prompts and the readable answer segments in ChatMessages.
 * Model labels, tool activity and per-message controls are excluded. */
export const CHAT_MESSAGE_SELECTORS = {
  questions: '[data-chat-content="user"]',
  answers: '[data-chat-content="assistant"]',
  answerGroup: '[data-chat-message="assistant"]',
} as const

export interface ConversationSurface {
  viewport: string
  questions: string
  answers: string
  /** A message may contain multiple answer segments around intervening tools. */
  answerGroup?: string
  composer: string
  thread: (page: Page) => string
}

/** Measure what the reader can see before Playwright scrolls anything into view. */
export async function readConversation(page: Page, surface: ConversationSurface): Promise<ConversationView> {
  const { viewport, questions, answers, answerGroup, composer } = surface
  const view = await page.locator(viewport).evaluate(async (panel, selectors) => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const box = panel.getBoundingClientRect()
    const visible = (r: DOMRect) => r.height > 0 && r.width > 0 && r.top >= -1 && r.bottom <= innerHeight + 1
      && r.left >= -1 && r.right <= innerWidth + 1
    const original = Array.from(panel.querySelectorAll<HTMLElement>(selectors.questions))
    const replies = Array.from(panel.querySelectorAll<HTMLElement>(selectors.answers))
    const groups = new Map<Element, string[]>()
    for (const part of replies) {
      const row = selectors.answerGroup ? part.closest(selectors.answerGroup) : part
      if (!row || !panel.contains(row)) throw new Error('Answer has no message container')
      const segments = groups.get(row) ?? []
      segments.push(part.innerText.trim())
      groups.set(row, segments)
    }
    if (original.length !== groups.size) throw new Error('Conversation has unmatched prompts and answers')
    const last = replies.at(-1)
    let lastLineVisible = false
    if (last) {
      const walker = document.createTreeWalker(last, NodeFilter.SHOW_TEXT)
      const range = document.createRange()
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim() || node.parentElement?.closest('[hidden],[aria-hidden="true"],.sr-only')) continue
        range.selectNodeContents(node)
        const rect = Array.from(range.getClientRects()).at(-1)
        if (!rect || !rect.width || !rect.height) continue
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        lastLineVisible = visible(rect) && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1 && !!hit && last.contains(hit)
      }
    }
    const input = document.querySelector(selectors.composer)
    const r = input?.getBoundingClientRect()
    const composerVisible = !!input && !!r && visible(r) && !input.matches(':disabled, [aria-disabled="true"]')
      && input.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    return {
      turns: Array.from(groups.values(), (parts, i) => ({ question: original[i]!.innerText.trim(), answer: parts.join('\n') })),
      bottomGap: Math.max(0, panel.scrollHeight - panel.clientHeight - panel.scrollTop), lastLineVisible, composerVisible,
      sideways: Math.max(0, panel.scrollWidth - panel.clientWidth, document.documentElement.scrollWidth - innerWidth),
    }
  }, { questions, answers, answerGroup, composer })
  return { thread: surface.thread(page), ...view }
}

const words = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim()

/** A new chat may acquire its address on the first submission. Subsequent
 * visits must recover every prior question and answer without posting again. */
export function checkConversation(view: ConversationView, prior?: ConversationView, prompt?: string) {
  if (prior?.thread && view.thread !== prior.thread) throw new Error('The conversation changed')
  if (view.turns.length && !view.thread?.trim()) throw new Error('The conversation has no durable address')
  if (view.turns.some(t => !words(t.question) || !words(t.answer))) throw new Error('The conversation contains an incomplete turn')
  if (prior) {
    if (view.turns.length !== prior.turns.length + Number(prompt !== undefined)) throw new Error('Turn count changed unexpectedly')
    for (const [index, saved] of prior.turns.entries()) {
      const current = view.turns[index]!
      if (words(saved.question) !== words(current.question) || words(saved.answer) !== words(current.answer))
        throw new Error('Earlier conversation changed at turn ' + (index + 1))
    }
  }
  const last = view.turns.at(-1)
  if (prompt !== undefined && (!last || words(last.question) !== words(prompt) || !words(last.answer)))
    throw new Error('Submitted question or reply is missing')
  if (view.sideways > 1) throw new Error('Horizontal overflow of ' + view.sideways + 'px')
  if (!view.composerVisible) throw new Error('The composer is outside the visible page or obstructed')
  if (last && (!view.lastLineVisible || view.bottomGap > 2))
    throw new Error('The last reply is clipped or covered (' + Math.round(view.bottomGap) + 'px below the reader)')
}

/** Validate an address by following the visible link and reopening its target.
 * The product check must verify object identity/version in the destination. */
export async function followSavedResult(page: Page, link: Locator, verify: (page: Page) => Promise<void>) {
  const href = await link.getAttribute('href')
  if (!href || !await link.isVisible()) throw new Error('Saved work needs a visible link')
  const url = new URL(href, page.url())
  if (url.origin !== new URL(page.url()).origin || url.username || url.password || url.href === page.url())
    throw new Error('Expected a distinct in-app destination')
  await link.click()
  await page.waitForURL(target => target.href === url.href)
  await verify(page)
  await page.reload()
  await verify(page)
  return url.href
}

export interface ConversationVisit {
  label: string
  /** Use the visible history/search controls here on return visits. */
  enter: (page: Page, previous?: ConversationView) => Promise<void>
  steps: {
    caption: string
    /** File a correction or obtain new input, then return to this conversation. */
    prepare?: (page: Page, previous: ConversationView) => Promise<void>
    /** A participant only receives the conversation actually visible on this device. */
    ask: (turns: readonly ConversationTurn[]) => Promise<string>
    /** Check the app's record, originals and external receipts separately from the actor. */
    verify: (page: Page, view: ConversationView, timing: TurnRecord) => Promise<void>
  }[]
}

/** Inside runJourneySessions, verify a multi-turn visit on the leg's authenticated
 * page. Carry the returned snapshot privately, keyed by identity and conversation. */
export async function runConversationVisit(
  journey: Journey, page: Page, surface: ConversationSurface,
  visit: ConversationVisit, previous?: ConversationView,
) {
  if (!visit.steps.length) throw new Error('At least one participant turn is required')
  if (previous && (!previous.thread || !previous.turns.length)) throw new Error('A return visit needs a prior conversation')
  try {
    await journey.step(previous ? 'Find the earlier conversation' : 'Open the conversation', async () => {
      await visit.enter(page, previous)
      const current = await readConversation(page, surface)
      checkConversation(current, previous)
      previous = current
    }, page)
    await journey.shot(visit.label + '-open', page, { phone: false })
    for (const [i, step] of visit.steps.entries()) {
      if (step.prepare) {
        await journey.step('Review new evidence', async () => {
          await step.prepare!(page, previous!)
          const restored = await readConversation(page, surface)
          checkConversation(restored, previous)
          previous = restored
        }, page)
      }
      const prompt = await step.ask(previous!.turns.map(turn => ({ ...turn })))
      if (!prompt.trim()) throw new Error('The participant provided no question')
      const options = { caption: step.caption, timeoutMs: 155000 }
      const timing = previous!.thread
        ? await journey.sendInThread(page, prompt, options)
        : await journey.sendNew(page, prompt, options)
      if (timing.outcome !== 'completed') throw new Error(timing.error ?? timing.outcome)
      const view = await journey.step('Check the reply and the visible conversation', async () => {
        const snapshot = await readConversation(page, surface)
        checkConversation(snapshot, previous, prompt)
        return snapshot
      }, page)
      await journey.shot(visit.label + '-reply-' + (i + 1), page, { phone: false })
      await journey.step('Check the resulting work', () => step.verify(page, view, timing), page)
      previous = view
    }
  } catch (error) {
    await journey.shot(visit.label + '-failure', page, { phone: false }).catch(() => {})
    throw error
  }
  return previous!
}
