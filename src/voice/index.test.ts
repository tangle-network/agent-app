import { afterEach, describe, expect, it, vi } from 'vitest'
import { createConfiguredRouterVoiceProvider } from './index'

afterEach(() => vi.unstubAllGlobals())

function provider(maxAudioBytes?: number) {
  return createConfiguredRouterVoiceProvider({
    baseUrl: () => 'https://router.example.test/v1',
    apiKey: 'router-key',
    transcriptionModel: 'whisper-test',
    speechModel: 'speech-test',
    voice: 'alloy-test',
    maxAudioBytes,
  })
}

describe('Router voice provider', () => {
  it('transcribes private bytes through the composed Router media client', async () => {
    const send = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ text: 'Dictated words' }))
    vi.stubGlobal('fetch', send)
    const voice = provider()
    const bytes = Uint8Array.from([0, 1, 2, 127, 128, 255])

    expect(voice.capabilities()).toEqual({ transcription: ['bytes'], synthesis: true })
    await expect(voice.transcribe({ audio: new Blob([bytes], { type: 'audio/webm;codecs=opus' }), language: 'en' }))
      .resolves.toEqual({ text: 'Dictated words' })
    const [url, init] = send.mock.calls[0]!
    expect(String(url)).toBe('https://router.example.test/v1/audio/transcriptions')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer router-key')
    const body = JSON.parse(String(init?.body))
    expect(body).toMatchObject({ model: 'whisper-test', language: 'en', response_format: 'json' })
    expect(body.input_audio).toEqual({ data: btoa(String.fromCharCode(...bytes)), format: 'webm' })
  })

  it('returns bounded speech bytes and maps the normalized synthesis options', async () => {
    const audio = Uint8Array.from([0xff, 0xfb, 0x90, 0, 0x80])
    const send = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(audio, {
      headers: { 'content-type': 'audio/mpeg' },
    }))
    vi.stubGlobal('fetch', send)

    await expect(provider().synthesize({ text: 'A voice note', voiceId: 'nova', speed: 1.1 })).resolves.toEqual({
      bytes: audio,
      contentType: 'audio/mpeg',
    })
    const [url, init] = send.mock.calls[0]!
    expect(String(url)).toBe('https://router.example.test/v1/audio/speech')
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'speech-test', input: 'A voice note', voice: 'nova', response_format: 'mp3', speed: 1.1,
    })
  })

  it('counts streamed audio chunks instead of trusting Content-Length', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Uint8Array.from([1, 2, 3]))
        controller.enqueue(Uint8Array.from([4, 5, 6]))
        controller.close()
      },
    }), { headers: { 'content-type': 'audio/mpeg' } })))

    await expect(provider(4).synthesize({ text: 'Bounded' })).rejects.toThrow('more than 4 bytes')
  })

  it('surfaces Router error bodies and rejects URL transcription without a request', async () => {
    const send = vi.fn(async () => Response.json({ error: { message: 'No speech capacity', code: 'capacity' } }, { status: 429 }))
    vi.stubGlobal('fetch', send)
    const voice = provider()

    await expect(voice.synthesize({ text: 'Hello' })).rejects.toThrow('429 No speech capacity')
    await expect(voice.transcribe({ audioUrl: 'https://media.example.test/audio.mp3' })).rejects.toThrow('private Blob audio')
    expect(send).toHaveBeenCalledTimes(1)
  })
})
