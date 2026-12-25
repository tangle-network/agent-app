import { join } from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { agentProfileSchema } from '@tangle-network/agent-interface'

const createMock = vi.fn()
const listMock = vi.fn()
const getMock = vi.fn()
const sandboxCtor = vi.fn()
// Mirrors the real `SecretsManager`, which is create/list/delete only — a
// stored value is never served back. A mock offering `update` or `get` would
// let `secretStoreFromClient` pass here while throwing against the SDK.
const secretsCreateMock = vi.fn()
const secretsListMock = vi.fn()
const secretsDeleteMock = vi.fn()
const secretsUpdateMock = vi.fn()

vi.mock('@tangle-network/sandbox/core', () => ({
  Sandbox: class {
    list = listMock
    create = createMock
    get = getMock
    secrets = {
      create: secretsCreateMock,
      list: secretsListMock,
      delete: secretsDeleteMock,
      update: secretsUpdateMock,
    }
    constructor(opts: { apiKey: string; baseUrl: string }) {
      sandboxCtor(opts)
    }
  },
  mergeAgentProfiles: (base: unknown, overlay: unknown) => ({
    ...(base as Record<string, unknown>),
    ...(overlay as Record<string, unknown>),
  }),
}))

import { getClient, resetClientCache, ensureWorkspaceSandbox, reuseWorkspaceSandbox, dropTrustedBox, forgetBootstrap, createCacheReuseStore, type ReuseStateStore, type SharedReuseState, peekWorkspaceSandbox, buildAppToolMcpServers, adaptSandboxStream, streamSandboxPrompt, SANDBOX_DISPATCH_TRANSIENT_DEADLINE_MS, SandboxTransientDeadlineError, runSandboxPrompt, collectSandboxPromptText, mergeExtraMcp, applyPromptTokenLimits, storeSecret, secretStoreFromClient, deleteSecret, mintSandboxScopedToken, resolveSandboxClientCredentials, driveSandboxTurn, buildProductEgressPolicy, assertProvisionPayloadWithinCap, assertEnvWithinLimits, PROVISION_PAYLOAD_MAX_BYTES, ENV_VALUE_MAX_BYTES, ENV_TOTAL_MAX_BYTES, DEFAULT_SANDBOX_RESOURCES, SandboxEgressPolicyMismatchError, SandboxRecoveryFailedError, serializeSandboxProvisioningError, SandboxModelResolutionError, type SandboxRuntimeConfig, type SecretStore, type PromptInputPart } from './index'
import { resolveTangleExecutionEnvironment } from '../runtime/model'
import type { AgentProfile, AgentProfileMcpServer } from '@tangle-network/agent-interface'
import type { EgressPolicy } from '@tangle-network/sandbox'
import type { SandboxInstance } from '@tangle-network/sandbox/core'

const PROFILE: AgentProfile = { name: 'test' } as AgentProfile

function shellFor(
  creds: { apiKey: string; baseUrl: string } | null,
  over: Partial<SandboxRuntimeConfig> = {},
): SandboxRuntimeConfig {
  return {
    credentials: () => creds,
    name: (id) => `box-${id.slice(0, 16)}`,
    metadata: (harness) => ({ harness }),
    connectedIntegrationIds: async () => [],
    env: async () => ({ WORKSPACE_ID: 'w1' }),
    files: async () => [],
    secrets: async () => ['SECRET_A'],
    profile: () => PROFILE,
    permissionRole: () => 'developer',
    ...over,
  }
}

function fakeBox(over: Partial<SandboxInstance> = {}): SandboxInstance {
  return {
    name: 'box-w1',
    id: 'sandbox-1',
    filesystemIncarnationReadiness: 'ready',
    metadata: { harness: 'opencode' },
    connection: {
      runtimeUrl: 'https://rt',
      authToken: 'runtime-token',
      authTokenExpiresAt: '2999-01-01T00:00:00.000Z',
    } as never,
    waitFor: vi.fn().mockResolvedValue(undefined),
    refresh: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn<SandboxInstance['delete']>().mockResolvedValue({
      sandboxId: over.id ?? 'sandbox-1',
      outcome: 'destroyed',
    }),
    stop: vi.fn().mockResolvedValue(undefined),
    resume: vi.fn().mockResolvedValue(undefined),
    streamPrompt: vi.fn(),
    ...over,
  } as unknown as SandboxInstance
}

beforeEach(() => {
  resetClientCache()
  createMock.mockReset()
  listMock.mockReset()
  getMock.mockReset()
  sandboxCtor.mockReset()
  secretsCreateMock.mockReset()
  secretsListMock.mockReset()
  secretsDeleteMock.mockReset()
})

