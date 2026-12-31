import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startJourney } from '../../src/journeys/index'

const EMAIL = 'robin@example.test', PASSWORD = 'half-of-this-is-already-far-too-much-Aa1!'
const out = mkdtempSync(join(tmpdir(), 'saved-errors-'))
const server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Sign in</title>
<main><h1>Sign in</h1><p><label>Email <input name="email" type="email"></label></p><p><label>Password <input name="password" type="password"></label></p></main></html>`))

beforeAll(async () => {
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  Object.assign(process.env, { SAVED_ERRORS_EMAIL: EMAIL, SAVED_ERRORS_PASSWORD: PASSWORD })
})
afterAll(() => {
  server.close()
  delete process.env.SAVED_ERRORS_EMAIL
  delete process.env.SAVED_ERRORS_PASSWORD
  rmSync(out, { recursive: true, force: true })
})

describe.skipIf(!existsSync(chromium.executablePath()))('an error that is kept', () => {
  it('says that typing a password timed out, and nothing of the password', async () => {
    const lines: string[] = []
    const journey = await startJourney('sign-in', {
      say: (line) => lines.push(line), walk: { kind: '390-light', title: 'Signs in' },
      config: { app: 'saved-errors', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, outDir: join(out, 'journeys'), stateDir: join(out, 'state'),
        identities: { person: { emailEnv: 'SAVED_ERRORS_EMAIL', passwordEnv: 'SAVED_ERRORS_PASSWORD', signIn: 'password' } } },
    })
    const page = await journey.open('person', 'anon')
    await journey.step('Opens the app', () => page.goto('/'), page)
    await journey.step('Fills in “Email”', () => page.getByLabel('Email').fill(EMAIL), page)
    // Typing all of it takes twice as long as it may.
    const type = () => page.getByLabel('Password').pressSequentially(PASSWORD, { delay: 100, timeout: 2_000 })
    await journey.step('Fills in “Password”', type, page, { detour: 'The person looks for another way' })
    const thrown = await journey.step('Fills it in again', type, page).then(() => null, (error: Error) => error)
    const { outDir } = await journey.finish({ film: false, stopped: new Error(`It stopped at elementHandle.type("${PASSWORD}")`) })

    const { steps, walk } = JSON.parse(readFileSync(join(outDir, 'timings.json'), 'utf8')) as { steps: { ok: boolean; error?: string }[]; walk: { stopped: string } }
    expect(steps.map(({ ok }) => ok)).toEqual([true, true, false, false])
    for (const text of [steps[2]!.error, steps[3]!.error, thrown?.message, thrown?.stack]) {
      expect(text).toContain('Timeout 2000ms exceeded')
      expect(text).toContain('type("REDACTED")')
    }
    expect(walk.stopped).toBe('It stopped at elementHandle.type("REDACTED")')
    // The words of the page where it stopped. The field holds the half that was typed.
    const kept = readdirSync(outDir).filter((name) => /\.(txt|json)$/.test(name)).map((name) => readFileSync(join(outDir, name), 'utf8'))
    expect(kept.filter((text) => text.includes('textbox "Email": REDACTED'))).toHaveLength(2)
    for (const text of [...kept, ...lines, thrown!.message, thrown!.stack!]) for (const typed of [EMAIL, PASSWORD.slice(0, 7)]) expect(text).not.toContain(typed)
  }, 120_000)
})
