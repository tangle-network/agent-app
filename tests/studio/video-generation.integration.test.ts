import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import {
  checkGenerateRequest, createRouterGeneration, createRouterMediaClient, generationMetadata,
  type GenerateRequestBody,
} from '../../src/media'
import { buildGenerationRequestBody, type GenerationRequestFields } from '../../src/studio/generation'
import { createGeneratedMediaFlows, type GeneratedMediaFlowsConfig } from '../../src/studio/generated-media'

const models = { video: 'fixture-video', image: 'image', avatar: 'avatar', speech: 'speech', transcription: 'transcript' }
const actor = { context: {}, workspaceId: 'sample', userId: 'editor', apiKey: 'fixture-only' }
const content = '/v1/videos/task/content'
const saved = {
  url: '/api/workspaces/sample/asset-versions/v1/file', assetId: 'asset', assetVersionId: 'v1',
  vaultPath: 'generated/video/clip.mp4', r2Key: 'clip', mimeType: 'video/mp4', sizeBytes: 42,
}
type Store = GeneratedMediaFlowsConfig<object>['store']
type Write = Parameters<Store['persistGeneratedMediaFromUrl']>[0]

// Use the actual Router client on a private HTTP server. Only the remote renderer
// and product-owned storage are fixtures. Neither can issue a paid request.
async function fixture(immediate = false) {
  const calls: { url?: string; method?: string; body?: unknown; auth?: string }[] = []
  const writes: Write[] = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    calls.push({ url: req.url, method: req.method, body: raw ? JSON.parse(raw) : undefined, auth: req.headers.authorization })
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(req.method === 'POST' && !immediate
      ? { job_id: 'task', status: 'running' }
      : { id: 'task', status: 'completed', video_url: content }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const router = createRouterMediaClient({ baseUrl: () => base })
  const generation = createRouterGeneration(router)
  const unused = async (): Promise<never> => { throw new Error('Unexpected storage operation') }
  const flows = createGeneratedMediaFlows<object>({
    router, generation, recordVaultSave: true,
    store: {
      persistGeneratedMediaAsset: unused,
      cleanupGeneratedMediaAsset: unused,
      writeGeneratedTranscriptVaultFile: unused,
      async persistGeneratedMediaFromUrl(input) {
        writes.push(input)
        return saved
      },
    },
  })
  return { calls, writes, flows, generation, base, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
}

function composer(video: GenerationRequestFields['video']) {
  return buildGenerationRequestBody({
    workspaceId: actor.workspaceId, clientRequestId: 'request', type: 'video', model: models.video,
    prompt: 'A red paper boat', image: { count: 1 }, speech: {}, video,
  }) as unknown as GenerateRequestBody
}

describe('Studio video delivery', () => {
  it.each([
    { immediate: false, settings: { duration: '15', resolution: '1080p', aspectRatio: '9:16', audio: false } },
    { immediate: true, settings: { duration: '8s', resolution: '4k', aspectRatio: '16:9', audio: true } },
    { immediate: false, settings: { duration: 5, aspectRatio: '1:1' } },
    { immediate: false, settings: { duration: 'auto', resolution: '720p', aspectRatio: 'auto', audio: true } },
  ])('keeps the selected wire values on submit and save ($settings)', async ({ immediate, settings }) => {
    const io = await fixture(immediate)
    try {
      const referenceImageUrl = 'https://images.example.org/boat.jpg?signature=private'
      const callbackUrl = 'https://app.example.org/callback?signature=private'
      const checked = checkGenerateRequest(composer({ ...settings, referenceImageUrl }), models)
      if (!checked.succeeded) throw new Error(checked.error)
      const { prompt, model, inputs, requestInputs, outputPath } = checked.value
      const { duration, aspectRatio, resolution, audio } = inputs
      const response = await io.generation.generateVideoViaRouter({
        prompt, model, duration, aspectRatio, resolution, audio, referenceImageUrl: inputs.referenceImageUrl, callbackUrl,
      }, undefined, actor.apiKey)
      const expectedBody = JSON.parse(JSON.stringify({
        model, prompt, duration: settings.duration, resolution: settings.resolution,
        aspect_ratio: settings.aspectRatio, audio: settings.audio, image_url: referenceImageUrl, callback_url: callbackUrl,
      }))
      expect(io.calls).toEqual([{
        url: '/v1/videos/generate', method: 'POST', auth: 'Bearer fixture-only', body: expectedBody,
      }])
      const settled = await io.flows.settleProviderJob(response, String(response.job_id ?? response.id), {
        ...actor, model, prompt, outputPath, generationType: 'video', sourceMetadata: { duration, resolution, aspectRatio, audio },
      })
      if (!immediate) {
        expect(settled.fields.status).toBe('running')
        expect(io.writes).toHaveLength(0)
        const metadata = generationMetadata({ ...settled.fields, inputs: requestInputs, outputPath })
        const row = { workspaceId: actor.workspaceId, prompt, model, createdAt: new Date(), result: null,
          metadata: JSON.parse(JSON.stringify(metadata)) }
        const poll = await io.flows.refreshProviderJob(row, actor)
        expect(poll).toMatchObject({ kind: 'update', result: saved.url, status: 'succeeded',
          metadata: { savedToVaultAt: null, assetVersionId: saved.assetVersionId } })
        expect(io.calls[1]).toMatchObject({ method: 'GET', url: '/v1/videos/task', auth: 'Bearer fixture-only' })
        if (poll.kind !== 'update') throw new Error('Expected a saved result')
        expect(await io.flows.refreshProviderJob({ ...row, metadata: poll.metadata }, actor)).toEqual({ kind: 'unchanged' })
        expect(io.calls).toHaveLength(2)
      } else {
        expect(settled.result).toBe(saved.url)
        expect(io.calls).toHaveLength(1)
      }
      expect(io.writes).toHaveLength(1)
      expect(io.writes[0]).toMatchObject({ workspaceId: actor.workspaceId, sourceUrl: io.base + content,
        sourceAuthorization: 'Bearer fixture-only', generationType: 'video' })
      expect(io.writes[0]?.metadata).toStrictEqual({ providerJobId: 'task', providerStatus: 'completed', ...settings })
    } finally {
      await io.close()
    }
  })

  it.each(['false', 'true', 1, null, { enabled: true }])('rejects non-boolean video audio %j', (audio) => {
    const body = Object.assign(composer({}), { audio })
    expect(checkGenerateRequest(body, models)).toEqual({ succeeded: false, error: 'audio must be a boolean' })
  })

  it('rejects a malformed option before the Router request', async () => {
    for (const [name, value] of [['duration', {}], ['resolution', 720], ['aspectRatio', []]] as const) {
      const result = checkGenerateRequest({ ...composer({}), [name]: value }, models)
      expect(result).toMatchObject({ succeeded: false, error: expect.stringContaining(name) })
    }
    const io = await fixture()
    try {
      const request = JSON.parse('{"model":"test","prompt":"A boat","audio":"false"}')
      await expect(io.generation.generateVideoViaRouter(request, undefined, actor.apiKey))
        .rejects.toThrow('audio must be a boolean')
      expect(io.calls).toHaveLength(0)
    } finally {
      await io.close()
    }
  })

  it('does not copy malformed settings or unrelated row fields when saving a delayed result', async () => {
    const io = await fixture()
    try {
      const metadata = generationMetadata({
        provider: 'video', status: 'running', providerJobId: 'task',
        inputs: {
          duration: '15s?token=private', resolution: { token: 'private' }, aspectRatio: '0:1',
          audio: false, callbackUrl: 'https://fixture.invalid?token=private', providerJobId: 'wrong',
        },
      })
      await io.flows.refreshProviderJob({
        workspaceId: actor.workspaceId, prompt: 'A boat', model: 'video', result: null, createdAt: new Date(), metadata,
      }, actor)
      expect(io.writes[0]?.metadata).toStrictEqual({ providerJobId: 'task', providerStatus: 'completed', audio: false })
    } finally {
      await io.close()
    }
  })

  it('keeps video settings out of avatar assets', async () => {
    const io = await fixture()
    try {
      const metadata = generationMetadata({
        provider: 'avatar', status: 'running', providerJobId: 'task', inputs: { duration: 5, audio: false },
      })
      await io.flows.refreshProviderJob({
        workspaceId: actor.workspaceId, prompt: 'A speaker', model: 'avatar', result: null, createdAt: new Date(), metadata,
      }, actor)
      expect(io.writes[0]?.metadata).toStrictEqual({ providerJobId: 'task', providerStatus: 'completed' })
    } finally {
      await io.close()
    }
  })
})