describe('workspace runtime environment renewal', () => {
  const scope = { workspaceId: 'w1', userId: 'u1', harness: 'opencode' as const }

  it('resolves runtime credentials once into the creation environment', async () => {
    listMock.mockResolvedValue([])
    const box = fakeBox({ setRuntimeEnv: vi.fn() })
    createMock.mockResolvedValue(box)
    const runtimeEnv = vi.fn().mockResolvedValue({ APP_TOKEN: 'first-token' })
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { runtimeEnv })

    await expect(ensureWorkspaceSandbox(shell, scope)).resolves.toBe(box)
    expect(runtimeEnv).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'w1', userId: 'u1' })
    expect(createMock.mock.calls[0]![0].env).toEqual({ WORKSPACE_ID: 'w1', APP_TOKEN: 'first-token' })
    expect(box.setRuntimeEnv).not.toHaveBeenCalled()
  })

  it('renews a changed environment before bootstrap on every reuse, including a cached liveness check', async () => {
    const setRuntimeEnv = vi.fn().mockResolvedValue(undefined)
    const exec = vi.fn().mockResolvedValue({ exitCode: 0, stdout: 'alive\n' })
    const box = fakeBox({ setRuntimeEnv, exec, status: 'running', startedAt: new Date('2026-10-11T12:00:00.000Z') } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([box])
    getMock.mockResolvedValue(box)
    const runtimeEnv = vi.fn()
      .mockResolvedValueOnce({ APP_TOKEN: 'renewed-1' })
      .mockResolvedValueOnce({ APP_TOKEN: 'renewed-2' })
    const bootstrap = vi.fn(async () => {
      expect(setRuntimeEnv).toHaveBeenCalledTimes(bootstrap.mock.calls.length)
      return { succeeded: true as const, value: undefined }
    })
    const env = vi.fn().mockResolvedValue({ WORKSPACE_ID: 'w1' })
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { env, runtimeEnv, bootstrap, livenessProbe: {} })

    await ensureWorkspaceSandbox(shell, scope)
    await ensureWorkspaceSandbox(shell, scope)
    expect(setRuntimeEnv.mock.calls).toEqual([[{ APP_TOKEN: 'renewed-1' }], [{ APP_TOKEN: 'renewed-2' }]])
    expect(env).not.toHaveBeenCalled()
    expect(exec).toHaveBeenCalledOnce()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('mints runtime credentials before resuming a stopped sandbox and renews it after', async () => {
    const box = fakeBox({ setRuntimeEnv: vi.fn().mockResolvedValue(undefined) })
    listMock.mockResolvedValueOnce([]).mockResolvedValueOnce([box])
    const order: string[] = []
    const runtimeEnv = vi.fn(async () => {
      order.push('runtime-env')
      return { APP_TOKEN: 'after-resume' }
    })
    box.resume = vi.fn(async () => { order.push('resume') })
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { runtimeEnv })

    await expect(ensureWorkspaceSandbox(shell, scope)).resolves.toBe(box)
    expect(runtimeEnv).toHaveBeenCalledOnce()
    expect(order.slice(0, 2)).toEqual(['runtime-env', 'resume'])
    expect(box.resume).toHaveBeenCalledExactlyOnceWith({ timeoutMs: expect.any(Number) })
    expect(box.setRuntimeEnv).toHaveBeenCalledExactlyOnceWith({ APP_TOKEN: 'after-resume' })
    expect(box.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  // The Sandbox resume contract: `env` may carry only keys the platform
  // withholds at rest, and a removed runtime needs every withheld key.
  function platformResume(contract: { withheldKeys: string[]; runtimeRemoved: boolean }) {
    return vi.fn(async (options: { env?: Record<string, string> } = {}) => {
      const rejected = Object.keys(options.env ?? {}).filter((key) => !contract.withheldKeys.includes(key))
      if (rejected.length > 0) {
        throw Object.assign(new Error(`Project does not accept these env keys on resume: ${rejected.join(', ')}`), {
          code: 'RESUME_ENV_KEY_NOT_ACCEPTED', status: 400,
        })
      }
      const missingEnvKeys = contract.runtimeRemoved
        ? contract.withheldKeys.filter((key) => options.env?.[key] === undefined)
        : []
      if (missingEnvKeys.length > 0) {
        throw Object.assign(new Error('Project cannot resume: a new runtime needs env values'), {
          code: 'RESUME_ENV_REQUIRED', status: 409, missingEnvKeys,
        })
      }
    })
  }

  it('resumes a stopped sandbox whose app env the platform stores, then renews every value', async () => {
    const resume = platformResume({ withheldKeys: [], runtimeRemoved: false })
    const box = fakeBox({ resume, setRuntimeEnv: vi.fn().mockResolvedValue(undefined) })
    listMock.mockResolvedValueOnce([]).mockResolvedValueOnce([box])
    const fresh = { APP_USER_ID: 'u1', APP_API_BEARER: 'fresh-browse', APP_TOOL_BEARER: 'fresh-tool' }
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { runtimeEnv: async () => fresh })

    await expect(ensureWorkspaceSandbox(shell, scope)).resolves.toBe(box)
    expect(resume).toHaveBeenCalledExactlyOnceWith({ timeoutMs: expect.any(Number) })
    expect(box.setRuntimeEnv).toHaveBeenCalledExactlyOnceWith(fresh)
    expect(box.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('supplies exactly the keys a runtime rebuild names', async () => {
    const resume = platformResume({ withheldKeys: ['WORKSPACE_CAPABILITY_TOKEN'], runtimeRemoved: true })
    const box = fakeBox({ resume, setRuntimeEnv: vi.fn().mockResolvedValue(undefined) })
    listMock.mockResolvedValueOnce([]).mockResolvedValueOnce([box])
    const fresh = { WORKSPACE_CAPABILITY_TOKEN: 'fresh-capability', APP_USER_ID: 'u1' }
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { runtimeEnv: async () => fresh })

    await expect(ensureWorkspaceSandbox(shell, scope)).resolves.toBe(box)
    expect(resume.mock.calls).toEqual([
      [{ timeoutMs: expect.any(Number) }],
      [{ timeoutMs: expect.any(Number), env: { WORKSPACE_CAPABILITY_TOKEN: 'fresh-capability' } }],
    ])
    expect(box.setRuntimeEnv).toHaveBeenCalledExactlyOnceWith(fresh)
    expect(box.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('surfaces a rebuild requirement the runtime env cannot meet', async () => {
    const resume = platformResume({ withheldKeys: ['CUSTOMER_TOKEN'], runtimeRemoved: true })
    const box = fakeBox({ resume, setRuntimeEnv: vi.fn() })
    listMock.mockResolvedValueOnce([]).mockResolvedValueOnce([box])
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { runtimeEnv: async () => ({ APP_TOKEN: 'fresh' }) })

    await expect(ensureWorkspaceSandbox(shell, scope)).rejects.toMatchObject({
      code: 'RESUME_ENV_REQUIRED', missingEnvKeys: ['CUSTOMER_TOKEN'],
    })
    expect(resume).toHaveBeenCalledOnce()
    expect(box.setRuntimeEnv).not.toHaveBeenCalled()
    expect(box.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('does not resume a stopped sandbox when runtime credentials cannot be minted', async () => {
    const box = fakeBox({ id: 'sandbox-stopped-runtime-env-mint-failure' })
    listMock.mockResolvedValueOnce([]).mockResolvedValueOnce([box])
    const runtimeEnv = vi.fn().mockRejectedValue(new Error('Credential issuer unavailable'))
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { runtimeEnv })

    await expect(ensureWorkspaceSandbox(shell, scope)).rejects.toBeDefined()
    expect(runtimeEnv).toHaveBeenCalledOnce()
    expect(box.resume).not.toHaveBeenCalled()
    expect(box.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('does not start recovery when runtime credentials cannot be minted', async () => {
    const box = fakeBox({
      id: 'sandbox-runtime-env-mint-failure',
      exec: vi.fn()
        .mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: 'runtime unavailable' })
        .mockResolvedValueOnce({ exitCode: 0, stdout: 'alive', stderr: '' }),
    })
    listMock.mockResolvedValue([box])
    const runtimeEnv = vi.fn().mockRejectedValue(new Error('Credential issuer unavailable'))
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { runtimeEnv, livenessProbe: {} })

    await expect(ensureWorkspaceSandbox(shell, scope)).rejects.toBeDefined()
    expect(runtimeEnv).toHaveBeenCalledOnce()
    expect(box.stop).not.toHaveBeenCalled()
    expect(box.resume).not.toHaveBeenCalled()
    expect(box.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('preserves the sandbox and refuses bootstrap when renewal is rejected', async () => {
    const failure = Object.assign(new Error('App environment endpoint unavailable'), {
      status: 404, endpoint: '/config/config/app-env',
    })
    const box = fakeBox({ setRuntimeEnv: vi.fn().mockRejectedValue(failure) })
    listMock.mockResolvedValue([box])
    const bootstrap = vi.fn()
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      runtimeEnv: async () => ({ APP_TOKEN: 'renewed' }), bootstrap,
    })

    await expect(ensureWorkspaceSandbox(shell, scope)).rejects.toBe(failure)
    expect(bootstrap).not.toHaveBeenCalled()
    expect(box.delete).not.toHaveBeenCalled()
    expect(box.stop).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('refuses reuse when credentials cannot be minted', async () => {
    const box = fakeBox({ setRuntimeEnv: vi.fn() })
    listMock.mockResolvedValue([box])
    const failure = new Error('Credential issuer unavailable')
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      runtimeEnv: async () => { throw failure },
    })

    await expect(ensureWorkspaceSandbox(shell, scope)).rejects.toBe(failure)
    expect(box.setRuntimeEnv).not.toHaveBeenCalled()
    expect(box.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('does not send an empty runtime environment to the SDK', async () => {
    const box = fakeBox({ setRuntimeEnv: vi.fn() })
    listMock.mockResolvedValue([box])
    const runtimeEnv = vi.fn().mockResolvedValue({})
    await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }, { runtimeEnv }), scope)
    expect(runtimeEnv).toHaveBeenCalledOnce()
    expect(box.setRuntimeEnv).not.toHaveBeenCalled()
  })
})

describe('getClient credential-fingerprint cache', () => {
  it('throws fail-loud when no credentials are available', () => {
    expect(() => getClient(shellFor(null))).toThrow(/credentials are required/)
  })
})

describe('resolveSandboxClientCredentials', () => {
  it('classifies local/test envs as direct-env capable and unknown envs as production-safe', () => {
    expect(resolveTangleExecutionEnvironment({ APP_ENV: 'local' })).toBe('development')
    expect(resolveTangleExecutionEnvironment({ NODE_ENV: 'test' })).toBe('test')
    expect(resolveTangleExecutionEnvironment({ APP_ENV: 'preview' })).toBe('production')
    expect(resolveTangleExecutionEnvironment({})).toBe('production')
  })

  it('uses direct env credentials in local development without calling provision', async () => {
    const provision = vi.fn()
    await expect(resolveSandboxClientCredentials({
      env: {
        APP_ENV: 'development',
        TANGLE_API_KEY: 'sk-tan-local',
        SANDBOX_API_URL: 'https://sandbox.example.com/v1',
      },
      provision,
    })).resolves.toEqual({
      apiKey: 'sk-tan-local',
      baseUrl: 'https://sandbox.example.com',
    })
    expect(provision).not.toHaveBeenCalled()
  })

  it('prefers the provision callback in production even when a direct env key exists', async () => {
    const provision = vi.fn(async () => ({
      apiKey: 'sk-sandbox-provisioned',
      baseUrl: 'https://sandbox.tangle.tools/v1',
    }))
    await expect(resolveSandboxClientCredentials({
      env: {
        APP_ENV: 'production',
        TANGLE_API_KEY: 'sk-tan-env',
        SANDBOX_API_URL: 'https://sandbox.example.com',
      },
      provision,
    })).resolves.toEqual({
      apiKey: 'sk-sandbox-provisioned',
      baseUrl: 'https://sandbox.tangle.tools',
    })
    expect(provision).toHaveBeenCalledTimes(1)
  })

  it('can explicitly allow direct env credentials outside local/test', async () => {
    await expect(resolveSandboxClientCredentials({
      env: {
        APP_ENV: 'staging',
        SANDBOX_API_KEY: 'sk-sandbox-staging',
      },
      defaultBaseUrl: 'https://sandbox.tangle.tools',
      allowDirectEnvCredentials: true,
    })).resolves.toEqual({
      apiKey: 'sk-sandbox-staging',
      baseUrl: 'https://sandbox.tangle.tools',
    })
  })

  it('throws a clear error when the direct key exists but no sandbox base URL resolves', async () => {
    await expect(resolveSandboxClientCredentials({
      env: {
        APP_ENV: 'development',
        TANGLE_API_KEY: 'sk-tan-local',
      },
    })).rejects.toThrow(/Sandbox base URL is required/)
  })

  it('throws a clear error when neither provisioning nor direct env credentials resolve', async () => {
    await expect(resolveSandboxClientCredentials({
      env: { APP_ENV: 'development' },
      provision: async () => null,
    })).rejects.toThrow(/Sandbox credentials are required for development/)
  })
})

describe('ensureWorkspaceSandbox lifecycle', () => {
  const shell = () => shellFor({ apiKey: 'k', baseUrl: 'https://s' })

  it('reuses a running box whose metadata harness matches', async () => {
    const running = fakeBox({ name: 'box-w1', metadata: { harness: 'opencode' } })
    listMock.mockResolvedValue([running])
    const box = await ensureWorkspaceSandbox(shell(), { workspaceId: 'w1', harness: 'opencode' })
    expect(box).toBe(running)
    expect(createMock).not.toHaveBeenCalled()
  })

  it('times each step of a warm reuse when the caller passes measure', async () => {
    const running = fakeBox({ name: 'box-w1', metadata: { harness: 'opencode' } })
    listMock.mockResolvedValue([running])
    const stages: string[] = []
    const box = await ensureWorkspaceSandbox(shell(), {
      workspaceId: 'w1',
      harness: 'opencode',
      measure: async (stage, operation) => { stages.push(stage); return operation() },
    })
    expect(box).toBe(running)
    expect(stages).toEqual([
      'sandbox.ensure.credentials',
      'sandbox.ensure.list_running',
      'sandbox.ensure.runtime_env',
      'sandbox.ensure.refresh',
      'sandbox.ensure.liveness',
      'sandbox.ensure.finalize',
    ])
  })

  it('refreshes a reused running box when the list shape has no runtime connection', async () => {
    const running = fakeBox({ name: 'box-w1', metadata: { harness: 'opencode' }, connection: undefined })
    const latest = fakeBox({
      id: running.id,
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      connection: { sidecarUrl: 'https://sidecar.example' } as never,
    })
    listMock.mockResolvedValue([running])
    getMock.mockResolvedValue(latest)

    const box = await ensureWorkspaceSandbox(shell(), { workspaceId: 'w1', harness: 'opencode' })

    expect(running.refresh).toHaveBeenCalledTimes(1)
    expect(getMock).toHaveBeenCalledWith(running.id)
    expect(box).toBe(latest)
    expect(createMock).not.toHaveBeenCalled()
  })

  describe.each([
    { reason: 'forceNew', status: 'running', harness: 'opencode', forceNew: true },
    { reason: 'harness mismatch', status: 'running', harness: 'claude-code', forceNew: false },
    { reason: 'forceNew from stopped', status: 'stopped', harness: 'opencode', forceNew: true },
  ] as const)('replacement on $reason', (scenario) => {
    const options = { workspaceId: 'w1', harness: 'opencode', forceNew: scenario.forceNew } as const
    let stale: SandboxInstance
    let replacement: SandboxInstance

    beforeEach(() => {
      stale = fakeBox({ metadata: { harness: scenario.harness } })
      replacement = fakeBox({ id: 'sandbox-2' })
      listMock.mockImplementation(({ status }: { status: string }) =>
        Promise.resolve(status === scenario.status ? [stale] : []),
      )
      createMock.mockResolvedValue(replacement)
    })

    it('waits for removal before creating with the same idempotency key', async () => {
      type Acknowledgement = Awaited<ReturnType<SandboxInstance['delete']>>
      let finishRemoval!: (value: Acknowledgement) => void
      const removal = new Promise<Acknowledgement>((resolve) => { finishRemoval = resolve })
      vi.mocked(stale.delete).mockImplementation(async (options) => options?.until === 'removed'
        ? removal
        : { sandboxId: stale.id, outcome: 'destroyed', removal: 'pending' })

      const provision = ensureWorkspaceSandbox(shell(), options)

      await vi.waitFor(() => expect(stale.delete).toHaveBeenCalledOnce())
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(createMock).not.toHaveBeenCalled()
      finishRemoval({ sandboxId: stale.id, outcome: 'destroyed', removal: 'complete' })

      await expect(provision).resolves.toBe(replacement)
      expect(createMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        idempotencyKey: stale.name,
        backend: expect.objectContaining({ type: 'opencode' }),
        metadata: { harness: 'opencode' },
        secrets: ['SECRET_A'],
      }))
    })

    it('refuses replacement when removal is still pending', async () => {
      vi.mocked(stale.delete).mockResolvedValue({
        sandboxId: stale.id,
        outcome: 'destroyed',
        removal: 'pending',
      })

      await expect(ensureWorkspaceSandbox(shell(), options)).rejects.toMatchObject({
        cause: new Error(`sandbox ${stale.id} removal is still pending; retry replacement after removal completes`),
      })

      expect(stale.delete).toHaveBeenCalledExactlyOnceWith({ until: 'removed' })
      expect(createMock).not.toHaveBeenCalled()
    })

    it('accepts inline removal without an optional removal field', async () => {
      await expect(ensureWorkspaceSandbox(shell(), options)).resolves.toBe(replacement)

      expect(createMock).toHaveBeenCalledOnce()
    })
  })

  it('surfaces a typed error when a mismatched box cannot be deleted (no silent swallow)', async () => {
    const stale = fakeBox({
      name: 'box-w1',
      metadata: { harness: 'claude-code' },
      delete: vi.fn().mockRejectedValue(new Error('boom')),
    })
    listMock.mockResolvedValue([stale])
    await expect(
      ensureWorkspaceSandbox(shell(), { workspaceId: 'w1', harness: 'opencode' }),
    ).rejects.toThrow(/could not be deleted/)
    expect(createMock).not.toHaveBeenCalled()
  })

  it.each([false, true])('preserves a stopped-box lookup error instead of creating (forceNew=%s)', async (forceNew) => {
    const error = new Error('list down')
    listMock.mockImplementation(({ status }: { status: string }) =>
      status === 'running' ? Promise.resolve([]) : Promise.reject(error),
    )
    await expect(
      ensureWorkspaceSandbox(shell(), { workspaceId: 'w1', harness: 'opencode', forceNew }),
    ).rejects.toBe(error)
    expect(createMock).not.toHaveBeenCalled()
  })

  it('refreshes when the created box has no runtimeUrl', async () => {
    listMock.mockResolvedValue([])
    const created = fakeBox({ connection: undefined })
    const latest = fakeBox({
      id: created.id,
      connection: { sidecarUrl: 'https://sidecar.example' } as never,
    })
    createMock.mockResolvedValue(created)
    getMock.mockResolvedValue(latest)
    const box = await ensureWorkspaceSandbox(shell(), { workspaceId: 'w1', harness: 'opencode' })
    expect(created.refresh).toHaveBeenCalledTimes(1)
    expect(getMock).toHaveBeenCalledWith(created.id)
    expect(box).toBe(latest)
  })

  it('treats sidecarUrl-only created boxes as runtime-ready', async () => {
    listMock.mockResolvedValue([])
    const created = fakeBox({ connection: { sidecarUrl: 'https://sidecar.example' } as never })
    createMock.mockResolvedValue(created)

    await ensureWorkspaceSandbox(shell(), { workspaceId: 'w1', harness: 'opencode' })

    expect(created.refresh).not.toHaveBeenCalled()
  })

  it('declares the product egress policy on a newly created sandbox', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox())
    const egressPolicy = {
      mode: 'strict' as const,
      allowDomains: ['relationships.example.com'],
    }

    await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      egressPolicy,
    }), { workspaceId: 'w1', harness: 'opencode' })

    expect(createMock.mock.calls[0]![0].egressPolicy).toEqual(egressPolicy)
  })

  it('rejects a reused sandbox whose matching open policy is only the platform default', async () => {
    const get = vi.fn().mockResolvedValue({
      policy: { mode: 'open' },
      source: 'platform',
    })
    const update = vi.fn()
    const running = fakeBox({
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      egress: { get, update },
    } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])

    const rejection = await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      egressPolicy: { mode: 'open' },
    }), { workspaceId: 'w1', harness: 'opencode' }).then(
      () => null,
      (error: unknown) => error,
    )

    expect(rejection).toBeInstanceOf(SandboxEgressPolicyMismatchError)
    expect(rejection).toMatchObject({
      stage: 'reused',
      boxName: 'box-w1',
      currentPolicy: { mode: 'open' },
      currentSource: 'platform',
      desiredPolicy: { mode: 'open' },
    })
    expect(get).toHaveBeenCalledOnce()
    expect(update).not.toHaveBeenCalled()
    expect(running.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('rejects a strict policy mismatch without updating or deleting the reused sandbox', async () => {
    const get = vi.fn().mockResolvedValue({
      policy: { mode: 'open' },
      source: 'platform',
    })
    const update = vi.fn()
    const running = fakeBox({
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      egress: { get, update },
    } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])

    const desiredPolicy = {
      mode: 'strict' as const,
      allowDomains: ['relationships.example.com'],
    }

    const rejection = await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      egressPolicy: desiredPolicy,
    }), { workspaceId: 'w1', harness: 'opencode' }).then(
      () => null,
      (error: unknown) => error,
    )

    expect(rejection).toBeInstanceOf(SandboxEgressPolicyMismatchError)
    expect(rejection).toMatchObject({
      stage: 'reused',
      boxName: 'box-w1',
      currentPolicy: { mode: 'open' },
      currentSource: 'platform',
      desiredPolicy,
    })
    expect(String(rejection)).toContain(
      'egress policy mismatch on reused box box-w1: current open policy from platform',
    )
    expect(get).toHaveBeenCalledOnce()
    expect(update).not.toHaveBeenCalled()
    expect(running.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('reuses a sandbox whose explicit policy matches the declared policy', async () => {
    const get = vi.fn().mockResolvedValue({
      policy: {
        mode: 'strict',
        allowDomains: ['b.example.com', 'a.example.com'],
        includeImplicitDomains: true,
      },
      source: 'sandbox',
    })
    const update = vi.fn()
    const running = fakeBox({
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      egress: { get, update },
    } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])

    const box = await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      egressPolicy: {
        mode: 'strict',
        allowDomains: ['a.example.com', 'b.example.com'],
      },
    }), { workspaceId: 'w1', harness: 'opencode' })

    expect(box).toBe(running)
    expect(get).toHaveBeenCalledOnce()
    expect(update).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('compares strict allow-domain string and record entries semantically on reuse', async () => {
    const get = vi.fn().mockResolvedValue({
      policy: {
        mode: 'strict',
        allowDomains: [
          { domain: 'b.example.com', allowPrivateIps: [] },
          { domain: 'a.example.com', allowPrivateIps: ['10.0.0.0/8'] },
        ],
      },
      source: 'sandbox',
    })
    const update = vi.fn()
    const running = fakeBox({
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      egress: { get, update },
    } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])
    const shell = shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      egressPolicy: {
        mode: 'strict',
        allowDomains: ['b.example.com', { domain: 'a.example.com', allowPrivateIps: ['10.0.0.0/8'] }],
      },
    })

    await expect(ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })).resolves.toBe(running)

    get.mockResolvedValue({
      policy: {
        mode: 'strict',
        allowDomains: [
          { domain: 'b.example.com', allowPrivateIps: ['10.0.0.0/8'] },
          { domain: 'a.example.com', allowPrivateIps: ['10.0.0.0/8'] },
        ],
      },
      source: 'sandbox',
    })
    await expect(ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })).rejects.toMatchObject({
      name: 'SandboxEgressPolicyMismatchError',
    })
    expect(update).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('rejects a mismatch in a future strict policy field instead of silently ignoring it', async () => {
    type FutureEgressPolicy = EgressPolicy & {
      dnsPolicy: { enforcement: 'audit' | 'enforce' }
    }
    const currentPolicy: FutureEgressPolicy = {
      mode: 'strict',
      allowDomains: ['relationships.example.com'],
      dnsPolicy: { enforcement: 'audit' },
    }
    const desiredPolicy: FutureEgressPolicy = {
      mode: 'strict',
      allowDomains: ['relationships.example.com'],
      dnsPolicy: { enforcement: 'enforce' },
    }
    const update = vi.fn()
    const running = fakeBox({
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      egress: {
        get: vi.fn().mockResolvedValue({ policy: currentPolicy, source: 'sandbox' }),
        update,
      },
    } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])

    await expect(ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      egressPolicy: desiredPolicy,
    }), { workspaceId: 'w1', harness: 'opencode' })).rejects.toMatchObject({
      name: 'SandboxEgressPolicyMismatchError',
      currentPolicy,
      desiredPolicy,
    })

    expect(update).not.toHaveBeenCalled()
    expect(running.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('migrates an existing policy only when the shell explicitly enables it', async () => {
    const desiredPolicy = { mode: 'strict' as const, allowDomains: ['relationships.example.com'] }
    const get = vi.fn()
      .mockResolvedValueOnce({ policy: { mode: 'open' }, source: 'platform' })
      .mockResolvedValueOnce({ policy: desiredPolicy, source: 'sandbox' })
    const update = vi.fn().mockResolvedValue({ policy: desiredPolicy, source: 'sandbox' })
    const running = fakeBox({
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      egress: { get, update },
    } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])

    const box = await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      egressPolicy: desiredPolicy,
      migrateEgressPolicy: true,
    }), { workspaceId: 'w1', harness: 'opencode' })

    expect(box).toBe(running)
    expect(update).toHaveBeenCalledWith(desiredPolicy)
    expect(get).toHaveBeenCalledTimes(2)
    expect(running.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('replaces a reused sandbox that disappears during egress migration', async () => {
    const desiredPolicy = { mode: 'open' as const }
    const missing = Object.assign(new Error('Sandbox not found'), {
      name: 'NotFoundError',
      code: 'NOT_FOUND',
      status: 404,
    })
    const running = fakeBox({
      id: 'sandbox-gone',
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      egress: {
        get: vi.fn().mockResolvedValue({ policy: { mode: 'blocked' }, source: 'sandbox' }),
        update: vi.fn().mockRejectedValue(missing),
      },
    } as unknown as Partial<SandboxInstance>)
    const replacement = fakeBox({ id: 'sandbox-new', name: 'box-w1:recovered' })
    const recoverMissingSandbox = vi.fn(async () => ({
      succeeded: true as const,
      value: { replacementBoxKey: 'box-w1:recovered', restore: null },
    }))
    listMock.mockImplementation(({ status }: { status: string }) =>
      Promise.resolve(status === 'running' ? [running] : []),
    )
    createMock.mockResolvedValue(replacement)

    const box = await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      egressPolicy: desiredPolicy,
      migrateEgressPolicy: true,
      recoverMissingSandbox,
    }), { workspaceId: 'w1', userId: 'u1', harness: 'opencode' })

    expect(box).toBe(replacement)
    expect(recoverMissingSandbox).toHaveBeenCalledWith(expect.objectContaining({
      box: running,
      boxKey: 'box-w1',
      scope: { workspaceId: 'w1', userId: 'u1' },
      stage: 'reused',
      error: expect.objectContaining({
        message: 'egress policy migration failed on reused box box-w1: Sandbox not found',
        cause: missing,
        status: 404,
        origin: 'sandbox-api',
        endpoint: '/v1/sandboxes/sandbox-gone/egress',
      }),
    }))
    expect(running.delete).not.toHaveBeenCalled()
    expect(createMock).toHaveBeenCalledOnce()
    expect(createMock.mock.calls[0]![0]).toMatchObject({
      name: 'box-w1:recovered',
      idempotencyKey: 'box-w1:recovered',
    })
    expect(createMock.mock.calls[0]![0].fromSnapshot).toBeUndefined()
    expect(createMock.mock.calls[0]![0].fromSandboxId).toBeUndefined()
  })

  it('rejects blocked mode when a reused sandbox currently allows egress', async () => {
    const get = vi.fn().mockResolvedValue({
      policy: { mode: 'open' },
      source: 'sandbox',
    })
    const update = vi.fn()
    const running = fakeBox({
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      egress: { get, update },
    } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])

    await expect(ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      egressPolicy: { mode: 'blocked' },
    }), { workspaceId: 'w1', harness: 'opencode' })).rejects.toMatchObject({
      name: 'SandboxEgressPolicyMismatchError',
      stage: 'reused',
      currentPolicy: { mode: 'open' },
      currentSource: 'sandbox',
      desiredPolicy: { mode: 'blocked' },
    })

    expect(update).not.toHaveBeenCalled()
    expect(running.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('identifies a reused sandbox egress read failure', async () => {
    const get = vi.fn().mockRejectedValue(new Error('control plane unavailable'))
    const running = fakeBox({
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      egress: { get, update: vi.fn() },
    } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])
    const recoverMissingSandbox = vi.fn()
    const shell = shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      egressPolicy: { mode: 'strict', allowDomains: ['relationships.example.com'] },
      recoverMissingSandbox,
    })

    await expect(ensureWorkspaceSandbox(shell, {
      workspaceId: 'w1',
      harness: 'opencode',
    })).rejects.toThrow(
      /egress policy read failed on reused box box-w1: control plane unavailable/,
    )
    expect(recoverMissingSandbox).not.toHaveBeenCalled()
  })

  it('recovers a reused box whose edge has failed instead of deleting it', async () => {
    const del = vi.fn().mockResolvedValue(undefined)
    const failed = fakeBox({
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      connection: { runtimeUrl: 'https://rt', edgeStatus: 'failed' } as never,
      delete: del,
    })
    // The state-preserving restart clears the edge failure.
    failed.stop = vi.fn().mockImplementation(async () => {
      ;(failed as { connection: unknown }).connection = { runtimeUrl: 'https://rt' }
    }) as never
    // running-only: a status-blind mock would re-surface the box on the stopped
    // list and send Stage 2 down a resume() path the fake box can't service.
    listMock.mockImplementation(({ status }: { status: string }) =>
      status === 'running' ? Promise.resolve([failed]) : Promise.resolve([]),
    )

    const box = await ensureWorkspaceSandbox(shell(), { workspaceId: 'w1', harness: 'opencode' })

    expect(box).toBe(failed)
    expect(failed.stop).toHaveBeenCalledOnce()
    expect(failed.resume).toHaveBeenCalledOnce()
    expect(del).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('fails loud (workspace intact) on a reused box that never surfaces a runtime connection', async () => {
    vi.useFakeTimers()
    try {
      const del = vi.fn().mockResolvedValue(undefined)
      // Matches harness but has no connection; refresh + get never populate one,
      // so refreshRuntimeConnection exhausts its polling window — before AND
      // after the state-preserving restart.
      const stuck = fakeBox({
        name: 'box-w1',
        metadata: { harness: 'opencode' },
        connection: undefined,
        delete: del,
      })
      listMock.mockImplementation(({ status }: { status: string }) =>
        status === 'running' ? Promise.resolve([stuck]) : Promise.resolve([]),
      )
      getMock.mockResolvedValue(stuck)

      const promise = ensureWorkspaceSandbox(shell(), { workspaceId: 'w1', harness: 'opencode' })
      const assertion = expect(promise).rejects.toMatchObject({
        name: 'SandboxRecoveryFailedError',
        phase: 'probe',
        stage: 'reused',
        boxKey: 'box-w1',
      })
      // Drive past BOTH 30s readiness windows (pre-recovery + post-restart).
      await vi.advanceTimersByTimeAsync(62_000)
      await assertion

      expect(stuck.stop).toHaveBeenCalledOnce()
      expect(stuck.resume).toHaveBeenCalledOnce()
      expect(del).not.toHaveBeenCalled()
      expect(createMock).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails loud instead of deleting when refresh/get keep throwing during the readiness poll', async () => {
    vi.useFakeTimers()
    try {
      const del = vi.fn().mockResolvedValue(undefined)
      // A harness-matched running box with no connection whose refresh + get
      // keep throwing (transient 5xx / network blip). The poll swallows and
      // retries; a box that never connects goes through recovery and then
      // surfaces the typed error — the workspace is never deleted.
      const flaky = fakeBox({
        name: 'box-w1',
        metadata: { harness: 'opencode' },
        connection: undefined,
        delete: del,
        refresh: vi.fn().mockRejectedValue(new Error('transient 5xx')),
      })
      listMock.mockImplementation(({ status }: { status: string }) =>
        status === 'running' ? Promise.resolve([flaky]) : Promise.resolve([]),
      )
      getMock.mockRejectedValue(new Error('transient 5xx'))

      const promise = ensureWorkspaceSandbox(shell(), { workspaceId: 'w1', harness: 'opencode' })
      const assertion = expect(promise).rejects.toMatchObject({
        name: 'SandboxRecoveryFailedError',
        phase: 'probe',
      })
      await vi.advanceTimersByTimeAsync(62_000)
      await assertion

      expect(del).not.toHaveBeenCalled()
      expect(createMock).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('restarts (not deletes) a reused box whose liveness probe fails, and returns it once healthy', async () => {
    let restarted = false
    const del = vi.fn().mockResolvedValue(undefined)
    const wedged = fakeBox({
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      delete: del,
      exec: vi.fn().mockImplementation(async () => {
        if (!restarted) throw new Error('exec timed out')
        return { stdout: 'alive', stderr: '', exitCode: 0 }
      }),
      stop: vi.fn().mockImplementation(async () => {
        restarted = true
      }),
    } as Partial<SandboxInstance>)
    listMock.mockImplementation(({ status }: { status: string }) =>
      status === 'running' ? Promise.resolve([wedged]) : Promise.resolve([]),
    )
    const probed = shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      livenessProbe: {},
    })

    const box = await ensureWorkspaceSandbox(probed, { workspaceId: 'w1', harness: 'opencode' })

    // The regression #299 pins: the same box (same workspace) comes back.
    expect(box).toBe(wedged)
    expect(wedged.stop).toHaveBeenCalledOnce()
    expect(wedged.resume).toHaveBeenCalledOnce()
    expect(del).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it.each([
    [502, 'RUNTIME_PROXY_FAILED', '/v1/sandboxes/test/runtime/process/spawn'],
    [404, 'NOT_FOUND', '/v1/sandboxes/test'],
    [404, 'NOT_FOUND', '/v1/sandboxes/test/runtime/process/spawn'],
  ])('preserves probe recovery and SDK cause without replacement (%s)', async (status, code, endpoint) => {
    const del = vi.fn().mockResolvedValue(undefined)
    const sdkCause = Object.assign(new Error('exec timed out'), {
      status, code, endpoint, origin: 'sandbox-api',
    })
    const dead = fakeBox({
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      delete: del,
      exec: vi.fn().mockRejectedValue(sdkCause),
    } as Partial<SandboxInstance>)
    listMock.mockImplementation(({ status }: { status: string }) =>
      status === 'running' ? Promise.resolve([dead]) : Promise.resolve([]),
    )
    const recoverMissingSandbox = vi.fn()
    const probed = shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      livenessProbe: {},
      recoverMissingSandbox,
    })

    const rejection = await ensureWorkspaceSandbox(probed, { workspaceId: 'w1', harness: 'opencode' })
      .then(() => null, (err: unknown) => err)

    expect(rejection).toBeInstanceOf(SandboxRecoveryFailedError)
    expect(rejection).toMatchObject({ phase: 'probe', stage: 'reused', boxKey: 'box-w1',
      cause: { message: 'alive check failed', cause: { message: 'exec timed out' } },
    })
    expect(serializeSandboxProvisioningError(rejection).causes).toEqual(expect.arrayContaining([
      expect.objectContaining({ status, code, endpoint, origin: 'sandbox-api' }),
    ]))
    expect(recoverMissingSandbox).not.toHaveBeenCalled()
    expect(del).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it.each([
    ['missing alive marker', async () => ({ stdout: 'unexpected private output', stderr: '', exitCode: 0 }), 'alive check did not return a successful alive marker'],
    ['failed exit', async () => ({ stdout: 'alive', stderr: '', exitCode: 1 }), 'alive check did not return a successful alive marker'],
    ['misleading marker', async () => ({ stdout: 'not alive', stderr: '', exitCode: 0 }), 'alive check did not return a successful alive marker'],
  ])('retains the failed liveness step after recovery: %s', async (_scenario, exec, message) => {
    const dead = fakeBox({ name: 'box-w1', metadata: { harness: 'opencode' }, exec: vi.fn(exec) } as Partial<SandboxInstance>)
    listMock.mockImplementation(({ status }: { status: string }) =>
      status === 'running' ? Promise.resolve([dead]) : Promise.resolve([]),
    )
    const probed = shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      livenessProbe: { execTimeoutMs: 100 },
    })
    const rejection = await ensureWorkspaceSandbox(probed, { workspaceId: 'w1', harness: 'opencode' })
      .then(() => null, (err: unknown) => err)
    expect(rejection).toMatchObject({ phase: 'probe', cause: { message } })
    expect(JSON.stringify(serializeSandboxProvisioningError(rejection))).not.toContain('unexpected private output')
    expect(dead.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('surfaces a typed stop-phase error when the driver cannot stop the box (tangle driver)', async () => {
    const del = vi.fn().mockResolvedValue(undefined)
    const unsupported = new Error("Suspend is not supported when ORCHESTRATOR_DRIVER is 'tangle'")
    const dead = fakeBox({
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      delete: del,
      exec: vi.fn().mockRejectedValue(new Error('exec timed out')),
      stop: vi.fn().mockRejectedValue(unsupported),
    } as Partial<SandboxInstance>)
    listMock.mockImplementation(({ status }: { status: string }) =>
      status === 'running' ? Promise.resolve([dead]) : Promise.resolve([]),
    )
    const probed = shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      livenessProbe: {},
    })

    const rejection = await ensureWorkspaceSandbox(probed, { workspaceId: 'w1', harness: 'opencode' })
      .then(() => null, (err: unknown) => err)

    expect(rejection).toBeInstanceOf(SandboxRecoveryFailedError)
    expect(rejection).toMatchObject({ phase: 'stop', cause: unsupported })
    expect(dead.resume).not.toHaveBeenCalled()
    expect(del).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('recovers (not deletes) a stopped box that resumes but fails the probe', async () => {
    const del = vi.fn().mockResolvedValue(undefined)
    const resume = vi.fn().mockResolvedValue(undefined)
    const stopped = fakeBox({
      name: 'box-w1',
      metadata: { harness: 'opencode' },
      delete: del,
      resume,
      exec: vi.fn().mockRejectedValue(new Error('exec timed out')),
    } as Partial<SandboxInstance>)
    listMock.mockImplementation(({ status }: { status: string }) =>
      status === 'stopped' ? Promise.resolve([stopped]) : Promise.resolve([]),
    )
    const runtimeEnv = vi.fn().mockResolvedValue({ APP_TOKEN: 'fresh-runtime-token' })
    const probed = shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      livenessProbe: {},
      runtimeEnv,
    })

    const rejection = await ensureWorkspaceSandbox(probed, { workspaceId: 'w1', harness: 'opencode' })
      .then(() => null, (err: unknown) => err)

    expect(rejection).toBeInstanceOf(SandboxRecoveryFailedError)
    expect(rejection).toMatchObject({ phase: 'probe', stage: 'resumed' })
    // Credentials are minted once before either restart; neither resume needs
    // app env while its runtime exists. The existing workspace stays intact.
    expect(runtimeEnv).toHaveBeenCalledOnce()
    expect(resume.mock.calls).toEqual([
      [{ timeoutMs: expect.any(Number) }],
      [{ timeoutMs: expect.any(Number) }],
    ])
    expect(stopped.stop).toHaveBeenCalledOnce()
    expect(del).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })
})

describe('buildAppToolMcpServers', () => {

  // The cast this function used to carry (`as AgentProfileMcpServer`) is what
  // let the pre-0.38.0 plain-string shape ship. Validating the returned map
  // against the REAL schema is the check that cast defeated.
  it('returns entries the real agentProfileSchema accepts', () => {
    const entries = buildAppToolMcpServers({
      tools: [{ tool: 'submit_proposal', key: 'app-propose', description: 'd1' }],
      baseUrl: 'https://app.example.com',
      tokenEnvKey: 'APP_CAPABILITY_TOKEN',
      ctx: { userId: 'u1', workspaceId: 'w1', threadId: 't1' },
    })
    expect(agentProfileSchema.safeParse({ mcp: entries }).success).toBe(true)
  })
})

describe('streamSandboxPrompt seam', () => {
  const shell = () =>
    shellFor(
      { apiKey: 'k', baseUrl: 'https://s' },
      {
        provider: {
          apiKey: 'router-key',
          providerName: 'openai-compat',
          defaultModel: 'gpt-x',
          routerBaseUrl: 'https://router',
        },
        profile: () => PROFILE,
      },
    )

  it('rejects malformed gateway usage instead of hiding a bad receipt', async () => {
    async function* rawEvents(): AsyncGenerator<unknown> {
      yield { type: 'usage', data: { usage: { inputTokens: -1 } } }
    }

    await expect(async () => {
      for await (const _ of adaptSandboxStream(rawEvents())) void _
    }).rejects.toThrow('sandbox gateway event usage.inputTokens is invalid')
  })

  it('rejects fractional token counts and malformed usage containers', async () => {
    async function* fractionalEvents(): AsyncGenerator<unknown> {
      yield { type: 'usage', data: { usage: { reasoningTokens: 1.5 } } }
    }
    async function* malformedEvents(): AsyncGenerator<unknown> {
      yield { type: 'usage', data: { usage: 'unknown' } }
    }

    await expect(async () => {
      for await (const _ of adaptSandboxStream(fractionalEvents())) void _
    }).rejects.toThrow('sandbox gateway event usage.reasoningTokens is invalid')
    await expect(async () => {
      for await (const _ of adaptSandboxStream(malformedEvents())) void _
    }).rejects.toThrow('sandbox gateway event usage is invalid')
  })

  describe('a dispatch the box refuses', () => {
    const gatewayRefusal = (status: number) => Object.assign(
      new Error(`POST /v1/sandboxes/box-1/runtime/agents/run/stream: error code: ${status}`),
      { name: 'ServerError', status, endpoint: '/v1/sandboxes/box-1/runtime/agents/run/stream', origin: 'sandbox-api' },
    )
    const notReady = () => Object.assign(new Error('Sandbox filesystem incarnation is not ready'), {
      name: 'StateError', code: 'FILESYSTEM_INCARNATION_NOT_READY',
    })
    afterEach(() => { vi.useRealTimers() })

    async function drain(box: SandboxInstance, options: Record<string, unknown> = {}) {
      const out: unknown[] = []
      for await (const event of streamSandboxPrompt(shell(), box, 'hello', { executionId: 'exec-1', sessionId: 'thread-1', ...options })) out.push(event)
      return out
    }

    it('resends the same execution through refusals and not-ready answers until the box takes it', async () => {
      vi.useFakeTimers()
      const failures = [gatewayRefusal(502), notReady(), gatewayRefusal(503)]
      const streamPrompt = vi.fn(async function* (_prompt: unknown, _options: { executionId?: string }) {
        const failure = failures.shift()
        if (failure) throw failure
        yield { type: 'execution.started', data: { executionId: 'exec-1' } }
        yield { type: 'done', data: {} }
      })
      const box = fakeBox({ streamPrompt: streamPrompt as never })

      const drained = drain(box)
      await vi.runAllTimersAsync()

      expect((await drained).map((event) => (event as { type: string }).type)).toEqual(['execution.started', 'done'])
      expect(streamPrompt).toHaveBeenCalledTimes(4)
      expect(streamPrompt.mock.calls.map(([, options]) => options.executionId))
        .toEqual(['exec-1', 'exec-1', 'exec-1', 'exec-1'])
    })

    it('fails with a typed error after eight minutes of refusals', async () => {
      vi.useFakeTimers()
      const startedAt = Date.now()
      const streamPrompt = vi.fn(async function* (): AsyncGenerator<unknown> { throw gatewayRefusal(503) })
      const drained = drain(fakeBox({ streamPrompt: streamPrompt as never })).catch((error: unknown) => error)
      await vi.runAllTimersAsync()

      const failure = await drained
      expect(failure).toBeInstanceOf(SandboxTransientDeadlineError)
      expect(failure).toMatchObject({ code: 'sandbox.dispatch_refused' })
      expect(Date.now() - startedAt).toBeLessThanOrEqual(SANDBOX_DISPATCH_TRANSIENT_DEADLINE_MS)
      expect(Date.now() - startedAt).toBeGreaterThan(SANDBOX_DISPATCH_TRANSIENT_DEADLINE_MS - 60_000)
    })

    it('does not resend after the run delivered an event, on a replay, or for another failure', async () => {
      const afterEvent = vi.fn(async function* () {
        yield { type: 'execution.started', data: { executionId: 'exec-1' } }
        throw gatewayRefusal(502)
      })
      await expect(drain(fakeBox({ streamPrompt: afterEvent as never }))).rejects.toThrow('error code: 502')
      expect(afterEvent).toHaveBeenCalledTimes(1)

      const replay = vi.fn(async function* (): AsyncGenerator<unknown> { throw gatewayRefusal(502) })
      await expect(drain(fakeBox({ streamPrompt: replay as never }), { lastEventId: 'event-7' })).rejects.toThrow('error code: 502')
      expect(replay).toHaveBeenCalledTimes(1)

      const other = vi.fn(async function* (): AsyncGenerator<unknown> {
        throw Object.assign(new Error('runtime exploded'), { status: 500, endpoint: '/v1/sandboxes/box-1/runtime/agents/run/stream', origin: 'sandbox-api' })
      })
      await expect(drain(fakeBox({ streamPrompt: other as never }))).rejects.toThrow('runtime exploded')
      expect(other).toHaveBeenCalledTimes(1)
    })
  })

  it('tightens existing profile token ceilings before dispatch', async () => {
    async function* events() {
      yield { type: 'result' }
    }
    const box = fakeBox({ streamPrompt: vi.fn().mockReturnValue(events()) })
    const limitedProfile: AgentProfile = {
      name: 'limited',
      model: {
        maxVisibleOutputTokens: 1_024,
        maxReasoningTokens: 512,
        maxTotalOutputTokens: 1_200,
      },
    } as AgentProfile
    const limitedShell = shellFor(
      { apiKey: 'k', baseUrl: 'https://s' },
      {
        provider: {
          apiKey: 'router-key',
          providerName: 'openai-compat',
          defaultModel: 'gpt-x',
          routerBaseUrl: 'https://router',
        },
        profile: () => limitedProfile,
      },
    )

    for await (const _ of streamSandboxPrompt(limitedShell, box, 'bounded', {
      maxOutputTokens: 800,
      maxReasoningTokens: 600,
      maxTotalOutputTokens: 900,
    })) void _

    const [, opts] = (box.streamPrompt as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect(opts.backend.profile.model).toMatchObject({
      maxVisibleOutputTokens: 800,
      maxReasoningTokens: 512,
      maxTotalOutputTokens: 900,
    })
    expect(limitedProfile.model).toEqual({
      maxVisibleOutputTokens: 1_024,
      maxReasoningTokens: 512,
      maxTotalOutputTokens: 1_200,
    })
  })

  it('rejects token ceilings the profile contract cannot enforce', async () => {
    expect(() => applyPromptTokenLimits(PROFILE, { maxVisibleOutputTokens: 0 }))
      .toThrow('maxVisibleOutputTokens must be a positive safe integer')
    expect(() => applyPromptTokenLimits(PROFILE, { maxReasoningTokens: 1.5 }))
      .toThrow('maxReasoningTokens must be a positive safe integer')
    expect(() => applyPromptTokenLimits(PROFILE, { maxTotalOutputTokens: Number.MAX_VALUE }))
      .toThrow('maxTotalOutputTokens must be a positive safe integer')
  })

  it('forwards execution replay and dispatch idempotency identities to box.streamPrompt', async () => {
    async function* events() {
      yield { type: 'result' }
    }
    const box = fakeBox({ streamPrompt: vi.fn().mockReturnValue(events()) })

    for await (const _ of streamSandboxPrompt(shell(), box, 'retry me', {
      sessionId: 'thread-1',
      executionId: 'exec-1',
      turnId: 'turn-1',
      lastEventId: 'event-8',
    })) {
      void _
    }

    const [, opts] = (box.streamPrompt as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect(opts).toMatchObject({
      sessionId: 'thread-1',
      executionId: 'exec-1',
      turnId: 'turn-1',
      lastEventId: 'event-8',
    })
  })

  it('detached mode admits once, then replays the exact session execution', async () => {
    async function* events() {
      yield { type: 'execution.started', data: { executionId: 'exec-1', sessionId: 'thread-1' } }
      yield { type: 'result', data: { finalText: 'done' } }
      yield { type: 'done', data: { status: 'completed' } }
    }
    const dispatchPrompt = vi.fn().mockResolvedValue({
      sessionId: 'thread-1',
      executionId: 'exec-1',
      status: 'running',
      alreadyExisted: false,
      dispatched: true,
    })
    const box = fakeBox({
      dispatchPrompt,
      streamPrompt: vi.fn((_prompt: string, _options: unknown) => events()),
    })

    const out: unknown[] = []
    for await (const event of streamSandboxPrompt(shell(), box, 'hello', {
      sessionId: 'thread-1',
      executionId: 'exec-1',
      detach: true,
    })) {
      out.push(event)
    }

    expect(out.map((event) => (event as { type: string }).type)).toEqual([
      'execution.started',
      'result',
      'done',
    ])
    expect(dispatchPrompt).toHaveBeenCalledWith('hello', expect.objectContaining({
      sessionId: 'thread-1',
      executionId: 'exec-1',
      turnId: 'exec-1',
      backend: expect.objectContaining({ type: 'opencode' }),
    }))
    expect((box.streamPrompt as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith('', {
      sessionId: 'thread-1',
      executionId: 'exec-1',
      lastEventId: '0',
    })
  })

  it('detached replay uses the supplied cursor without re-dispatching', async () => {
    async function* events() {
      yield { type: 'done', data: { status: 'completed' } }
    }
    const dispatchPrompt = vi.fn()
    const box = fakeBox({
      dispatchPrompt,
      streamPrompt: vi.fn((_prompt: string, _options: unknown) => events()),
    })
    for await (const _ of streamSandboxPrompt(shell(), box, 'hello', {
      sessionId: 'thread-1',
      executionId: 'exec-1',
      lastEventId: 'event-7',
      detach: true,
    })) void _

    expect(dispatchPrompt).not.toHaveBeenCalled()
    expect((box.streamPrompt as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith('', {
      sessionId: 'thread-1',
      executionId: 'exec-1',
      lastEventId: 'event-7',
    })
  })

  it('detached cache hits yield the completed result without opening an aged replay', async () => {
    const dispatchPrompt = vi.fn().mockResolvedValue({
      sessionId: 'thread-1',
      executionId: 'exec-1',
      status: 'completed',
      alreadyExisted: true,
      dispatched: false,
    })
    const findCompletedTurn = vi.fn().mockResolvedValue({
      turnId: 'exec-1',
      sessionId: 'thread-1',
      completedAt: '2026-09-02T00:00:00.000Z',
      result: {
        response: 'cached answer',
        tokenUsage: { inputTokens: 21, outputTokens: 4 },
      },
    })
    const box = fakeBox({
      dispatchPrompt,
      findCompletedTurn,
      streamPrompt: vi.fn(),
    })

    const out: unknown[] = []
    for await (const event of streamSandboxPrompt(shell(), box, 'hello', {
      sessionId: 'thread-1',
      executionId: 'exec-1',
      detach: true,
    })) {
      out.push(event)
    }

    expect(out).toEqual([
      {
        type: 'result',
        data: {
          response: 'cached answer',
          tokenUsage: { inputTokens: 21, outputTokens: 4 },
          finalText: 'cached answer',
          sessionId: 'thread-1',
          executionId: 'exec-1',
        },
      },
      {
        type: 'done',
        data: {
          sessionId: 'thread-1',
          executionId: 'exec-1',
          status: 'completed',
          outcome: { type: 'completed' },
        },
      },
    ])
    expect(findCompletedTurn).toHaveBeenCalledWith('exec-1', { sessionId: 'thread-1' })
    expect(box.streamPrompt).not.toHaveBeenCalled()
  })

  it('omits the model when provider resolution yields nothing', async () => {
    async function* events() {
      yield { type: 'result' }
    }
    const box = fakeBox({ streamPrompt: vi.fn().mockReturnValue(events()) })
    const bare = shellFor({ apiKey: 'k', baseUrl: 'https://s' })
    for await (const _ of streamSandboxPrompt(bare, box, 'hi')) void _
    const [, opts] = (box.streamPrompt as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect(opts.backend.model).toBeUndefined()
  })

  it('forwards a PromptInputPart[] message to box.streamPrompt with history folded into the text part', async () => {
    async function* events() {
      yield { type: 'result' }
    }
    const box = fakeBox({ streamPrompt: vi.fn().mockReturnValue(events()) })
    const parts: PromptInputPart[] = [
      { type: 'image', url: 'https://img/1.png' },
      { type: 'text', text: 'describe this' },
    ]
    for await (const _ of streamSandboxPrompt(shell(), box, parts, {
      history: [{ role: 'assistant', content: 'prior' }],
    })) {
      void _
    }
    const [prompt] = (box.streamPrompt as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect(Array.isArray(prompt)).toBe(true)
    expect(prompt).toEqual([
      { type: 'image', url: 'https://img/1.png' },
      { type: 'text', text: 'Assistant: prior\n\nUser: describe this' },
    ])
  })
})

describe('runSandboxPrompt text aggregation', () => {
  const shell = () =>
    shellFor(
      { apiKey: 'k', baseUrl: 'https://s' },
      {
        provider: {
          apiKey: 'router-key',
          providerName: 'openai-compat',
          defaultModel: 'gpt-x',
          routerBaseUrl: 'https://router',
        },
        profile: () => PROFILE,
      },
    )

  const boxYielding = (events: unknown[]) => {
    async function* gen() {
      for (const e of events) yield e
    }
    return fakeBox({ streamPrompt: vi.fn().mockReturnValue(gen()) })
  }

  const textDelta = (id: string, delta: string) => ({
    type: 'message.part.updated',
    data: { part: { id, type: 'text' }, delta },
  })
  const textSnapshot = (id: string, text: string) => ({
    type: 'message.part.updated',
    data: { part: { id, type: 'text', text } },
  })

  it('keeps every delta of a delta-streamed answer that carries no result receipt', async () => {
    // The run/stream lane emits explicit deltas. Dropping the first one silently
    // truncates the answer's opening token — a wrong-but-plausible string, the
    // worst failure shape for an unattended cron/judge turn.
    const box = boxYielding([
      textDelta('p1', 'Hello'),
      textDelta('p1', ' brave'),
      textDelta('p1', ' world'),
      { type: 'done', data: { status: 'completed' } },
    ])
    await expect(runSandboxPrompt(shell(), box, 'greet me')).resolves.toBe('Hello brave world')
  })

  it('drops a harness echo of the dispatched prompt without positional guessing', async () => {
    // The echo is identified by CONTENT, not by "it arrived first": a lane that
    // emits the answer before the echo, or emits no echo at all, must still be right.
    const box = boxYielding([
      textSnapshot('echo', 'greet me'),
      textDelta('p1', 'Hello'),
      textDelta('p1', ' world'),
      { type: 'done', data: { status: 'completed' } },
    ])
    await expect(runSandboxPrompt(shell(), box, 'greet me')).resolves.toBe('Hello world')
  })

  it('drops an echo of the HISTORY-FOLDED prompt, which is what the harness actually received', async () => {
    // streamSandboxPrompt dispatches flattenHistory(message, history); an echo
    // replays that folded string, not the raw message.
    const folded = 'Assistant: prior\n\nUser: greet me'
    const box = boxYielding([textSnapshot('echo', folded), textDelta('p1', 'Hi there'), { type: 'done', data: { status: 'completed' } }])
    await expect(
      runSandboxPrompt(shell(), box, 'greet me', {
        history: [{ role: 'assistant', content: 'prior' }],
      }),
    ).resolves.toBe('Hi there')
  })

  it('drops the echo even when it arrives AFTER the answer', async () => {
    // Ordering is not a contract. A positional "skip the first text part" rule
    // returns the prompt itself here.
    const box = boxYielding([
      textDelta('p1', 'Hello'),
      textDelta('p1', ' world'),
      textSnapshot('echo', 'greet me'),
      { type: 'done', data: { status: 'completed' } },
    ])
    await expect(runSandboxPrompt(shell(), box, 'greet me')).resolves.toBe('Hello world')
  })

  it('does not let a later text part clobber an earlier one on the delta lane', async () => {
    const box = boxYielding([
      textDelta('p1', 'thinking out loud'),
      textDelta('p2', 'the answer is 42'),
      { type: 'done', data: { status: 'completed' } },
    ])
    await expect(runSandboxPrompt(shell(), box, 'q')).resolves.toBe('the answer is 42')
  })

  it('prefers the result receipt over accumulated parts', async () => {
    const box = boxYielding([
      textDelta('p1', 'partial'),
      { type: 'result', data: { finalText: 'authoritative answer' } },
    ])
    await expect(runSandboxPrompt(shell(), box, 'q')).resolves.toBe('authoritative answer')
  })

  it('ignores a blank result receipt and falls back to the streamed text', async () => {
    const box = boxYielding([
      textDelta('p1', 'streamed answer'),
      { type: 'result', data: { finalText: '   ' } },
    ])
    await expect(runSandboxPrompt(shell(), box, 'q')).resolves.toBe('streamed answer')
  })

  it('accumulates the snapshot lane, where each update re-sends the whole part', async () => {
    const box = boxYielding([
      textSnapshot('p1', 'Hel'),
      textSnapshot('p1', 'Hello wor'),
      textSnapshot('p1', 'Hello world'),
      { type: 'done', data: { status: 'completed' } },
    ])
    await expect(runSandboxPrompt(shell(), box, 'q')).resolves.toBe('Hello world')
  })

  it('is a thin wrapper over collectSandboxPromptText — same events, same answer', async () => {
    // The aggregation is reusable on ANY generator; a product that wraps
    // streamSandboxPrompt to mount per-turn MCP still gets the identical result
    // without forking this logic. That fork is what shipped the bug three times.
    const events = [
      textSnapshot('echo', 'greet me'),
      textDelta('p1', 'Hello'),
      textDelta('p1', ' world'),
      { type: 'done', data: { status: 'completed' } },
    ]
    async function* standalone() {
      for (const e of events) yield e
    }
    const observed: unknown[] = []
    await expect(collectSandboxPromptText(standalone(), 'greet me', undefined, (event) => observed.push(event))).resolves.toBe(
      await runSandboxPrompt(shell(), boxYielding(events), 'greet me'),
    )
    // A product streams progress from the same pass: every raw event, in order, echo included.
    expect(observed).toEqual(events)
  })

  it('refuses a stream that ends without a result or terminal confirmation', async () => {
    const box = boxYielding([textDelta('p1', 'unfinished')])
    await expect(runSandboxPrompt(shell(), box, 'q')).rejects.toMatchObject({ code: 'sandbox_unconfirmed' })
  })

  it('collectSandboxPromptText drops an echo of the folded prompt when given the history', async () => {
    async function* standalone() {
      yield textSnapshot('echo', 'Assistant: prior\n\nUser: greet me')
      yield textDelta('p1', 'Hi')
    }
    await expect(
      collectSandboxPromptText(standalone(), 'greet me', [{ role: 'assistant', content: 'prior' }]),
    ).resolves.toBe('Hi')
  })
})

describe('pure seam helpers', () => {
  it('builds the standard strict product egress policy from a public origin', () => {
    expect(buildProductEgressPolicy('https://Legal.Tangle.Tools/app', [
      'www.irs.gov',
      'WWW.IRS.GOV.',
    ])).toEqual({
      mode: 'strict',
      allowDomains: ['legal.tangle.tools', 'models.dev', 'www.irs.gov'],
      includeImplicitDomains: false,
    })
  })

  it.each([
    'ftp://legal.tangle.tools',
    'not a URL',
  ])('rejects a non-web product origin: %s', (origin) => {
    expect(() => buildProductEgressPolicy(origin)).toThrow(/http or https|Invalid URL/)
  })

  it.each(['https://evil.example', '*', 'bar.*.com', 'foo..com'])('rejects malformed extra domains instead of widening the policy: %s', (domain) => {
    expect(() => buildProductEgressPolicy('https://legal.tangle.tools', [domain])).toThrow('hostname or wildcard')
  })

  it('mergeExtraMcp throws on a collision with app-tool or base profile servers', () => {
    const appTool: Record<string, AgentProfileMcpServer> = {
      'app-propose': {} as AgentProfileMcpServer,
    }
    expect(() =>
      mergeExtraMcp(appTool, {}, { 'app-propose': {} as AgentProfileMcpServer }),
    ).toThrow(/collides/)
    expect(() =>
      mergeExtraMcp({}, { base: {} as AgentProfileMcpServer }, { base: {} as AgentProfileMcpServer }),
    ).toThrow(/collides/)
  })
})

describe('secret CRUD typed outcomes', () => {
  function store(over: Partial<SecretStore> = {}): SecretStore {
    return {
      create: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
      ...over,
    }
  }

  it('storeSecret falls back to update on create conflict', async () => {
    const s = store({ create: vi.fn().mockRejectedValue(new Error('exists')) })
    const r = await storeSecret(s, 'N', 'v')
    expect(r.succeeded).toBe(true)
    expect(s.update).toHaveBeenCalledWith('N', 'v')
  })

  it('storeSecret returns a typed failure when both create and update fail', async () => {
    const s = store({
      create: vi.fn().mockRejectedValue(new Error('c')),
      update: vi.fn().mockRejectedValue(new Error('u')),
    })
    const r = await storeSecret(s, 'N', 'v')
    expect(r.succeeded).toBe(false)
    if (!r.succeeded) expect(r.error.message).toContain('Failed to store sandbox secret N')
  })

  it('storeSecret reports that a failed replacement leaves the previous value live', async () => {
    const s = store({
      create: vi.fn().mockRejectedValue(new Error('c')),
      update: vi.fn().mockRejectedValue(new Error('u')),
    })
    const r = await storeSecret(s, 'N', 'v')
    expect(r.succeeded).toBe(false)
    if (!r.succeeded) expect(r.error.message).toContain('previous value remains live')
  })

  it('secretStoreFromClient replaces in place, fenced by the row updatedAt', async () => {
    secretsListMock.mockResolvedValue([
      { name: 'N', createdAt: new Date(0), updatedAt: new Date(1_700_000_000_000) },
    ])
    const s = secretStoreFromClient(shellFor({ apiKey: 'k1', baseUrl: 'https://s' }))
    await s.update('N', 'v')
    expect(secretsUpdateMock).toHaveBeenCalledWith('N', 'v', {
      expectedUpdatedAt: new Date(1_700_000_000_000).toISOString(),
    })
    expect(secretsDeleteMock).not.toHaveBeenCalled()
  })

  it('secretStoreFromClient creates when the row is absent', async () => {
    secretsListMock.mockResolvedValue([])
    const s = secretStoreFromClient(shellFor({ apiKey: 'k1', baseUrl: 'https://s' }))
    await s.update('N', 'v')
    expect(secretsCreateMock).toHaveBeenCalledWith('N', 'v')
  })

  it('deleteSecret returns a typed failure rather than swallowing', async () => {
    const s = store({ delete: vi.fn().mockRejectedValue(new Error('nope')) })
    const r = await deleteSecret(s, 'N')
    expect(r.succeeded).toBe(false)
  })
})

describe('mintSandboxScopedToken', () => {
  it('delegates to box.mintScopedToken and returns a typed token outcome', async () => {
    const expiresAt = new Date(1_700_000_000_000)
    const box = {
      mintScopedToken: vi.fn().mockResolvedValue({ token: 't', expiresAt, scope: 'project' }),
    } as unknown as SandboxInstance
    const r = await mintSandboxScopedToken(box, { scope: 'project', ttlMinutes: 10 })
    expect(r.succeeded).toBe(true)
    if (r.succeeded) {
      expect(r.value.token).toBe('t')
      expect(r.value.scope).toBe('project')
      expect(r.value.expiresAt).toBe(expiresAt)
    }
    expect((box.mintScopedToken as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith({
      scope: 'project',
      ttlMinutes: 10,
    })
  })

  it('returns a typed failure when the SDK call throws', async () => {
    const box = {
      mintScopedToken: vi.fn().mockRejectedValue(new Error('forbidden (403)')),
    } as unknown as SandboxInstance
    const r = await mintSandboxScopedToken(box, {
      scope: 'session',
      sessionId: 'browser-session',
      runtimeSessionId: 'runtime-session',
    })
    expect(r.succeeded).toBe(false)
    if (!r.succeeded) expect(r.error.message).toContain('403')
  })
})

describe('provision S-cost gates', () => {
  it('assertEnvWithinLimits REDS on a single env value over the per-entry cap, naming the variable', () => {
    expect(() =>
      assertEnvWithinLimits({ SMALL: 'ok', OPENCODE_CONFIG_CONTENT: 'x'.repeat(ENV_VALUE_MAX_BYTES) }),
    ).toThrow(/OPENCODE_CONFIG_CONTENT is \d+ bytes[\s\S]*MAX_ARG_STRLEN/)
  })

  it('assertEnvWithinLimits REDS on total env size over the block cap, naming the largest entry', () => {
    const env: Record<string, string> = {}
    for (let i = 0; i < 4; i += 1) env[`VAR_${i}`] = 'x'.repeat(60_000)
    env.VAR_3 = 'x'.repeat(61_000)
    expect(() => assertEnvWithinLimits(env)).toThrow(
      new RegExp(`env block is \\d+ bytes total — over the ${ENV_TOTAL_MAX_BYTES}-byte gate[\\s\\S]*VAR_3`),
    )
  })

  it('assertEnvWithinLimits passes a normal env untouched', () => {
    expect(() => assertEnvWithinLimits({ WORKSPACE_ID: 'w1', NODE_ENV: 'test' })).not.toThrow()
  })

  it('assertProvisionPayloadWithinCap REDS over 240KB with a per-section breakdown and the defer hint', () => {
    const payload = {
      env: { WORKSPACE_ID: 'w1' },
      secrets: ['SECRET_A'],
      backend: {
        profile: {
          name: 'big',
          resources: {
            files: [
              { path: 'corpus.md', resource: { kind: 'inline', name: 'corpus', content: 'x'.repeat(280_000) } },
            ],
          },
        } as AgentProfile,
      },
    }
    expect(() => assertProvisionPayloadWithinCap(payload)).toThrow(
      new RegExp(
        `payload is \\d+ bytes — over the ${PROVISION_PAYLOAD_MAX_BYTES}-byte gate` +
          `[\\s\\S]*profile=\\d+B \\(files=\\d+B\\), env=\\d+B, secrets=\\d+B` +
          `[\\s\\S]*deferProfileFiles: true or move content to resources`,
      ),
    )
  })

  it('assertProvisionPayloadWithinCap passes an under-cap payload', () => {
    expect(() =>
      assertProvisionPayloadWithinCap({ env: { A: 'a' }, secrets: [], backend: { profile: PROFILE } }),
    ).not.toThrow()
  })

  it('ensureWorkspaceSandbox rejects an over-cap payload BEFORE the create POST', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox())
    const bigProfile: AgentProfile = {
      name: 'big',
      resources: {
        files: [
          { path: 'corpus.md', resource: { kind: 'inline', name: 'corpus', content: 'x'.repeat(280_000) } },
        ],
      },
    } as AgentProfile
    await expect(
      ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'https://s' }, { profile: () => bigProfile }), {
        workspaceId: 'w1',
        harness: 'opencode',
      }),
    ).rejects.toThrow(/over the 240000-byte gate[\s\S]*deferProfileFiles/)
    expect(createMock).not.toHaveBeenCalled()
  })

  it('ensureWorkspaceSandbox rejects an E2BIG-class env var BEFORE the create POST', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox())
    await expect(
      ensureWorkspaceSandbox(
        shellFor(
          { apiKey: 'k', baseUrl: 'https://s' },
          { env: async () => ({ OPENCODE_CONFIG_CONTENT: 'x'.repeat(130_000) }) },
        ),
        { workspaceId: 'w1', harness: 'opencode' },
      ),
    ).rejects.toThrow(/OPENCODE_CONFIG_CONTENT/)
    expect(createMock).not.toHaveBeenCalled()
  })

  // The prompt budget is a SEPARATE gate from the payload cap, and this is the
  // arithmetic that proves it has to be: the 122,659-byte prompt behind the
  // empty-answer incident is half the 240,000-byte payload cap, so the payload
  // gate is silent on it. `composeAgentProfile` is opt-in — tax-agent has zero
  // call sites and creative-agent keeps its real prompt on the PER-TURN backend
  // — so the shell has to run the gate itself.
  const incidentPrompt = 'x'.repeat(122_659)
  const bigPromptProfile = { name: 'big-prompt', prompt: { systemPrompt: incidentPrompt } } as AgentProfile

  it('the payload gate alone does NOT catch the incident prompt — the size that produced empty answers is half the payload cap', () => {
    expect(() =>
      assertProvisionPayloadWithinCap({ env: {}, secrets: [], backend: { profile: bigPromptProfile } }),
    ).not.toThrow()
  })

  it('ensureWorkspaceSandbox rejects an over-budget system prompt BEFORE the create POST', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox())
    await expect(
      ensureWorkspaceSandbox(
        shellFor({ apiKey: 'k', baseUrl: 'https://s' }, { profile: () => bigPromptProfile }),
        { workspaceId: 'w1', harness: 'opencode' },
      ),
    ).rejects.toThrow(/provision profile systemPrompt for box-w1 is 122659 bytes — over the 40000-byte budget/)
    expect(createMock).not.toHaveBeenCalled()
  })

  it('streamSandboxPrompt rejects an over-budget PER-TURN prompt before opening the stream', async () => {
    const streamPrompt = vi.fn()
    const box = fakeBox({ streamPrompt })
    const shell = shellFor({ apiKey: 'k', baseUrl: 'https://s' }, { profile: () => bigPromptProfile })
    await expect(async () => {
      for await (const _ of streamSandboxPrompt(shell, box, 'go', { sessionId: 's1' })) void _
    }).rejects.toThrow(/streamSandboxPrompt profile systemPrompt is 122659 bytes/)
    expect(streamPrompt).not.toHaveBeenCalled()
  })

  it('driveSandboxTurn rejects an over-budget prompt before dispatching the autonomous turn', async () => {
    const driveTurn = vi.fn()
    const box = fakeBox({ driveTurn })
    const shell = shellFor({ apiKey: 'k', baseUrl: 'https://s' }, { profile: () => bigPromptProfile })
    await expect(driveSandboxTurn(shell, box, 'go', { sessionId: 's1' })).rejects.toThrow(
      /driveSandboxTurn profile systemPrompt is 122659 bytes/,
    )
    expect(driveTurn).not.toHaveBeenCalled()
  })

  it('a product that must ship a big prompt opts out through the shell budget seam, with a written reason', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox())
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await ensureWorkspaceSandbox(
      shellFor(
        { apiKey: 'k', baseUrl: 'https://s' },
        {
          profile: () => bigPromptProfile,
          promptBudget: { warnOnly: true, overBudgetReason: 'statutory text the agent must obey verbatim' },
        },
      ),
      { workspaceId: 'w1', harness: 'opencode' },
    )
    expect(createMock).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toMatch(/over the 40000-byte budget/)
    warn.mockRestore()
  })

  it('weakening the budget WITHOUT a written reason is itself rejected', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox())
    await expect(
      ensureWorkspaceSandbox(
        shellFor(
          { apiKey: 'k', baseUrl: 'https://s' },
          { profile: () => bigPromptProfile, promptBudget: { warnOnly: true } },
        ),
        { workspaceId: 'w1', harness: 'opencode' },
      ),
    ).rejects.toThrow(/without an overBudgetReason/)
    expect(createMock).not.toHaveBeenCalled()
  })

  it('a normal profile passes every choke point untouched', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox())
    const shell = shellFor({ apiKey: 'k', baseUrl: 'https://s' })
    await expect(
      ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' }),
    ).resolves.toBeDefined()
    const box = fakeBox({ driveTurn: vi.fn().mockResolvedValue({ state: 'completed' }) })
    await expect(driveSandboxTurn(shell, box, 'go', { sessionId: 's1' })).resolves.toMatchObject({
      succeeded: true,
    })
  })
})

