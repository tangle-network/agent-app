export type VoiceTranscriptionInputKind = 'bytes' | 'url'

export interface VoiceCapabilities {
  transcription: readonly VoiceTranscriptionInputKind[]
  synthesis: boolean
}

export interface VoiceTranscriptSegment {
  start: number
  end: number
  text: string
  speaker?: string
}

export interface VoiceTranscript {
  text: string
  language?: string
  durationSeconds?: number
  segments?: VoiceTranscriptSegment[]
}

export interface VoiceAudio {
  bytes: Uint8Array
  contentType: string
  durationSeconds?: number
}

interface VoiceRequestOptions {
  signal?: AbortSignal
  idempotencyKey?: string
}

export type VoiceTranscriptionRequest = VoiceRequestOptions & {
  language?: string
} & (
  | { audio: Blob; audioUrl?: never }
  | { audioUrl: string; audio?: never }
)

export interface VoiceSynthesisRequest extends VoiceRequestOptions {
  text: string
  voiceId?: string
  provider?: string
  model?: string
  format?: 'mp3' | 'wav' | 'ogg'
  speed?: number
}

export interface VoiceProvider {
  capabilities(): VoiceCapabilities
  transcribe(request: VoiceTranscriptionRequest): Promise<VoiceTranscript>
  synthesize(request: VoiceSynthesisRequest): Promise<VoiceAudio>
}
