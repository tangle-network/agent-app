import { createRouterMediaClient, routerResponseErrorMessage, type RouterMediaClient } from '../media/router-client'
import { createRouterGeneration } from '../media/router-generation'
import type { VoiceProvider, VoiceTranscript, VoiceAudio } from './types'

export * from './types'
export * from './call'

export interface RouterVoiceProviderOptions {
  client: RouterMediaClient
  apiKey: string
  transcriptionModel?: string
  speechModel?: string
  voice?: string
  maxAudioBytes?: number
  fetchImpl?: typeof fetch
}

export function createRouterVoiceProvider(options: RouterVoiceProviderOptions): VoiceProvider {
  const generation = createRouterGeneration(options.client)
  const fetchImpl = options.fetchImpl ?? fetch
  const transcriptionModel = options.transcriptionModel ?? 'whisper-1'
  const speechModel = options.speechModel ?? 'gpt-4o-mini-tts'
  const defaultVoice = options.voice ?? 'alloy'
  const maxAudioBytes = options.maxAudioBytes ?? 16 * 1024 * 1024
  if (!Number.isSafeInteger(maxAudioBytes) || maxAudioBytes < 1) {
    throw new Error('maxAudioBytes must be a positive safe integer')
  }

  return {
    capabilities: () => ({ transcription: ['bytes'], synthesis: true }),

    async transcribe(request): Promise<VoiceTranscript> {
      if (!('audio' in request) || !request.audio) {
        throw new Error('Router transcription accepts private Blob audio, not a URL')
      }
      if (request.audio.size < 1 || request.audio.size > maxAudioBytes) {
        throw new Error(`Audio must contain 1-${maxAudioBytes} bytes`)
      }
      const result = await generation.transcribeViaRouter({
        audioBlob: request.audio,
        audioUrl: 'dictation.webm',
        model: transcriptionModel,
        language: request.language,
        responseFormat: 'json',
        apiKey: options.apiKey,
        signal: request.signal,
      })
      if (typeof result.text !== 'string') throw new Error('Router returned no transcript text')
      return { text: result.text }
    },

    async synthesize(request): Promise<VoiceAudio> {
      if (!request.text.trim()) throw new Error('Speech text must not be empty')
      if (request.provider !== undefined) throw new Error('Router speech does not accept a provider override')
      const format = request.format ?? 'mp3'
      const response = await fetchImpl(options.client.routerMediaUrl('/audio/speech'), {
        method: 'POST',
        headers: options.client.routerHeaders(options.apiKey, { 'content-type': 'application/json' }),
        body: JSON.stringify({
          model: request.model ?? speechModel,
          input: request.text,
          voice: request.voiceId ?? defaultVoice,
          response_format: format,
          speed: request.speed,
        }),
        signal: request.signal,
      })
      if (!response.ok) {
        throw new Error(`Speech provider failed: ${response.status} ${await routerResponseErrorMessage(response)}`)
      }
      const bytes = await readBoundedAudio(response, maxAudioBytes)
      return { bytes, contentType: speechContentType(response.headers.get('content-type'), format) }
    },
  }
}

export function createConfiguredRouterVoiceProvider(options: Omit<RouterVoiceProviderOptions, 'client'> & {
  baseUrl: () => string
  headers?: (headers: Record<string, string>) => HeadersInit
}): VoiceProvider {
  const client = createRouterMediaClient({
    baseUrl: options.baseUrl,
    defaultApiKey: () => options.apiKey,
    headers: options.headers,
  })
  return createRouterVoiceProvider({ ...options, client })
}

async function readBoundedAudio(response: Response, maxAudioBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxAudioBytes) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`Speech provider returned more than ${maxAudioBytes} bytes`)
  }
  if (!response.body) throw new Error('Speech provider returned no audio stream')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxAudioBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error(`Speech provider returned more than ${maxAudioBytes} bytes`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (!size) throw new Error('Speech provider returned empty audio')
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

function speechContentType(value: string | null, format: 'mp3' | 'wav' | 'ogg'): string {
  const contentType = (value ?? '').split(';', 1)[0]!.trim().toLowerCase()
  const expected = format === 'mp3' ? 'audio/mpeg' : `audio/${format}`
  if (contentType === 'application/octet-stream' || contentType === 'audio/mp3') return expected
  if (contentType !== expected) throw new Error(`Speech provider did not return ${expected}`)
  return expected
}