describe('ensureWorkspaceSandbox — new seams', () => {
  beforeEach(() => {
    resetClientCache()
    listMock.mockReset()
    createMock.mockReset()
    getMock.mockReset()
    sandboxCtor.mockReset()
  })

  it.each([undefined, 100, 600_000])('reuses a healthy idle runtime without requiring a CLI process (%s)', async (execTimeoutMs) => {
    const exec = vi.fn(async (command: string) => ({
      stdout: command === 'echo alive' ? 'alive\n' : 'no-sidecar\n',
      stderr: '', exitCode: 0,
    }))
    const running = fakeBox({ name: 'box-w1', exec })
    listMock.mockResolvedValue([running])
    const box = await ensureWorkspaceSandbox(
      shellFor({ apiKey: 'k', baseUrl: 'u' }, { livenessProbe: { execTimeoutMs } }),
      { workspaceId: 'w1', harness: 'opencode' },
    )
    expect(box).toBe(running)
    expect(exec).toHaveBeenCalledExactlyOnceWith('echo alive', { timeoutMs: execTimeoutMs ?? 5000 })
    expect(running.stop).not.toHaveBeenCalled()
    expect(running.resume).not.toHaveBeenCalled()
  })

  it.each([NaN, Infinity, -1, 0, 99, 100.5, 600_001])('rejects invalid probe timeout %s before lifecycle mutation', async (execTimeoutMs) => {
    const running = fakeBox({ name: 'box-w1', exec: vi.fn(), stop: vi.fn() })
    listMock.mockResolvedValue([running])
    await expect(ensureWorkspaceSandbox(
      shellFor({ apiKey: 'k', baseUrl: 'u' }, { livenessProbe: { execTimeoutMs } }),
      { workspaceId: 'w1', harness: 'opencode', forceNew: true },
    )).rejects.toThrow('livenessProbe.execTimeoutMs must be an integer between 100 and 600000')
    expect(listMock).not.toHaveBeenCalled()
    expect(running.exec).not.toHaveBeenCalled()
    expect(running.stop).not.toHaveBeenCalled()
    expect(running.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('reuses a recent liveness verification and probes again after the default TTL', async () => {
    vi.useFakeTimers({ now: 10_000 })
    try {
      const exec = vi.fn().mockImplementation(async () => ({
        stdout: 'alive\n',
        exitCode: 0,
      }))
      const getEgress = vi.fn().mockResolvedValue({
        policy: { mode: 'open' },
        source: 'sandbox',
      })
      const bootstrap = vi.fn().mockResolvedValue({ succeeded: true, value: undefined })
      const running = fakeBox({
        name: 'box-w1',
        exec,
        status: 'running',
        startedAt: new Date('2026-10-11T12:00:00.000Z'),
        egress: { get: getEgress, update: vi.fn() },
      } as unknown as Partial<SandboxInstance>)
      listMock.mockResolvedValue([running])
      getMock.mockResolvedValue(running)
      const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
        livenessProbe: {},
        egressPolicy: { mode: 'open' },
        bootstrap,
      })

      await ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })
      await vi.advanceTimersByTimeAsync(10 * 60_000 - 1)
      await ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })

      expect(exec).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(2)
      await ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })

      expect(exec).toHaveBeenCalledTimes(2)
      expect(getEgress).toHaveBeenCalledTimes(2)
      expect(bootstrap).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reuses an open box that still carries the domain list from its strict days', async () => {
    // The platform keeps `allowDomains` attached after a migration to open.
    // The field is ignored in open mode, so the box already has the policy
    // asked for; comparing the list refused every reuse of Casework's
    // production box on 2026-09-13.
    const getEgress = vi.fn().mockResolvedValue({
      policy: { mode: 'open', allowDomains: ['models.dev', 'legal.underwriting.tangle.tools'], includeImplicitDomains: false },
      source: 'sandbox',
    })
    const update = vi.fn()
    const running = fakeBox({
      name: 'box-w1',
      exec: vi.fn().mockResolvedValue({ stdout: 'alive\n', exitCode: 0 }),
      egress: { get: getEgress, update },
    } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      egressPolicy: { mode: 'open' },
      migrateEgressPolicy: true,
      bootstrap: vi.fn().mockResolvedValue({ succeeded: true, value: undefined }),
    })

    await expect(ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })).resolves.toBeDefined()
    expect(update).not.toHaveBeenCalled()
  })

  it('lets dispatch fail loud when a cached box dies without deleting the workspace', async () => {
    let alive = true
    const del = vi.fn().mockResolvedValue(undefined)
    const exec = vi.fn().mockImplementation(async () => {
      if (!alive) throw new Error('sandbox is gone')
      return {
        stdout: 'alive\n',
        exitCode: 0,
      }
    })
    const streamPrompt = vi.fn(async function* () {
      throw new Error('dispatch connection refused')
    })
    const running = fakeBox({
      name: 'box-w1',
      delete: del,
      exec,
      streamPrompt,
      status: 'running',
      startedAt: new Date('2026-10-11T12:00:00.000Z'),
    } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])
    getMock.mockResolvedValue(running)
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      livenessProbe: { cacheTtlMs: 60_000 },
    })

    await ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })
    alive = false
    const cached = await ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })

    expect(exec).toHaveBeenCalledTimes(1)
    await expect(cached.streamPrompt('hello').next()).rejects.toThrow('dispatch connection refused')
    expect(del).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('liveness probe restarts an unresponsive running box in place — never deletes (#299)', async () => {
    let restarted = false
    const del = vi.fn().mockResolvedValue(undefined)
    const dead = fakeBox({
      name: 'box-w1',
      delete: del,
      exec: vi.fn().mockImplementation(async () =>
        restarted
          ? { stdout: 'alive', exitCode: 0 }
          : { stdout: '', exitCode: 1 },
      ),
      stop: vi.fn().mockImplementation(async () => {
        restarted = true
      }),
    })
    listMock.mockImplementation(({ status }: { status: string }) =>
      status === 'running' ? Promise.resolve([dead]) : Promise.resolve([]),
    )
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      livenessProbe: {},
    })
    const box = await ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })
    expect(dead.exec).toHaveBeenCalledWith('echo alive', { timeoutMs: 5000 })
    expect(dead.stop).toHaveBeenCalledOnce()
    expect(dead.resume).toHaveBeenCalledOnce()
    expect(box).toBe(dead)
    expect(del).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('resumes a stopped box from snapshot instead of creating', async () => {
    const resume = vi.fn().mockResolvedValue(undefined)
    const waitFor = vi.fn()
    const stopped = fakeBox({
      name: 'box-w1',
      resume,
      waitFor,
      exec: vi.fn().mockResolvedValue({ stdout: 'alive', exitCode: 0 }),
    })
    listMock.mockImplementation(({ status }: { status: string }) =>
      status === 'running'
        ? Promise.resolve([])
        : status === 'stopped'
          ? Promise.resolve([stopped])
          : Promise.resolve([]),
    )
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      livenessProbe: {},
      provisionTimeoutMs: 91_234,
    })
    const box = await ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })
    expect(resume).toHaveBeenCalledWith({ timeoutMs: 91_234 })
    expect(waitFor).toHaveBeenCalledWith('running', { timeoutMs: 91_234 })
    expect(createMock).not.toHaveBeenCalled()
    expect(box).toBe(stopped)
  })

  it('reports the resume of a stopped box as a container-start step', async () => {
    const stopped = fakeBox({
      name: 'box-w1',
      resume: vi.fn().mockResolvedValue(undefined),
      waitFor: vi.fn(),
      exec: vi.fn().mockResolvedValue({ stdout: 'alive', exitCode: 0 }),
    })
    listMock.mockImplementation(({ status }: { status: string }) =>
      Promise.resolve(status === 'stopped' ? [stopped] : []),
    )
    const events: Array<{ step: string; status: string }> = []
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { livenessProbe: {} })

    await ensureWorkspaceSandbox(shell, {
      workspaceId: 'w1', harness: 'opencode', onProgress: (event) => { events.push({ step: event.step, status: event.status }) },
    })

    expect(events).toEqual([
      { step: 'container-start', status: 'started' },
      { step: 'container-start', status: 'completed' },
    ])
  })

  it('rejects an egress mismatch after resume without updating or deleting the box', async () => {
    const get = vi.fn().mockResolvedValue({
      policy: { mode: 'open' },
      source: 'platform',
    })
    const update = vi.fn()
    const stopped = fakeBox({
      name: 'box-w1',
      egress: { get, update },
    } as unknown as Partial<SandboxInstance>)
    listMock.mockImplementation(({ status }: { status: string }) =>
      Promise.resolve(status === 'stopped' ? [stopped] : []),
    )
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      egressPolicy: {
        mode: 'strict',
        allowDomains: ['relationships.example.com'],
      },
    })

    await expect(ensureWorkspaceSandbox(shell, {
      workspaceId: 'w1',
      harness: 'opencode',
    })).rejects.toMatchObject({
      name: 'SandboxEgressPolicyMismatchError',
      stage: 'resumed',
      boxName: 'box-w1',
      currentPolicy: { mode: 'open' },
      currentSource: 'platform',
      desiredPolicy: {
        mode: 'strict',
        allowDomains: ['relationships.example.com'],
      },
    })

    expect(stopped.resume).toHaveBeenCalledOnce()
    expect(get).toHaveBeenCalledOnce()
    expect(update).not.toHaveBeenCalled()
    expect(stopped.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('preserves a typed egress recovery error from a stopped-box resume', async () => {
    class EgressProxyRecoveryError extends Error {
      readonly code = 'EGRESS_PROXY_RECOVERY_REQUIRED'
      readonly status = 409
      readonly phase = 'egress_proxy_recovery'

      constructor() {
        super('Egress proxy recovery required')
        this.name = 'EgressProxyRecoveryError'
      }
    }

    const error = new EgressProxyRecoveryError()
    const stopped = fakeBox({
      name: 'box-w1',
      resume: vi.fn().mockRejectedValue(error),
    })
    listMock.mockImplementation(({ status }: { status: string }) =>
      Promise.resolve(status === 'stopped' ? [stopped] : []),
    )

    await expect(
      ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }), {
        workspaceId: 'w1',
        harness: 'opencode',
      }),
    ).rejects.toBe(error)

    expect(stopped.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('leaves an unbringable box alone by default, because replacing it is a delete', async () => {
    const stopped = fakeBox({
      name: 'box-w1',
      stop: vi.fn().mockRejectedValue(new Error('driver does not support stop')),
      resume: vi.fn().mockResolvedValue(undefined),
    })
    listMock.mockImplementation(({ status }: { status: string }) =>
      Promise.resolve(status === 'running' ? [stopped] : []),
    )

    await expect(
      ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }, {
        livenessProbe: {},
      }), { workspaceId: 'w1', harness: 'opencode' }),
    ).rejects.toMatchObject({ name: 'SandboxRecoveryFailedError' })

    expect(stopped.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('replaces an unbringable box once when the shell says the box is rebuildable', async () => {
    const stopped = fakeBox({
      name: 'box-w1',
      stop: vi.fn().mockRejectedValue(new Error('driver does not support stop')),
      resume: vi.fn().mockResolvedValue(undefined),
    })
    let call = 0
    listMock.mockImplementation(({ status }: { status: string }) => {
      call += 1
      // First provisioning attempt finds the dead box; the forceNew retry
      // deletes it, so the second attempt finds nothing and creates.
      return Promise.resolve(status === 'running' && call <= 2 ? [stopped] : [])
    })
    const created = fakeBox({ name: 'box-w1' })
    createMock.mockResolvedValue(created)

    const box = await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      replaceUnbringableBox: true,
      livenessProbe: {},
    }), { workspaceId: 'w1', harness: 'opencode' })

    expect(stopped.delete).toHaveBeenCalledOnce()
    expect(createMock).toHaveBeenCalledOnce()
    expect(box).toBe(created)
  })

  it('does not replace a second time — the retry runs with forceNew, so it cannot recurse', async () => {
    const dead = fakeBox({
      name: 'box-w1',
      stop: vi.fn().mockRejectedValue(new Error('driver does not support stop')),
      resume: vi.fn().mockResolvedValue(undefined),
    })
    listMock.mockImplementation(({ status }: { status: string }) =>
      Promise.resolve(status === 'running' ? [dead] : []),
    )
    // The one replacement attempt fails outright. Its error must surface as-is:
    // swallowing it to try again is how a bounded retry becomes a loop.
    const createFailure = new Error('no capacity anywhere in the fleet')
    createMock.mockRejectedValue(createFailure)

    await expect(
      ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }, {
        replaceUnbringableBox: true,
        livenessProbe: {},
      }), { workspaceId: 'w1', harness: 'opencode' }),
    ).rejects.toBe(createFailure)

    expect(dead.delete).toHaveBeenCalledOnce()
    expect(createMock).toHaveBeenCalledOnce()
  })

  it('preserves a generic stopped-box resume error instead of creating', async () => {
    const error = new Error('resume unavailable')
    const stopped = fakeBox({
      name: 'box-w1',
      resume: vi.fn().mockRejectedValue(error),
    })
    listMock.mockImplementation(({ status }: { status: string }) =>
      Promise.resolve(status === 'stopped' ? [stopped] : []),
    )

    await expect(
      ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }), {
        workspaceId: 'w1',
        harness: 'opencode',
      }),
    ).rejects.toBe(error)

    expect(stopped.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('preserves request context when a stopped box lost its backing container', async () => {
    const error = Object.assign(new Error(
      'Failed to resume project: Failed to start container 0c44dc7e5f62: '
      + 'Host-agent startContainer failed (404): {"error":"Container not found","code":"NOT_FOUND"}',
    ), {
      name: 'ServerError',
      code: 'SERVER_ERROR',
      status: 500,
    })
    const stopped = fakeBox({
      id: 'sandbox-stale',
      name: 'box-w1',
      resume: vi.fn().mockRejectedValue(error),
    })
    const replacement = fakeBox({ id: 'sandbox-new', name: 'box-w1:recovered' })
    const recoverStoppedSandbox = vi.fn(async () => ({
      succeeded: true as const,
      value: { replacementBoxKey: 'box-w1:recovered', restore: null },
    }))
    listMock.mockImplementation(({ status }: { status: string }) =>
      Promise.resolve(status === 'stopped' ? [stopped] : []),
    )
    createMock.mockResolvedValue(replacement)

    const box = await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      recoverStoppedSandbox,
    }), { workspaceId: 'w1', harness: 'opencode' })

    expect(box).toBe(replacement)
    expect(recoverStoppedSandbox).toHaveBeenCalledWith(expect.objectContaining({
      box: stopped,
      boxKey: 'box-w1',
      error: expect.objectContaining({
        message: error.message,
        cause: error,
        name: 'ServerError',
        code: 'SERVER_ERROR',
        status: 500,
        origin: 'sandbox-api',
        endpoint: '/v1/sandboxes/sandbox-stale/resume',
      }),
    }))
    expect(stopped.delete).not.toHaveBeenCalled()
    expect(createMock).toHaveBeenCalledOnce()
  })

  it('passes a typed backing-container failure through without a string wrapper', async () => {
    const error = Object.assign(new Error('Backing container is missing'), {
      name: 'ServerError',
      code: 'BACKING_CONTAINER_MISSING',
      status: 500,
      origin: 'sandbox-api',
      endpoint: '/v1/sandboxes/sandbox-stale/resume',
    })
    const stopped = fakeBox({
      id: 'sandbox-stale',
      name: 'box-w1',
      resume: vi.fn().mockRejectedValue(error),
    })
    const replacement = fakeBox({ id: 'sandbox-new', name: 'box-w1:recovered' })
    const recoverStoppedSandbox = vi.fn(async () => ({
      succeeded: true as const,
      value: { replacementBoxKey: 'box-w1:recovered', restore: null },
    }))
    listMock.mockImplementation(({ status }: { status: string }) =>
      Promise.resolve(status === 'stopped' ? [stopped] : []),
    )
    createMock.mockResolvedValue(replacement)

    const box = await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      recoverStoppedSandbox,
    }), { workspaceId: 'w1', harness: 'opencode' })

    expect(box).toBe(replacement)
    expect(recoverStoppedSandbox).toHaveBeenCalledWith(expect.objectContaining({
      error,
    }))
    expect(stopped.delete).not.toHaveBeenCalled()
    expect(createMock).toHaveBeenCalledOnce()
  })

  it('lets product recovery choose deletion, restore, and a fresh create identity', async () => {
    const error = new Error('resume unavailable')
    const stopped = fakeBox({
      name: 'box-w1',
      resume: vi.fn().mockRejectedValue(error),
    })
    const recovered = fakeBox({ name: 'box-w1-recovery' })
    const restore = { fromSnapshot: 'snapshot-1', fromSandboxId: stopped.id }
    const recoverStoppedSandbox = vi.fn(async (failure: { box: SandboxInstance }) => {
      await failure.box.delete()
      return {
        succeeded: true as const,
        value: {
          replacementBoxKey: 'box-w1-recovery',
          restore,
        },
      }
    })
    listMock.mockImplementation(({ status }: { status: string }) =>
      Promise.resolve(status === 'stopped' ? [stopped] : []),
    )
    createMock.mockResolvedValue(recovered)

    await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      recoverStoppedSandbox,
    }), { workspaceId: 'w1', harness: 'opencode' })

    expect(recoverStoppedSandbox).toHaveBeenCalledWith(expect.objectContaining({
      box: stopped,
      error,
      boxKey: 'box-w1',
      scope: { workspaceId: 'w1' },
    }))
    expect(stopped.delete).toHaveBeenCalledOnce()
    expect(createMock).toHaveBeenCalledOnce()
    expect(createMock.mock.calls[0]![0]).toMatchObject({
      name: 'box-w1-recovery',
      idempotencyKey: 'box-w1-recovery',
      fromSnapshot: 'snapshot-1',
      fromSandboxId: stopped.id,
    })
  })

  it('lets product recovery decline and preserve the original resume error', async () => {
    const error = new Error('resume unavailable')
    const stopped = fakeBox({
      name: 'box-w1',
      resume: vi.fn().mockRejectedValue(error),
    })
    const recoverStoppedSandbox = vi.fn(async () => ({
      succeeded: true as const,
      value: null,
    }))
    listMock.mockImplementation(({ status }: { status: string }) =>
      Promise.resolve(status === 'stopped' ? [stopped] : []),
    )

    await expect(
      ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }, {
        recoverStoppedSandbox,
      }), { workspaceId: 'w1', harness: 'opencode' }),
    ).rejects.toBe(error)

    expect(stopped.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('preserves a failed product recovery outcome', async () => {
    const resumeError = new Error('resume unavailable')
    const recoveryError = new Error('snapshot failed')
    const stopped = fakeBox({
      name: 'box-w1',
      resume: vi.fn().mockRejectedValue(resumeError),
    })
    const recoverStoppedSandbox = vi.fn(async () => ({
      succeeded: false as const,
      error: recoveryError,
    }))
    listMock.mockImplementation(({ status }: { status: string }) =>
      Promise.resolve(status === 'stopped' ? [stopped] : []),
    )

    await expect(
      ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }, {
        recoverStoppedSandbox,
      }), { workspaceId: 'w1', harness: 'opencode' }),
    ).rejects.toBe(recoveryError)

    expect(stopped.delete).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('lets product recovery suppress a configured restore', async () => {
    const error = new Error('resume unavailable')
    const stopped = fakeBox({
      name: 'box-w1',
      resume: vi.fn().mockRejectedValue(error),
    })
    const recovered = fakeBox({ name: 'box-w1-recovery' })
    const recoverStoppedSandbox = vi.fn(async () => ({
      succeeded: true as const,
      value: { replacementBoxKey: 'box-w1-recovery', restore: null },
    }))
    listMock.mockImplementation(({ status }: { status: string }) =>
      Promise.resolve(status === 'stopped' ? [stopped] : []),
    )
    createMock.mockResolvedValue(recovered)

    await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      restore: () => ({ fromSnapshot: 'normal-snapshot', fromSandboxId: 'normal-sandbox' }),
      recoverStoppedSandbox,
    }), { workspaceId: 'w1', harness: 'opencode' })

    const payload = createMock.mock.calls[0]![0]
    expect(payload.fromSnapshot).toBeUndefined()
    expect(payload.fromSandboxId).toBeUndefined()
  })

  it('rejects stopped-box recovery that reuses the failed create identity', async () => {
    const error = new Error('resume unavailable')
    const stopped = fakeBox({
      name: 'box-w1',
      resume: vi.fn().mockRejectedValue(error),
    })
    const recoverStoppedSandbox = vi.fn(async () => ({
      succeeded: true as const,
      value: { replacementBoxKey: 'box-w1' },
    }))
    listMock.mockImplementation(({ status }: { status: string }) =>
      Promise.resolve(status === 'stopped' ? [stopped] : []),
    )

    await expect(
      ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }, {
        recoverStoppedSandbox,
      }), { workspaceId: 'w1', harness: 'opencode' }),
    ).rejects.toThrow(/fresh replacement box key/)

    expect(createMock).not.toHaveBeenCalled()
  })

  it('spreads storage + restore into the create payload', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox({ waitFor: vi.fn(), refresh: vi.fn(), connection: { runtimeUrl: 'x' } as never }))
    const storage = {
      type: 'r2' as const,
      bucket: 'b',
      endpoint: 'e',
      credentials: { accessKeyId: 'a', secretAccessKey: 's' },
      prefix: 'p/w1/',
    }
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      storage: () => storage,
      restore: () => ({ fromSnapshot: 'snap1', fromSandboxId: 'sb1' }),
      resumeStopped: false,
    })
    await ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })
    const payload = createMock.mock.calls[0]![0]
    expect(payload.storage).toEqual(storage)
    expect(payload.fromSnapshot).toBe('snap1')
    expect(payload.fromSandboxId).toBe('sb1')
    expect(payload.idempotencyKey).toBe('box-w1')
  })

  it('awaits an async restore only when a box is created, and never for a reused box', async () => {
    const restore = vi.fn(async () => ({ fromSnapshot: 'snap-lazy', fromSandboxId: 'sb-lazy' }))
    const running = fakeBox({ name: 'box-w1', metadata: { harness: 'opencode' } })
    listMock.mockResolvedValue([running])
    await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }, { restore }), { workspaceId: 'w1', harness: 'opencode' })
    expect(restore).not.toHaveBeenCalled()

    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox({ waitFor: vi.fn(), refresh: vi.fn(), connection: { runtimeUrl: 'x' } as never }))
    await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }, { restore, resumeStopped: false }), { workspaceId: 'w1', harness: 'opencode' })
    expect(restore).toHaveBeenCalledOnce()
    expect(createMock.mock.calls[0]![0]).toMatchObject({ fromSnapshot: 'snap-lazy', fromSandboxId: 'sb-lazy' })
  })

  it('does not create a box when an async restore refuses', async () => {
    listMock.mockResolvedValue([])
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      restore: async () => { throw new Error('restore point missing') },
      resumeStopped: false,
    })
    await expect(ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })).rejects.toThrow('restore point missing')
    expect(createMock).not.toHaveBeenCalled()
  })

  it('billingOwnerId is included in the create payload only when set', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox({ waitFor: vi.fn(), refresh: vi.fn(), connection: { runtimeUrl: 'x' } as never }))
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { resumeStopped: false })
    await ensureWorkspaceSandbox(shell, {
      workspaceId: 'w1',
      harness: 'opencode',
      billingOwnerId: 'platform-user-7',
    })
    expect(createMock.mock.calls[0]![0].billingOwnerId).toBe('platform-user-7')

    createMock.mockClear()
    await ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })
    expect('billingOwnerId' in createMock.mock.calls[0]![0]).toBe(false)
  })

  it('runs bootstrap after create and on reuse; throws on bootstrap failure', async () => {
    const boot = vi.fn().mockResolvedValue({ succeeded: false, error: new Error('apk failed') })
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox({ waitFor: vi.fn(), refresh: vi.fn(), connection: { runtimeUrl: 'x' } as never }))
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { bootstrap: boot, resumeStopped: false })
    await expect(
      ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' }),
    ).rejects.toThrow(/bootstrap failed/)
    expect(boot).toHaveBeenCalledOnce()
  })

  it('boxKey overrides the workspace-keyed name (per-user keying)', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox({ waitFor: vi.fn(), refresh: vi.fn(), connection: { runtimeUrl: 'x' } as never }))
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      boxKey: (s) => `vault-ai-${(s.userId ?? '').slice(0, 8)}`,
      resumeStopped: false,
    })
    await ensureWorkspaceSandbox(shell, { workspaceId: 'w1', userId: 'abcdef1234', harness: 'opencode' })
    expect(createMock.mock.calls[0]![0].name).toBe('vault-ai-abcdef12')
    expect(createMock.mock.calls[0]![0].idempotencyKey).toBe('vault-ai-abcdef12')
  })

  it('async scoped credentials mint a per-user client', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox({ waitFor: vi.fn(), refresh: vi.fn(), connection: { runtimeUrl: 'x' } as never }))
    const creds = vi.fn(async (scope?: { userId?: string }) => ({
      apiKey: `key-${scope?.userId}`,
      baseUrl: 'u',
    }))
    const shell = shellFor(null, { credentials: creds, resumeStopped: false })
    await ensureWorkspaceSandbox(shell, { workspaceId: 'w1', userId: 'u9', harness: 'opencode' })
    expect(creds).toHaveBeenCalledWith({ workspaceId: 'w1', userId: 'u9' })
    expect(sandboxCtor).toHaveBeenCalledWith({ apiKey: 'key-u9', baseUrl: 'u' })
  })
})

