// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { VoiceNoteButton } from './react'
import type { VoiceAudio, VoiceProvider } from './types'

class FakeAudio {
  static instances: FakeAudio[] = []
  src: string
  preload = ''
  onplay: (() => void) | null = null
  onpause: (() => void) | null = null
  onended: (() => void) | null = null
  play = vi.fn(async () => { this.onplay?.() })
  pause = vi.fn(() => { this.onpause?.() })

  constructor(src?: string) {
    this.src = src ?? ''
    FakeAudio.instances.push(this)
  }
}

const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL
let createObjectURL: Mock<(blob: Blob) => string>
let revokeObjectURL: Mock<(url: string) => void>

beforeEach(() => {
  FakeAudio.instances = []
  createObjectURL = vi.fn(() => 'blob:voice-note')
  revokeObjectURL = vi.fn()
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })
  vi.stubGlobal('Audio', FakeAudio)
})

afterEach(() => {
  vi.unstubAllGlobals()
  if (originalCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: originalCreateObjectURL })
  else Reflect.deleteProperty(URL, 'createObjectURL')
  if (originalRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: originalRevokeObjectURL })
  else Reflect.deleteProperty(URL, 'revokeObjectURL')
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const audio: VoiceAudio = { bytes: Uint8Array.from([1, 2, 3, 4]), contentType: 'audio/mpeg' }

describe('VoiceNoteButton', () => {
  it('synthesizes on demand, plays and pauses, and revokes its object URL', async () => {
    const pending = deferred<VoiceAudio>()
    const provider: Pick<VoiceProvider, 'synthesize'> = { synthesize: vi.fn(() => pending.promise) }
    const { rerender, unmount } = render(<VoiceNoteButton provider={provider} text="A spoken answer" />)

    fireEvent.click(screen.getByLabelText('Play voice note'))
    expect(screen.getByLabelText('Cancel voice note')).toBeTruthy()
    expect(provider.synthesize).toHaveBeenCalledWith({ text: 'A spoken answer', signal: expect.any(AbortSignal) })
    await act(async () => pending.resolve(audio))

    const player = FakeAudio.instances[0]!
    expect(player.play).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('Pause voice note')).toBeTruthy()
    const blob = createObjectURL.mock.calls[0]?.[0] as Blob
    expect(blob.type).toBe('audio/mpeg')
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(audio.bytes)

    fireEvent.click(screen.getByLabelText('Pause voice note'))
    expect(player.pause).toHaveBeenCalledTimes(1)
    rerender(<VoiceNoteButton provider={provider} text="A different answer" />)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:voice-note')
    unmount()
  })

  it('cancels generation and ignores a late provider response', async () => {
    const pending = deferred<VoiceAudio>()
    const provider = { synthesize: vi.fn(() => pending.promise) }
    render(<VoiceNoteButton provider={provider} text="Cancel this" />)

    fireEvent.click(screen.getByLabelText('Play voice note'))
    fireEvent.click(screen.getByLabelText('Cancel voice note'))
    await act(async () => pending.resolve(audio))

    expect(FakeAudio.instances).toHaveLength(0)
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Play voice note')).toBeTruthy()
  })

  it('offers retry after a synthesis failure', async () => {
    const provider = { synthesize: vi.fn(async () => { throw new Error('Speech is temporarily unavailable') }) }
    render(<VoiceNoteButton provider={provider} text="Try again" />)

    await act(async () => { fireEvent.click(screen.getByLabelText('Play voice note')) })
    expect(screen.getByRole('alert').textContent).toContain('Speech is temporarily unavailable')
    expect(screen.getByLabelText('Retry voice note')).toBeTruthy()
  })
})


describe('VoiceNoteButton playback interruption', () => {
  it('treats pausing a pending play request as playback, not an error', async () => {
    const provider = { synthesize: vi.fn(async () => audio) }
    render(<VoiceNoteButton provider={provider} text="Pause quickly" />)

    await act(async () => { fireEvent.click(screen.getByLabelText('Play voice note')) })
    const player = FakeAudio.instances[0]!
    act(() => { player.onended?.() })
    player.play.mockImplementationOnce(async () => {
      player.onplay?.()
      throw new DOMException('Interrupted by pause', 'AbortError')
    })
    await act(async () => { fireEvent.click(screen.getByLabelText('Play voice note')) })
    fireEvent.click(screen.getByLabelText('Pause voice note'))
    await act(async () => { await Promise.resolve() })

    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText('Play voice note')).toBeTruthy()
  })
})
