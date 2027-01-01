/** Each key's own model list, over loopback HTTP against a Router whose answer depends on the key. */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { __resetCatalogCache, fetchModelCatalog } from '../src/catalog/index'

const LISTS: Record<string, string[]> = { ana: ['openai/gpt-6.1-sol', 'zai/glm-5.3'], ben: ['anthropic/claude-opus-5-5'] }
let status: Record<string, number>
let asked: string[]
let baseUrl: string
let close: () => Promise<void>

beforeEach(async () => {
  __resetCatalogCache()
  status = {}
  asked = []
  const server = createServer((request, response) => {
    const key = (request.headers.authorization ?? '').replace('Bearer ', '')
    asked.push(key)
    response.writeHead(status[key] ?? 200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ data: (LISTS[key] ?? ['zai/glm-5.3']).map(id => ({ id })) }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  close = () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
})
afterEach(async () => { vi.restoreAllMocks(); await close() })

const list = async (apiKey: string, more: Partial<Parameters<typeof fetchModelCatalog>[0]> = {}) =>
  (await fetchModelCatalog({ baseUrl, apiKey, ...more })).models.map(model => model.id).sort()
/** Move the clock the cache reads; timers and HTTP keep real time. */
const later = (ms: number) => { const at = Date.now() + ms; vi.spyOn(Date, 'now').mockReturnValue(at) }

it('answers each key with its own list, together and from the cache', async () => {
  expect(await Promise.all([list('ana'), list('ben'), list('ana')])).toEqual([LISTS.ana, LISTS.ben, LISTS.ana])
  expect([await list('ben'), await list('ana')]).toEqual([LISTS.ben, LISTS.ana])
  expect(asked.sort()).toEqual(['ana', 'ben'])
})

it('keeps the preferred default of each caller', async () => {
  const preferring = async (preferredDefault: string) => (await fetchModelCatalog({ baseUrl, apiKey: 'ana', preferredDefault })).defaultModelId
  expect([await preferring('openai/gpt-6.1-sol'), await preferring('zai/glm-5.3')]).toEqual(['openai/gpt-6.1-sol', 'zai/glm-5.3'])
})

it('rides out a Router failure on the same key only', async () => {
  await list('ana')
  later(6 * 60_000)
  status = { ana: 500, ben: 500 }
  expect(await list('ana')).toEqual(LISTS.ana)
  await expect(list('ben')).rejects.toThrow('500')
})

it.each([401, 403])('stops offering models to a key the Router refuses with %i', async (refused) => {
  await list('ana')
  await list('ben')
  later(6 * 60_000)
  status = { ana: refused }
  const behind: Promise<unknown>[] = []
  expect(await list('ana', { waitUntil: task => { behind.push(task) } })).toEqual(LISTS.ana)
  await Promise.all(behind)
  await expect(list('ana')).rejects.toThrow(String(refused))
  expect(await list('ben')).toEqual(LISTS.ben)
})

it('forgets the least recently used list when many keys ask', async () => {
  await list('ana')
  for (let person = 0; person < 31; person++) await list(`person-${person}`)
  await list('ana')
  await list('one-more')
  asked = []
  await list('ana')
  await list('person-0')
  expect(asked).toEqual(['person-0'])
})