describe('driveSandboxTurn', () => {
  it('delegates to box.driveTurn and surfaces the settled state (completed / failed)', async () => {
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' })
    const okBox = fakeBox({
      driveTurn: vi.fn().mockResolvedValue({ state: 'completed', text: 'hi', result: { text: 'hi' } }),
    })
    const r1 = await driveSandboxTurn(shell, okBox, 'go', { sessionId: 'sess1' })
    expect(r1.succeeded).toBe(true)
    expect(r1.succeeded && r1.value.state).toBe('completed')
    // A deterministic `failed` turn is a settled state the caller inspects — not a
    // thrown transport error — so the Outcome is still `ok`, carrying state:'failed'.
    const failBox = fakeBox({
      driveTurn: vi.fn().mockResolvedValue({ state: 'failed', error: 'boom' }),
    })
    const r2 = await driveSandboxTurn(shell, failBox, 'go', { sessionId: 'sess1' })
    expect(r2.succeeded).toBe(true)
    expect(r2.succeeded && r2.value.state).toBe('failed')
  })
  it('fails the Outcome when the drive call itself throws (retryable transport error)', async () => {
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' })
    const box = fakeBox({ driveTurn: vi.fn().mockRejectedValue(new Error('network')) })
    const r = await driveSandboxTurn(shell, box, 'go', { sessionId: 'sess1' })
    expect(r.succeeded).toBe(false)
  })
  it('returns promptly on a still-running turn — does NOT block awaiting completion', async () => {
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' })
    // A blocking box.prompt would never resolve on a mid-flight turn; the one-tick
    // driver resolves immediately with state:'running' and never touches box.prompt.
    const drive = vi.fn().mockResolvedValue({ state: 'running', elapsedMs: 5 })
    const prompt = vi.fn(() => new Promise<never>(() => {}))
    const box = fakeBox({ driveTurn: drive, prompt: prompt as never })
    const r = await driveSandboxTurn(shell, box, 'go', { sessionId: 'sess1' })
    expect(r.succeeded).toBe(true)
    expect(r.succeeded && r.value.state).toBe('running')
    expect(prompt).not.toHaveBeenCalled()
    expect(drive).toHaveBeenCalledTimes(1)
  })
})

