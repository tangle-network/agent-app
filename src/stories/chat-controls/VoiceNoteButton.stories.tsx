import type { Meta, StoryObj } from '@storybook/react'
import { VoiceNoteButton } from '../../voice/react'
import type { VoiceProvider } from '../../voice/types'

function wavBytes(): Uint8Array {
  const sampleCount = 8_000
  const bytes = new Uint8Array(44 + sampleCount * 2)
  const view = new DataView(bytes.buffer)
  const write = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++) bytes[offset + index] = value.charCodeAt(index)
  }
  write(0, 'RIFF')
  view.setUint32(4, bytes.length - 8, true)
  write(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 8_000, true)
  view.setUint32(28, 16_000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  write(36, 'data')
  view.setUint32(40, sampleCount * 2, true)
  for (let index = 0; index < sampleCount; index++) {
    view.setInt16(44 + index * 2, Math.round(Math.sin(index / 20) * 2_000), true)
  }
  return bytes
}

const provider: Pick<VoiceProvider, 'synthesize'> = {
  synthesize: async () => {
    await new Promise(resolve => setTimeout(resolve, 250))
    return { bytes: wavBytes(), contentType: 'audio/wav' }
  },
}

const meta: Meta<typeof VoiceNoteButton> = {
  title: 'ChatControls/VoiceNoteButton',
  component: VoiceNoteButton,
  decorators: [Story => <div className="w-[576px] max-w-full p-4"><Story /></div>],
}
export default meta

type Story = StoryObj<typeof VoiceNoteButton>

export const Playback: Story = {
  args: { provider, text: 'This is a playable voice note.' },
}

export const Failure: Story = {
  args: {
    text: 'The provider is unavailable.',
    provider: { synthesize: async () => { throw new Error('Voice notes are temporarily unavailable. Try again.') } },
  },
}

export const Disabled: Story = {
  args: { provider, text: 'Voice notes are not available for this message.', disabled: true },
}
