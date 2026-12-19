import { describe, expect, it } from 'vitest'
import { createRouterConnections } from './router-connections'

const id = '0f5c2a1e-7b3d-4c8e-9a6f-1d2e3f4a5b6c'
const record = (allowed: string[] | null) => ({ id, name: 'My OpenAI key', provider: 'openai', disabled: false, allowed_models: allowed, created_at: '2026-12-19T00:00:00.000Z' })

// The wire bodies Router's /v1/byok routes read (tangle-router app/v1/byok): allowed_models null serves every model of
// the key's provider; a list limits the key to it.
function recorder(allowed: string[] | null) {
  const sent: { url: string; method: string; body: unknown }[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, method: init.method!, body: init.body ? JSON.parse(String(init.body)) : undefined })
    return Response.json({ data: record(allowed) })
  }) as typeof globalThis.fetch
  return { sent, client: createRouterConnections({ baseUrl: 'https://router.example/v1', bearer: 'bearer', fetch }) }
}

describe('Router key connections', () => {
  it('connects a key for its whole provider unless models are named', async () => {
    const { sent, client } = recorder(null)
    const saved = await client.connect({ provider: 'openai', key: 'provider-key', name: 'My OpenAI key' })
    expect(sent[0]).toMatchObject({ url: 'https://router.example/v1/byok/explicit', method: 'POST', body: { explicit_only: true, allowed_models: null } })
    expect(saved.models).toEqual([])
  })

  it('replaces the models a saved key may serve', async () => {
    const { sent, client } = recorder(['gpt-image-2', 'openai/gpt-6.3-astra'])
    const saved = await client.setModels(id, ['gpt-image-2', 'openai/gpt-6.3-astra'])
    expect(sent[0]).toEqual({ url: 'https://router.example/v1/byok/' + id, method: 'PATCH', body: { allowed_models: ['gpt-image-2', 'openai/gpt-6.3-astra'] } })
    expect(saved.models).toEqual(['gpt-image-2', 'openai/gpt-6.3-astra'])
  })
})