describe('peekWorkspaceSandbox', () => {
  const peekShell = () =>
    shellFor({ apiKey: 'k', baseUrl: 'https://s' }, {
      name: (workspaceId: string) => `display-${workspaceId}`,
      boxKey: (scope: { workspaceId: string }) => `app:workspace:${scope.workspaceId}`,
    })

  it('never provisions, resumes, or deletes — it only lists', async () => {
    const box = fakeBox({ name: 'app:workspace:w1', status: 'running' })
    listMock.mockResolvedValue([box])

    const peek = await peekWorkspaceSandbox(peekShell(), { workspaceId: 'w1' })

    expect(peek).toEqual({ status: 'running', box })
    expect(createMock).not.toHaveBeenCalled()
    expect(box.delete).not.toHaveBeenCalled()
    expect(box.waitFor).not.toHaveBeenCalled()
    // One unfiltered list: absent vs stopped is the whole question, and a
    // status-filtered listing cannot answer it.
    expect(listMock).toHaveBeenCalledTimes(1)
    expect(listMock.mock.calls[0]![0]).toBeUndefined()
  })

  it('matches on the box key', async () => {
    const box = fakeBox({ name: 'app:workspace:w1', status: 'running' })
    listMock.mockResolvedValue([fakeBox({ name: 'app:workspace:other' }), box])

    await expect(peekWorkspaceSandbox(peekShell(), { workspaceId: 'w1' }))
      .resolves.toEqual({ status: 'running', box })
  })

  it('matches on the display name too — a box may surface under either', async () => {
    const box = fakeBox({ name: 'display-w1', status: 'running' })
    listMock.mockResolvedValue([box])

    await expect(peekWorkspaceSandbox(peekShell(), { workspaceId: 'w1' }))
      .resolves.toEqual({ status: 'running', box })
  })

  it('prefers the box-key box over a display-name one, whatever order the platform lists them', async () => {
    const byKey = fakeBox({ name: 'app:workspace:w1', status: 'running' })
    const byDisplayName = fakeBox({ name: 'display-w1', status: 'stopped' })
    // Listed display-name-first: an unordered `||` match would answer
    // not-running for a workspace whose box is right there and running.
    listMock.mockResolvedValue([byDisplayName, byKey])

    await expect(peekWorkspaceSandbox(peekShell(), { workspaceId: 'w1' }))
      .resolves.toEqual({ status: 'running', box: byKey })
  })

  it('lets a listing failure throw rather than manufacturing a status', async () => {
    listMock.mockRejectedValue(new Error('platform unreachable'))

    await expect(peekWorkspaceSandbox(peekShell(), { workspaceId: 'w1' }))
      .rejects.toThrow('platform unreachable')
  })

  it('reports absent when no box carries either identity', async () => {
    listMock.mockResolvedValue([fakeBox({ name: 'app:workspace:w2', status: 'running' })])

    await expect(peekWorkspaceSandbox(peekShell(), { workspaceId: 'w1' }))
      .resolves.toEqual({ status: 'absent' })
  })

  it('reports not-running with the platform state for a box that is there but stopped', async () => {
    const box = fakeBox({ name: 'app:workspace:w1', status: 'stopped' })
    listMock.mockResolvedValue([box])

    await expect(peekWorkspaceSandbox(peekShell(), { workspaceId: 'w1' }))
      .resolves.toEqual({ status: 'not-running', state: 'stopped', box })
  })

  it('reports a running box as warming while its filesystem incarnation is transitioning', async () => {
    const box = fakeBox({
      name: 'app:workspace:w1',
      status: 'running',
      filesystemIncarnationReadiness: 'transitioning',
    })
    listMock.mockResolvedValue([box])

    await expect(peekWorkspaceSandbox(peekShell(), { workspaceId: 'w1' }))
      .resolves.toEqual({ status: 'warming', readiness: 'transitioning', box })
  })

  it('fails loud when a running box has no filesystem-incarnation readiness', async () => {
    const box = fakeBox({
      name: 'app:workspace:w1',
      status: 'running',
      filesystemIncarnationReadiness: undefined,
    })
    listMock.mockResolvedValue([box])

    await expect(peekWorkspaceSandbox(peekShell(), { workspaceId: 'w1' }))
      .rejects.toThrow(/filesystem incarnation readiness/)
  })

  it('resolves credentials through the same scoped seam as ensure', async () => {
    const credentials = vi.fn().mockResolvedValue({ apiKey: 'k', baseUrl: 'https://s' })
    listMock.mockResolvedValue([])

    await peekWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'https://s' }, { credentials }), {
      workspaceId: 'w1',
      userId: 'u1',
    })

    expect(credentials).toHaveBeenCalledWith({ workspaceId: 'w1', userId: 'u1' })
  })

  it('fails loud when the shell cannot produce credentials', async () => {
    await expect(
      peekWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'https://s' }, { credentials: async () => null }), {
        workspaceId: 'w1',
      }),
    ).rejects.toThrow(/credentials are required/)
  })
})

