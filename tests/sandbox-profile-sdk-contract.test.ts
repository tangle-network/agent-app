import { describe, expect, it, vi } from 'vitest'
import { type AgentProfile } from '@tangle-network/agent-interface'
import { createSandboxRuntimeClient } from '@tangle-network/sandbox/runtime'
import { composeAgentProfile } from '../src/profile/index'
import { backendModelFields, requireTransportableModel, resolveModelSelection, resolveSandboxPromptBackend } from '../src/sandbox/index'

describe('composed file profile through the published Sandbox SDK', () => {
  it('preserves server-authored controls and knowledge files in the public session request', async () => {
    const base: AgentProfile = {
      name: 'server-selected', harness: 'opencode',
      model: { provider: 'openai-compat', default: 'openai/gpt-5' },
      prompt: { systemPrompt: 'Server-owned policy' },
      tools: { forbidden: false }, permissions: { bash: 'deny' },
    }
    const knowledgeFiles = [{
      path: 'facts.md',
      resource: { kind: 'inline' as const, name: 'facts.md', content: 'Server-selected knowledge' },
    }]
    const profile = composeAgentProfile(base, { knowledge: knowledgeFiles })
    const backend = await resolveSandboxPromptBackend({
      provider: { providerName: 'openai-compat', allowKeylessModel: true },
    }, { profile })
    // Real public SDK validation and serialization. Only its HTTP peer is fake;
    // this does not claim deployed execution or Interface 5 knowledge-pin support.
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ id: 'session-contract', status: 'running' }))
    const runtime = createSandboxRuntimeClient({
      baseUrl: 'https://sandbox.invalid', token: 'synthetic-scoped-token', fetch,
    })
    const session = await runtime.createSession({ sessionId: 'session-contract', backend })
    expect(session.id).toBe('session-contract')
    expect(fetch).toHaveBeenCalledOnce()
    const [url, request] = fetch.mock.calls[0]!
    expect(url).toBe('https://sandbox.invalid/agents/sessions')
    expect(request?.method).toBe('POST')
    const sent = JSON.parse(String(request?.body))
    expect(sent.sessionId).toBe('session-contract')
    expect(sent.backend.profile).toMatchObject({
      ...base, resources: { files: knowledgeFiles },
    })
    expect(sent.backend.profile.resources.knowledge).toBeUndefined()
    expect(base).not.toHaveProperty('resources')
  })

  it('carries a keyless OpenCode CLI-owned model as backend.model.mode "cli"', async () => {
    // Disco's director: OpenCode's own free model, no key. Without `mode: "cli"`
    // the platform refuses: "missing backend.model.apiKey".
    const backend = await resolveSandboxPromptBackend({
      provider: { providerName: 'opencode', modelName: 'glm-5.3-flash-free', allowKeylessModel: true, mode: 'cli' },
    }, { profile: { name: 'director', harness: 'opencode', prompt: { systemPrompt: 'Direct.' } } })
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ id: 'session-cli', status: 'running' }))
    const runtime = createSandboxRuntimeClient({
      baseUrl: 'https://sandbox.invalid', token: 'synthetic-scoped-token', fetch,
    })
    await runtime.createSession({ sessionId: 'session-cli', backend })
    const sent = JSON.parse(String(fetch.mock.calls[0]![1]?.body))
    expect(sent.backend.type).toBe('opencode')
    expect(sent.backend.model).toEqual({ model: 'glm-5.3-flash-free', provider: 'opencode', mode: 'cli' })
  })

  // The payer of a turn is decided here. The platform mints a Router key for a model that names no login, and refuses a
  // login beside a key, so both the create and each turn must carry the login and nothing that could be charged instead.
  it.each([
    ['codex', 'openai', 'gpt-6.2-sol', 'bundle'],
    ['claude-code', 'anthropic', 'opus', 'token'],
  ] as const)('carries a %s subscription login by name and no key beside it', async (harness, providerName, modelName, format) => {
    const cliAuth = { account: '00000000-0000-4000-8000-000000000001', secretEnv: 'MODEL_PLAN_00000000000040008000000000000001', format }
    const provider = { providerName, modelName, defaultModel: modelName, cliAuth }
    const expected = { model: modelName, provider: providerName, authMode: 'oauth', cliAuth }
    const backend = await resolveSandboxPromptBackend({ provider }, {
      profile: { name: 'director', harness, prompt: { systemPrompt: 'Direct.' } } })
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ id: 'session-plan', status: 'running' }))
    await createSandboxRuntimeClient({ baseUrl: 'https://sandbox.invalid', token: 'synthetic-scoped-token', fetch })
      .createSession({ sessionId: 'session-plan', backend })
    const sent = JSON.parse(String(fetch.mock.calls[0]![1]?.body))
    expect([sent.backend.type, sent.backend.model]).toEqual([harness, expected])
    // The create bakes the same model, so a turn never asks its box for another login.
    expect(backendModelFields(requireTransportableModel(resolveModelSelection(provider), 'create')!).model).toEqual(expected)
    for (const paid of [{ apiKey: 'sk-paid' }, { apiKeyEnv: 'PAID_KEY' }, { openaiApiKey: 'sk-paid' }, { routerBaseUrl: 'https://router.example.invalid/v1' }, { mode: 'api' as const }])
      expect(() => resolveModelSelection({ ...provider, ...paid })).toThrow(/never on both/)
    expect(() => resolveModelSelection(provider, { modelApiKey: 'sk-paid' })).toThrow(/never on both/)
  })

  it.each([
    ['model', { providerName: 'anthropic', defaultModel: 'opus' }],
    ['provider name', { modelName: 'opus' }],
  ])('refuses a subscription login that names no %s', (_missing, named) => {
    const cliAuth = { account: 'plan-1', secretEnv: 'MODEL_PLAN_1', format: 'token' as const }
    expect(() => resolveModelSelection({ ...named, cliAuth })).toThrow('A subscription login needs a model and a provider name.')
  })

  // Exact bodies: an app that names no subscription login sends what it sent before there was one.
  it.each([
    ['its own key', { apiKey: 'sk-app', routerBaseUrl: 'https://router.example.invalid/v1' }, { apiKey: 'sk-app', baseUrl: 'https://router.example.invalid/v1' }],
    ['a stored key by name', { apiKeyEnv: 'MODEL_PLAN_KEY', mode: 'api' as const }, { apiKeyEnv: 'MODEL_PLAN_KEY', mode: 'api' }],
    ['no key', { allowKeylessModel: true, mode: 'cli' as const }, { mode: 'cli' }],
  ])('sends an app that runs on %s no login field', async (_payer, payer, expected) => {
    const provider = { providerName: 'openai-compat', modelName: 'openai/gpt-5', defaultModel: 'openai/gpt-5', ...payer }
    const model = { model: 'openai/gpt-5', provider: 'openai-compat', ...expected }
    const backend = await resolveSandboxPromptBackend({ provider }, {
      profile: { name: 'director', harness: 'opencode', prompt: { systemPrompt: 'Direct.' } } })
    expect(backend.model).toStrictEqual(model)
    expect(backendModelFields(requireTransportableModel(resolveModelSelection(provider), 'create')!).model).toStrictEqual(model)
  })
})
