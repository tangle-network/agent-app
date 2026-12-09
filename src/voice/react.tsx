import { useCallback, useEffect, useRef, useState } from 'react'
import type { VoiceProvider, VoiceSynthesisRequest } from './types'

export interface VoiceNoteButtonProps {
  provider: Pick<VoiceProvider, 'synthesize'>
  text: string
  options?: Partial<Omit<VoiceSynthesisRequest, 'text' | 'signal'>>
  disabled?: boolean
  className?: string
  onError?: (message: string) => void
}

type PlaybackState = 'idle' | 'loading' | 'ready' | 'playing' | 'error'

export function VoiceNoteButton({ provider, text, options, disabled = false, className, onError }: VoiceNoteButtonProps) {
  const [state, setState] = useState<PlaybackState>('idle')
  const [error, setError] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const urlRef = useRef<string | null>(null)
  const requestRef = useRef<AbortController | null>(null)
  const callbacksRef = useRef({ onError })
  callbacksRef.current = { onError }
  const optionsRef = useRef(options)
  optionsRef.current = options

  const release = useCallback(() => {
    requestRef.current?.abort()
    requestRef.current = null
    const audio = audioRef.current
    if (audio) {
      audio.onended = null
      audio.onplay = null
      audio.onpause = null
      audio.onerror = null
      audio.pause()
      audio.src = ''
      audioRef.current = null
    }
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current)
      urlRef.current = null
    }
  }, [])

  useEffect(() => {
    release()
    setState('idle')
    setError(null)
  }, [provider, text, options?.voiceId, options?.provider, options?.model, options?.format, options?.speed, release])

  useEffect(() => () => release(), [release])

  const fail = useCallback((cause: unknown) => {
    const message = cause instanceof Error && cause.message
      ? cause.message
      : 'The voice note could not be created. Try again.'
    setError(message)
    setState('error')
    callbacksRef.current.onError?.(message)
  }, [])

  const play = useCallback(async () => {
    const audio = audioRef.current
    if (!audio) return
    try {
      await audio.play()
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return
      fail(cause)
    }
  }, [fail])

  const generate = useCallback(async () => {
    const controller = new AbortController()
    requestRef.current = controller
    setError(null)
    setState('loading')
    try {
      const result = await provider.synthesize({ ...optionsRef.current, text, signal: controller.signal })
      if (requestRef.current !== controller) return
      if (!result.bytes.byteLength) throw new Error('The voice provider returned empty audio.')
      const bytes = result.bytes.slice()
      const url = URL.createObjectURL(new Blob([bytes.buffer], { type: result.contentType }))
      const audio = new Audio(url)
      urlRef.current = url
      audioRef.current = audio
      audio.preload = 'auto'
      audio.onplay = () => setState('playing')
      audio.onpause = () => setState(current => current === 'error' ? current : 'ready')
      audio.onended = () => setState('ready')
      audio.onerror = () => fail(new Error('This voice note could not be played. Try creating it again.'))
      setState('ready')
      requestRef.current = null
      await play()
    } catch (cause) {
      if (requestRef.current !== controller || controller.signal.aborted) return
      requestRef.current = null
      fail(cause)
    }
  }, [fail, play, provider, text])

  const onClick = useCallback(() => {
    if (state === 'loading') {
      release()
      setState('idle')
      return
    }
    if (state === 'playing') {
      audioRef.current?.pause()
      return
    }
    if (audioRef.current) {
      void play()
      return
    }
    void generate()
  }, [generate, play, release, state])

  const label = state === 'loading'
    ? 'Cancel voice note'
    : state === 'playing'
      ? 'Pause voice note'
      : state === 'error'
        ? 'Retry voice note'
        : 'Play voice note'

  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <button
        type="button"
        onClick={onClick}
        disabled={disabled || (!text.trim() && state !== 'loading')}
        aria-label={label}
        title={label}
        aria-pressed={state === 'playing'}
        data-state={state}
        className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs font-medium text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${className ?? ''}`}
      >
        {state === 'loading' ? <LoadingGlyph /> : state === 'playing' ? <PauseGlyph /> : <PlayGlyph />}
        <span>{state === 'loading' ? 'Creating…' : state === 'playing' ? 'Pause' : state === 'error' ? 'Retry' : 'Listen'}</span>
      </button>
      {error && state === 'error' && <span role="alert" className="min-w-0 text-xs text-destructive">{error}</span>}
    </span>
  )
}

function PlayGlyph() {
  return <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="m8 5 11 7-11 7V5Z" /></svg>
}

function PauseGlyph() {
  return <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M7 5h4v14H7zM13 5h4v14h-4z" /></svg>
}

function LoadingGlyph() {
  return <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
}