describe('requireTransportableModel + SandboxModelResolutionError callers', () => {
  it('streamSandboxPrompt rejects with SandboxModelResolutionError when an explicit options.model is untransportable, and never calls box.streamPrompt', async () => {
    const streamPrompt = vi.fn()
    const box = fakeBox({ streamPrompt })
    const shell = shellFor({ apiKey: 'k', baseUrl: 'https://s' })
    let caught: unknown
    try {
      for await (const _ of streamSandboxPrompt(shell, box, 'go', { model: 'user-picked' })) void _
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(SandboxModelResolutionError)
    const err = caught as SandboxModelResolutionError
    expect(err.code).toBe('no_provider')
    expect(err.model).toBe('user-picked')
    expect(err.source).toBe('override')
    expect(streamPrompt).not.toHaveBeenCalled()
  })

  it('streamSandboxPrompt with no override and no provider config still streams, backend.model undefined', async () => {
    async function* events() {
      yield { type: 'result' }
    }
    const box = fakeBox({ streamPrompt: vi.fn().mockReturnValue(events()) })
    const shell = shellFor({ apiKey: 'k', baseUrl: 'https://s' })
    for await (const _ of streamSandboxPrompt(shell, box, 'go')) void _
    const [, opts] = (box.streamPrompt as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect(opts.backend.model).toBeUndefined()
  })

  it('driveSandboxTurn REJECTS (not a fail() Outcome) when an explicit model is untransportable, and never calls box.driveTurn', async () => {
    const driveTurn = vi.fn()
    const box = fakeBox({ driveTurn })
    const shell = shellFor({ apiKey: 'k', baseUrl: 'https://s' })
    await expect(
      driveSandboxTurn(shell, box, 'go', { sessionId: 's1', model: 'user-picked' }),
    ).rejects.toBeInstanceOf(SandboxModelResolutionError)
    expect(driveTurn).not.toHaveBeenCalled()
  })

  it('ensureWorkspaceSandbox keyless configured model keeps the pre-#302 create contract (tax-agent): creation succeeds, model not baked, drop is logged', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      listMock.mockResolvedValue([])
      createMock.mockResolvedValue(
        fakeBox({ waitFor: vi.fn(), refresh: vi.fn(), connection: { runtimeUrl: 'x' } as never }),
      )
      const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
        backendModelAtCreate: true,
        resumeStopped: false,
        provider: { providerName: 'openai-compat', modelName: 'm' },
      })
      await ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })
      expect(createMock).toHaveBeenCalledOnce()
      expect(createMock.mock.calls[0]![0].backend.model).toBeUndefined()
      expect(errorSpy).toHaveBeenCalled()
      const [message] = errorSpy.mock.calls[0]!
      expect(String(message)).toContain('m')
      expect(String(message)).toContain('allowKeylessModel')
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('ensureWorkspaceSandbox + backendModelAtCreate with NO provider config creates normally, backend.model undefined', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox({ waitFor: vi.fn(), refresh: vi.fn(), connection: { runtimeUrl: 'x' } as never }))
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      backendModelAtCreate: true,
      resumeStopped: false,
    })
    await ensureWorkspaceSandbox(shell, { workspaceId: 'w1', harness: 'opencode' })
    expect(createMock).toHaveBeenCalledOnce()
    expect(createMock.mock.calls[0]![0].backend.model).toBeUndefined()
  })

  it('streamSandboxPrompt keyless configured model (tax-agent shape), no options.model: streams normally, backend.model undefined, drop logged', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      async function* events() {
        yield { type: 'result' }
      }
      const box = fakeBox({ streamPrompt: vi.fn().mockReturnValue(events()) })
      const shell = shellFor(
        { apiKey: 'k', baseUrl: 'https://s' },
        { provider: { providerName: 'openai-compat', modelName: 'm' } },
      )
      for await (const _ of streamSandboxPrompt(shell, box, 'go')) void _
      const [, opts] = (box.streamPrompt as ReturnType<typeof vi.fn>).mock.calls[0]!
      expect(opts.backend.model).toBeUndefined()
      expect(errorSpy).toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('a source:default failure (stale provider.defaultModel, no key) is skipped silently: does not throw, backend.model undefined, logs via console.error', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      async function* events() {
        yield { type: 'result' }
      }
      const box = fakeBox({ streamPrompt: vi.fn().mockReturnValue(events()) })
      const shell = shellFor(
        { apiKey: 'k', baseUrl: 'https://s' },
        { provider: { providerName: 'openai-compat', defaultModel: 'd' } },
      )
      for await (const _ of streamSandboxPrompt(shell, box, 'go')) void _
      const [, opts] = (box.streamPrompt as ReturnType<typeof vi.fn>).mock.calls[0]!
      expect(opts.backend.model).toBeUndefined()
      expect(errorSpy).toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
  })
})

/**
 * The spend seam is additive: a caller that does not wire it must see byte-identical
 * behavior, and a caller that does must get a GATE whose throw stops provisioning
 * and an OBSERVER whose throw cannot.
 */
describe('ensureWorkspaceSandbox — the spend seam', () => {
  beforeEach(() => {
    resetClientCache()
    listMock.mockReset()
    createMock.mockReset()
    getMock.mockReset()
    sandboxCtor.mockReset()
  })

  it('reports the provisioned box with the lifecycle numbers a ceiling needs', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox())
    const onProvisioned = vi.fn()

    await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }), {
      workspaceId: 'w1',
      userId: 'u1',
      harness: 'opencode',
      spend: { onProvisioned },
    })

    expect(onProvisioned).toHaveBeenCalledOnce()
    expect(onProvisioned.mock.calls[0]![0]).toMatchObject({
      workspaceId: 'w1',
      userId: 'u1',
      sandboxId: 'sandbox-1',
      boxKey: 'box-w1',
      // The values the box was actually asked to run with — the two bounds the
      // expectation ceiling is built from. Asserted against the shell defaults
      // rather than literals, so the seam is pinned to what a box really gets.
      idleTimeoutSeconds: DEFAULT_SANDBOX_RESOURCES.idleTimeoutSeconds,
      maxLifetimeSeconds: DEFAULT_SANDBOX_RESOURCES.maxLifetimeSeconds,
    })
  })

  it('forwards the shell\'s own resource numbers, not the defaults', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox())
    const onProvisioned = vi.fn()

    await ensureWorkspaceSandbox(
      shellFor(
        { apiKey: 'k', baseUrl: 'u' },
        {
          resources: {
            image: 'universal',
            cpuCores: 1,
            memoryMB: 1024,
            diskGB: 5,
            maxLifetimeSeconds: 7200,
            idleTimeoutSeconds: 600,
          },
        },
      ),
      { workspaceId: 'w1', harness: 'opencode', spend: { onProvisioned } },
    )

    expect(onProvisioned.mock.calls[0]![0]).toMatchObject({
      idleTimeoutSeconds: 600,
      maxLifetimeSeconds: 7200,
    })
  })

  it('reports a REUSED box too — reuse is the platform charging for it again', async () => {
    const running = fakeBox({ name: 'box-w1', metadata: { harness: 'opencode' } })
    listMock.mockResolvedValue([running])
    const onProvisioned = vi.fn()
    await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }), {
      workspaceId: 'w1',
      harness: 'opencode',
      spend: { onProvisioned },
    })
    expect(createMock).not.toHaveBeenCalled()
    expect(onProvisioned).toHaveBeenCalledOnce()
  })

  it('refuses to provision when the gate throws, before anything is created', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox())
    const onProvisioned = vi.fn()

    await expect(
      ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }), {
        workspaceId: 'w1',
        harness: 'opencode',
        spend: {
          beforeProvision: () => {
            throw new Error('Compute budget exceeded for workspace w1')
          },
          onProvisioned,
        },
      }),
    ).rejects.toThrow(/Compute budget exceeded/)

    // Nothing was created, nothing was listed, and nothing was recorded.
    expect(createMock).not.toHaveBeenCalled()
    expect(listMock).not.toHaveBeenCalled()
    expect(onProvisioned).not.toHaveBeenCalled()
  })

  it('receives the workspace the gate must decide about', async () => {
    listMock.mockResolvedValue([])
    createMock.mockResolvedValue(fakeBox())
    const beforeProvision = vi.fn()
    await ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }), {
      workspaceId: 'w1',
      userId: 'u1',
      harness: 'opencode',
      spend: { beforeProvision },
    })
    expect(beforeProvision).toHaveBeenCalledWith({ workspaceId: 'w1', userId: 'u1' })
  })

  it('does not fail a provision because the observer failed', async () => {
    listMock.mockResolvedValue([])
    const box = fakeBox()
    createMock.mockResolvedValue(box)

    await expect(
      ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }), {
        workspaceId: 'w1',
        harness: 'opencode',
        spend: {
          onProvisioned: () => {
            throw new Error('the expectation store is down')
          },
        },
      }),
    ).resolves.toBe(box)
  })

  it('taps turn activity on the streaming lane, at start and again when it settles', async () => {
    const onActivity = vi.fn()
    const box = fakeBox({
      streamPrompt: vi.fn().mockReturnValue(
        (async function* () {
          yield { type: 'message.part.updated' }
        })(),
      ),
    })
    const shell = shellFor({ apiKey: 'k', baseUrl: 'https://s' })
    for await (const _ of streamSandboxPrompt(shell, box, 'go', { spend: { onActivity } })) void _
    expect(onActivity).toHaveBeenCalledTimes(2)
    expect(onActivity.mock.calls[0]![0].sandboxId).toBe('sandbox-1')
  })

  it('still reports the box as working when the turn throws mid-stream', async () => {
    const onActivity = vi.fn()
    const box = fakeBox({
      streamPrompt: vi.fn().mockReturnValue(
        (async function* () {
          yield { type: 'message.part.updated' }
          throw new Error('upstream died')
        })(),
      ),
    })
    const shell = shellFor({ apiKey: 'k', baseUrl: 'https://s' })
    await expect(
      (async () => {
        for await (const _ of streamSandboxPrompt(shell, box, 'go', { spend: { onActivity } })) void _
      })(),
    ).rejects.toThrow(/upstream died/)
    // A turn that died still burned box time up to the moment it died.
    expect(onActivity).toHaveBeenCalledTimes(2)
  })

  it('taps the autonomous lane, where nobody is watching the box burn', async () => {
    const onActivity = vi.fn()
    const box = fakeBox({ driveTurn: vi.fn().mockResolvedValue({ state: 'running' }) })
    const shell = shellFor({ apiKey: 'k', baseUrl: 'https://s' })
    await expect(
      driveSandboxTurn(shell, box, 'go', { sessionId: 's1', spend: { onActivity } }),
    ).resolves.toMatchObject({ succeeded: true })
    expect(onActivity).toHaveBeenCalledOnce()
  })

  it('does not fail a turn because the activity tap threw', async () => {
    const box = fakeBox({ driveTurn: vi.fn().mockResolvedValue({ state: 'completed' }) })
    const shell = shellFor({ apiKey: 'k', baseUrl: 'https://s' })
    await expect(
      driveSandboxTurn(shell, box, 'go', {
        sessionId: 's1',
        spend: {
          onActivity: () => {
            throw new Error('the expectation store is down')
          },
        },
      }),
    ).resolves.toMatchObject({ succeeded: true })
  })

  it('changes nothing for a caller that does not wire it', async () => {
    listMock.mockResolvedValue([])
    const box = fakeBox()
    createMock.mockResolvedValue(box)
    await expect(
      ensureWorkspaceSandbox(shellFor({ apiKey: 'k', baseUrl: 'u' }), {
        workspaceId: 'w1',
        harness: 'opencode',
      }),
    ).resolves.toBe(box)
    expect(createMock).toHaveBeenCalledOnce()
  })
})

describe('warm reuse round trips', () => {
  const scope = { workspaceId: 'w1', harness: 'opencode' as const }

  function gatedProbe() {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const exec = vi.fn(async () => {
      await gate
      return { stdout: 'alive', stderr: '', exitCode: 0 }
    })
    return { exec, release }
  }

  it('renews an open-egress box while its liveness probe and egress read run, once', async () => {
    const probe = gatedProbe()
    let releaseEgress!: () => void
    const egressGate = new Promise<void>((resolve) => { releaseEgress = resolve })
    const get = vi.fn(async () => {
      await egressGate
      return { policy: { mode: 'open' as const }, source: 'sandbox' }
    })
    const setRuntimeEnv = vi.fn().mockResolvedValue(undefined)
    const bootstrap = vi.fn(async () => ({ succeeded: true as const, value: undefined }))
    const running = fakeBox({
      exec: probe.exec,
      setRuntimeEnv,
      egress: { get, update: vi.fn() },
    } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      egressPolicy: { mode: 'open' },
      runtimeEnv: async () => ({ APP_TOKEN: 'renewed' }),
      livenessProbe: { cacheTtlMs: 0 },
      bootstrap,
    })

    const pending = ensureWorkspaceSandbox(shell, scope)
    await vi.waitFor(() => expect(setRuntimeEnv).toHaveBeenCalledExactlyOnceWith({ APP_TOKEN: 'renewed' }))
    expect(probe.exec).toHaveBeenCalledOnce()
    expect(get).toHaveBeenCalledOnce()
    expect(bootstrap).not.toHaveBeenCalled()
    probe.release()
    releaseEgress()
    await expect(pending).resolves.toBe(running)
    expect(setRuntimeEnv).toHaveBeenCalledOnce()
    expect(bootstrap).toHaveBeenCalledOnce()
  })

  it('holds a strict-egress box renewal until its policy is asserted', async () => {
    let releaseEgress!: () => void
    const egressGate = new Promise<void>((resolve) => { releaseEgress = resolve })
    const desired = { mode: 'strict' as const, allowDomains: ['a.example.com'] }
    const get = vi.fn(async () => {
      await egressGate
      return { policy: desired, source: 'sandbox' }
    })
    const setRuntimeEnv = vi.fn().mockResolvedValue(undefined)
    const exec = vi.fn().mockResolvedValue({ stdout: 'alive', stderr: '', exitCode: 0 })
    const running = fakeBox({ exec, setRuntimeEnv, egress: { get, update: vi.fn() } } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      egressPolicy: desired,
      runtimeEnv: async () => ({ APP_TOKEN: 'renewed' }),
      livenessProbe: { cacheTtlMs: 0 },
    })

    const pending = ensureWorkspaceSandbox(shell, scope)
    await vi.waitFor(() => expect(exec).toHaveBeenCalledOnce())
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(setRuntimeEnv).not.toHaveBeenCalled()
    releaseEgress()
    await expect(pending).resolves.toBe(running)
    expect(setRuntimeEnv).toHaveBeenCalledExactlyOnceWith({ APP_TOKEN: 'renewed' })
  })

  it('does not renew a strict-egress box whose policy does not match', async () => {
    const get = vi.fn().mockResolvedValue({ policy: { mode: 'open' }, source: 'sandbox' })
    const setRuntimeEnv = vi.fn().mockResolvedValue(undefined)
    const running = fakeBox({
      exec: vi.fn().mockResolvedValue({ stdout: 'alive', stderr: '', exitCode: 0 }),
      setRuntimeEnv,
      egress: { get, update: vi.fn() },
    } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      egressPolicy: { mode: 'blocked' },
      runtimeEnv: async () => ({ APP_TOKEN: 'renewed' }),
    })

    await expect(ensureWorkspaceSandbox(shell, scope)).rejects.toMatchObject({ name: 'SandboxEgressPolicyMismatchError' })
    expect(setRuntimeEnv).not.toHaveBeenCalled()
  })

  it('reads a box egress once per start: the next reuse of the same start skips it', async () => {
    const startedAt = new Date('2026-10-11T12:00:00.000Z')
    const get = vi.fn().mockResolvedValue({ policy: { mode: 'open' }, source: 'sandbox' })
    const exec = vi.fn().mockResolvedValue({ stdout: 'alive', stderr: '', exitCode: 0 })
    const running = fakeBox({ exec, status: 'running', startedAt, egress: { get, update: vi.fn() } } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])
    getMock.mockResolvedValue(running)
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { egressPolicy: { mode: 'open' }, livenessProbe: { cacheTtlMs: 0 } })

    await ensureWorkspaceSandbox(shell, scope)
    await ensureWorkspaceSandbox(shell, scope)
    expect(get).toHaveBeenCalledOnce()

    const restarted = fakeBox({
      exec,
      status: 'running',
      startedAt: new Date('2026-10-11T12:30:00.000Z'),
      egress: { get, update: vi.fn() },
    } as unknown as Partial<SandboxInstance>)
    getMock.mockResolvedValue(restarted)
    await ensureWorkspaceSandbox(shell, scope)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('takes a box with another filesystem incarnation for a new box, with or without a start time', async () => {
    // The Sandbox API reports no startedAt, so the incarnation is what tells a restored filesystem apart.
    const exec = vi.fn().mockResolvedValue({ stdout: 'alive', stderr: '', exitCode: 0 })
    const incarnation = (id: string) => fakeBox({ status: 'running', exec, filesystemIncarnationId: id } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([incarnation('fs-1')])
    getMock.mockResolvedValue(incarnation('fs-1'))
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { livenessProbe: {} })

    await ensureWorkspaceSandbox(shell, scope)
    await ensureWorkspaceSandbox(shell, scope)
    expect(exec).toHaveBeenCalledOnce()

    getMock.mockResolvedValue(incarnation('fs-2'))
    await ensureWorkspaceSandbox(shell, scope)
    expect(exec).toHaveBeenCalledTimes(2)
  })

  it('reads a box egress again once the verified entry expires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const get = vi.fn().mockResolvedValue({ policy: { mode: 'open' }, source: 'sandbox' })
      const running = fakeBox({
        exec: vi.fn().mockResolvedValue({ stdout: 'alive', stderr: '', exitCode: 0 }),
        startedAt: new Date('2026-10-11T12:00:00.000Z'),
        egress: { get, update: vi.fn() },
      } as unknown as Partial<SandboxInstance>)
      listMock.mockResolvedValue([running])
      const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { egressPolicy: { mode: 'open' }, livenessProbe: { cacheTtlMs: 0 } })
      await ensureWorkspaceSandbox(shell, scope)
      vi.setSystemTime(Date.now() + 11 * 60_000)
      await ensureWorkspaceSandbox(shell, scope)
      expect(get).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('trusts a strict policy verdict only for a reuse that sends the box nothing', async () => {
    const desired = { mode: 'strict' as const, allowDomains: ['a.example.com'] }
    const get = vi.fn().mockResolvedValue({ policy: desired, source: 'sandbox' })
    const setRuntimeEnv = vi.fn().mockResolvedValue(undefined)
    const running = fakeBox({
      status: 'running',
      exec: vi.fn().mockResolvedValue({ stdout: 'alive', stderr: '', exitCode: 0 }),
      setRuntimeEnv,
      startedAt: new Date('2026-10-11T12:00:00.000Z'),
      egress: { get, update: vi.fn() },
    } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])
    getMock.mockResolvedValue(running)
    let token = 'one'
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      egressPolicy: desired,
      runtimeEnv: async () => ({ APP_TOKEN: token }),
      livenessProbe: {},
    })

    await ensureWorkspaceSandbox(shell, scope)
    await ensureWorkspaceSandbox(shell, scope)
    // The second reuse had nothing to send, so no read of the policy stood between credentials and the box.
    expect(get).toHaveBeenCalledOnce()
    expect(setRuntimeEnv).toHaveBeenCalledOnce()

    token = 'two'
    await ensureWorkspaceSandbox(shell, scope)
    // New credentials wait for a fresh read of the policy, whatever was read before.
    expect(get).toHaveBeenCalledTimes(2)
    expect(setRuntimeEnv).toHaveBeenLastCalledWith({ APP_TOKEN: 'two' })
  })

  it('reuses a box it probed recently by id, with no gate, report, probe, read or push', async () => {
    const desired = { mode: 'strict' as const, allowDomains: ['a.example.com'] }
    const startedAt = new Date('2026-10-11T12:00:00.000Z')
    const calls = () => ({
      list: listMock.mock.calls.length,
      get: getMock.mock.calls.length,
      exec: exec.mock.calls.length,
      egress: egressGet.mock.calls.length,
      push: setRuntimeEnv.mock.calls.length,
      gate: beforeProvision.mock.calls.length,
      report: onProvisioned.mock.calls.length,
    })
    const exec = vi.fn().mockResolvedValue({ stdout: 'alive', stderr: '', exitCode: 0 })
    const egressGet = vi.fn().mockResolvedValue({ policy: desired, source: 'sandbox' })
    const setRuntimeEnv = vi.fn().mockResolvedValue(undefined)
    const beforeProvision = vi.fn()
    const onProvisioned = vi.fn()
    const running = fakeBox({ status: 'running', exec, setRuntimeEnv, startedAt, egress: { get: egressGet, update: vi.fn() } } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])
    getMock.mockResolvedValue(running)
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      egressPolicy: desired,
      runtimeEnv: async () => ({ APP_TOKEN: 'same' }),
      livenessProbe: {},
    })
    const options = { ...scope, spend: { beforeProvision, onProvisioned } }

    await ensureWorkspaceSandbox(shell, options)
    expect(calls()).toEqual({ list: 1, get: 0, exec: 1, egress: 1, push: 1, gate: 1, report: 1 })

    const reused = await ensureWorkspaceSandbox(shell, options)
    expect(reused).toBe(running)
    expect(calls()).toEqual({ list: 1, get: 1, exec: 1, egress: 1, push: 1, gate: 1, report: 1 })

    // The box restarted: every check that named the old start is void, and the full ensure runs.
    const restarted = fakeBox({ status: 'running', exec, setRuntimeEnv, startedAt: new Date('2026-10-11T12:30:00.000Z'), egress: { get: egressGet, update: vi.fn() } } as unknown as Partial<SandboxInstance>)
    getMock.mockResolvedValue(restarted)
    await ensureWorkspaceSandbox(shell, options)
    expect(calls()).toEqual({ list: 1, get: 2, exec: 2, egress: 2, push: 2, gate: 2, report: 2 })

    // A failed first call on a box handed out on trust hands the next ensure the full verification.
    await ensureWorkspaceSandbox(shell, options)
    expect(calls()).toEqual({ list: 1, get: 3, exec: 2, egress: 2, push: 2, gate: 2, report: 2 })
    const trusted = await ensureWorkspaceSandbox(shell, options)
    expect(dropTrustedBox(trusted)).toBe(true)
    expect(dropTrustedBox(trusted)).toBe(false)
    await ensureWorkspaceSandbox(shell, options)
    expect(calls()).toEqual({ list: 1, get: 5, exec: 3, egress: 3, push: 3, gate: 3, report: 3 })
  })

  // Production 2026-11-15 (Tax provisioning, 8 reuses of a running box): the bootstrap's box execs took
  // 2.73-4.43 s of a 3.0-4.7 s finalize on every reuse; reading a marker is one exec.
  it('skips the product bootstrap on a box with a fresh marker for the same declared build, and runs it otherwise', async () => {
    // The box's home: marker files by name with their write time, read the way `find -mmin -1440` reads them.
    const home = new Map<string, number>()
    const exec = vi.fn(async (command: string) => {
      const key = command.includes('.agent-app/bootstrapped') ? /\b([0-9a-f]{64})\b/.exec(command)?.[1] : undefined
      if (key && command.includes('find ')) {
        const written = home.get(key)
        const maxMinutes = /-mmin -(\d+)/.exec(command)?.[1]
        const fresh = written !== undefined && (maxMinutes === undefined || Date.now() - written < Number(maxMinutes) * 60_000)
        return { stdout: '', stderr: '', exitCode: fresh ? 0 : 1 }
      }
      if (key && command.startsWith('mkdir -p')) { home.set(key, Date.now()); return { stdout: '', stderr: '', exitCode: 0 } }
      if (command.startsWith('rm -rf') && command.includes('.agent-app/bootstrapped')) { home.clear(); return { stdout: '', stderr: '', exitCode: 0 } }
      return { stdout: 'alive', stderr: '', exitCode: 0 }
    })
    const strict: EgressPolicy = { mode: 'strict', allowDomains: ['a.example.com'] }
    const egressGet = vi.fn().mockResolvedValue({ policy: strict, source: 'sandbox' })
    const running = fakeBox({ status: 'running', exec, egress: { get: egressGet, update: vi.fn() } } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])
    getMock.mockResolvedValue(running)
    const bootstrap = vi.fn().mockResolvedValue({ succeeded: true, value: undefined })
    let build = 'release-1'
    let egressPolicy = strict
    const shell = () => shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      egressPolicy, bootstrap, bootstrapDigest: () => build, livenessProbe: { cacheTtlMs: 0 },
    })

    await ensureWorkspaceSandbox(shell(), scope)
    expect(bootstrap).toHaveBeenCalledOnce()
    // The next request lands in an isolate that has seen nothing; the box itself says the bootstrap ran.
    resetClientCache()
    await ensureWorkspaceSandbox(shell(), scope)
    expect(bootstrap).toHaveBeenCalledOnce()

    // A release declares a new build: the box bootstraps once more, then not again.
    build = 'release-2'
    await ensureWorkspaceSandbox(shell(), scope)
    await ensureWorkspaceSandbox(shell(), scope)
    expect(bootstrap).toHaveBeenCalledTimes(2)

    // Another egress policy is read and asserted, and the bootstrap runs under it.
    egressPolicy = { mode: 'strict', allowDomains: ['a.example.com', 'b.example.com'] }
    egressGet.mockResolvedValue({ policy: egressPolicy, source: 'sandbox' })
    const reads = egressGet.mock.calls.length
    await ensureWorkspaceSandbox(shell(), scope)
    expect(egressGet.mock.calls.length).toBeGreaterThan(reads)
    expect(bootstrap).toHaveBeenCalledTimes(3)

    // A marker older than a day no longer stands in for the bootstrap.
    for (const key of home.keys()) home.set(key, Date.now() - 25 * 3_600_000)
    await ensureWorkspaceSandbox(shell(), scope)
    expect(bootstrap).toHaveBeenCalledTimes(4)

    // A wiped home has no marker, and a failed bootstrap writes none.
    home.clear()
    bootstrap.mockResolvedValueOnce({ succeeded: false, error: new Error('setup failed') })
    await expect(ensureWorkspaceSandbox(shell(), scope)).rejects.toThrow()
    await ensureWorkspaceSandbox(shell(), scope)
    expect(bootstrap).toHaveBeenCalledTimes(6)

    // A turn that failed on something the bootstrap provides forgets it, so the next start repairs the box.
    await ensureWorkspaceSandbox(shell(), scope)
    expect(bootstrap).toHaveBeenCalledTimes(6)
    expect(await forgetBootstrap(running)).toBe(true)
    await ensureWorkspaceSandbox(shell(), scope)
    expect(bootstrap).toHaveBeenCalledTimes(7)

    // A product that declares no build bootstraps on every reuse.
    const undeclared = shellFor({ apiKey: 'k', baseUrl: 'u' }, { egressPolicy, bootstrap, livenessProbe: { cacheTtlMs: 0 } })
    await ensureWorkspaceSandbox(undeclared, scope)
    await ensureWorkspaceSandbox(undeclared, scope)
    expect(bootstrap).toHaveBeenCalledTimes(9)
  })

  it('hands what one isolate learned about a box to the next through the reuse store', async () => {
    const saved = new Map<string, SharedReuseState>()
    const store: ReuseStateStore = {
      load: async (name) => saved.get(name) ?? null,
      save: async (name, state) => { saved.set(name, structuredClone(state)) },
      drop: async (name) => { saved.delete(name) },
    }
    const exec = vi.fn().mockResolvedValue({ stdout: 'alive', stderr: '', exitCode: 0 })
    const running = fakeBox({ status: 'running', exec } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([running])
    getMock.mockResolvedValue(running)
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { livenessProbe: {}, reuseState: store })

    await ensureWorkspaceSandbox(shell, scope)
    expect([...saved.keys()]).toEqual(['box-w1'])
    expect(exec).toHaveBeenCalledOnce()

    // The next request lands in an isolate that has seen nothing.
    resetClientCache()
    const reused = await ensureWorkspaceSandbox(shell, scope)
    expect(exec).toHaveBeenCalledOnce()
    expect(listMock).toHaveBeenCalledOnce()
    expect(getMock).toHaveBeenCalledOnce()

    // A failed first call takes the box out of the store, so no isolate trusts it again.
    expect(dropTrustedBox(reused)).toBe(true)
    await vi.waitFor(() => expect(saved.size).toBe(0))
    resetClientCache()
    await ensureWorkspaceSandbox(shell, scope)
    expect(exec).toHaveBeenCalledTimes(2)
  })

  it('stores reuse state in a Workers-style cache and takes anything it did not write for a miss', async () => {
    const entries = new Map<string, Response>()
    const cache = {
      match: async (request: Request) => entries.get(request.url)?.clone(),
      put: async (request: Request, response: Response) => { entries.set(request.url, response) },
      delete: async (request: Request) => entries.delete(request.url),
    }
    const store = createCacheReuseStore(async () => cache)
    const state: SharedReuseState = { boxId: 'sandbox-1', checks: { identity: '|fs-1', alive: 5, egress: { key: 'k', at: 6 } } }

    expect(await store.load('box-w1')).toBeNull()
    await store.save('box-w1', state)
    expect(await store.load('box-w1')).toEqual(state)
    expect([...entries.values()][0]!.headers.get('cache-control')).toMatch(/max-age=\d+/)

    entries.set([...entries.keys()][0]!, new Response(JSON.stringify({ boxId: 7, checks: {} })))
    expect(await store.load('box-w1')).toBeNull()
    await store.drop('box-w1')
    expect(entries.size).toBe(0)
  })

  it('lists the running boxes when the box it used by id is gone', async () => {
    const startedAt = new Date('2026-10-11T12:00:00.000Z')
    const exec = vi.fn().mockResolvedValue({ stdout: 'alive', stderr: '', exitCode: 0 })
    const first = fakeBox({ status: 'running', exec, startedAt } as unknown as Partial<SandboxInstance>)
    const replacement = fakeBox({ status: 'running', id: 'sandbox-2', exec, startedAt } as unknown as Partial<SandboxInstance>)
    listMock.mockResolvedValue([first])
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { livenessProbe: {} })
    await ensureWorkspaceSandbox(shell, scope)

    getMock.mockResolvedValue(null)
    listMock.mockResolvedValue([replacement])
    await expect(ensureWorkspaceSandbox(shell, scope)).resolves.toBe(replacement)
    expect(getMock).toHaveBeenCalledWith('sandbox-1')
    expect(listMock).toHaveBeenCalledTimes(2)
  })

  it('reuses a probed box without a lifecycle step, and declines a box that needs one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      let alive = true
      const exec = vi.fn().mockImplementation(async () => alive
        ? { stdout: 'alive', stderr: '', exitCode: 0 }
        : { stdout: '', stderr: 'dead', exitCode: 1 })
      const running = fakeBox({ status: 'running', exec, startedAt: new Date('2026-10-11T12:00:00.000Z') } as unknown as Partial<SandboxInstance>)
      running.stop = vi.fn() as never
      running.resume = vi.fn() as never
      listMock.mockResolvedValue([running])
      getMock.mockResolvedValue(running)
      const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, { livenessProbe: {} })

      // Nothing probed yet: it declines before it asks the platform anything.
      await expect(reuseWorkspaceSandbox(shell, scope)).resolves.toBeUndefined()
      expect(listMock).not.toHaveBeenCalled()
      expect(getMock).not.toHaveBeenCalled()

      await ensureWorkspaceSandbox(shell, scope)
      await expect(reuseWorkspaceSandbox(shell, scope)).resolves.toBe(running)

      // Once the probe is due and fails, the box needs a restart: the lease-free path leaves that to the one that may.
      alive = false
      vi.setSystemTime(Date.now() + 11 * 60_000)
      await expect(reuseWorkspaceSandbox(shell, scope)).resolves.toBeUndefined()
      expect(running.stop).not.toHaveBeenCalled()
      expect(running.resume).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('renews a recovered box itself when the probe found the reused box dead', async () => {
    const lifecycle: string[] = []
    let resumed = false
    const setRuntimeEnv = vi.fn().mockResolvedValue(undefined)
    const exec = vi.fn().mockImplementation(async () => {
      lifecycle.push(resumed ? 'probe:alive' : 'probe:dead')
      return resumed
        ? { stdout: 'alive', stderr: '', exitCode: 0 }
        : { stdout: '', stderr: 'dead', exitCode: 1 }
    })
    const sessions = vi.fn().mockImplementation(async () => {
      lifecycle.push('sessions:idle')
      return []
    })
    const running = fakeBox({ exec, setRuntimeEnv, sessions } as unknown as Partial<SandboxInstance>)
    running.stop = vi.fn().mockImplementation(async () => { lifecycle.push('stop') }) as never
    running.resume = vi.fn().mockImplementation(async () => {
      lifecycle.push('resume')
      resumed = true
    }) as never
    listMock.mockImplementation(({ status }: { status: string }) =>
      status === 'running' ? Promise.resolve([running]) : Promise.resolve([]))
    const shell = shellFor({ apiKey: 'k', baseUrl: 'u' }, {
      runtimeEnv: async () => ({ APP_TOKEN: 'renewed' }),
      livenessProbe: { cacheTtlMs: 0 },
    })

    await expect(ensureWorkspaceSandbox(shell, scope)).resolves.toBe(running)
    expect(lifecycle).toEqual(['probe:dead', 'sessions:idle', 'stop', 'resume', 'probe:alive'])
    expect(running.stop).toHaveBeenCalledOnce()
    expect(running.resume).toHaveBeenCalledOnce()
    expect(running.delete).not.toHaveBeenCalled()
    // Once while the first probe ran, once on the recovered box.
    expect(setRuntimeEnv).toHaveBeenCalledTimes(2)
    expect(setRuntimeEnv).toHaveBeenLastCalledWith({ APP_TOKEN: 'renewed' })
  })
})
