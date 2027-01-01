import type { Meta, StoryObj } from '@storybook/react'
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@tangle-network/sandbox-ui/primitives'
import { Paperclip, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

import type { Harness } from '../../harness'

import { AgentSessionControls, ChatComposer, ComposerModeControls, ModelPicker, type ComposerFile, type MentionItem } from '../../web-react'
import {
  catalogModels,
  DEFAULT_MODEL_ID,
  pendingComposerFiles,
  pendingComposerFilesWithError,
  pendingComposerImageFiles,
  withPopoverHeadroom,
} from './fixtures'

/**
 * Mirrors the playground's ComposerRoute state wiring: the model pill sits on
 * the composer's own action row (`controlsPlacement: 'inline'`, the default),
 * with the `above` opt-out as the fifth state. Each state story is interactive
 * (type, attach chips, Stop), so hover/focus polish is judgeable live.
 *
 * Every story docks a `ModelPicker`, whose popover opens UPWARD — so the whole
 * file wraps in `withPopoverHeadroom` (anchors the composer at the bottom of
 * a 520px block) and clicking the pill can never clip into unscrollable
 * negative-Y space, whatever the canvas height.
 */

function useModelPill() {
  const [model, setModel] = useState(DEFAULT_MODEL_ID)
  return <ModelPicker value={model} onChange={setModel} models={catalogModels} />
}

function Demo({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-semibold text-muted-foreground">
        {title}
      </h3>
      <div className="rounded-2xl border border-card-edge bg-card p-4">{children}</div>
    </section>
  )
}

const meta: Meta<typeof ChatComposer> = {
  title: 'ChatControls/ChatComposer',
  component: ChatComposer,
  // The width comes first so it wraps the composer directly. Inside the headroom row a composer with no width of its
  // own shrank to a sliver one letter wide.
  decorators: [
    (Story) => (
      <div className="w-[576px] max-w-full p-4">
        <Story />
      </div>
    ),
    withPopoverHeadroom,
  ],
}

export default meta
type Story = StoryObj<typeof ChatComposer>

/** Default — model pill on the action row, empty input, Send disabled. */
export const Empty: Story = {
  render: () => (
    <ChatComposer
      onSend={(message) => console.log('send', message)}
      placeholder="Message the agent…"
      controls={useModelPill()}
    />
  ),
}

/** Focused — the card ring stays visible without an outline inside the input. */
export const KeyboardFocus: Story = {
  name: 'Keyboard focus',
  render: () => (
    <ChatComposer
      autoFocus
      onSend={(message) => console.log('send', message)}
      placeholder="Message the agent…"
      controls={useModelPill()}
    />
  ),
}

/** One line — a draft that fits shares the row with the plus, the model pill and Send, its text level with their
 *  centre. Typing past the row moves the text above the buttons; Typed shows that wrapped state. */
export const OneLine: Story = {
  name: 'One line',
  render: () => (
    <ChatComposer
      onSend={(message) => console.log('send', message)}
      placeholder="Message the agent…"
      controls={useModelPill()}
      onAttach={(files) => console.log('attach', files.length)}
      initialValue="Ship it"
    />
  ),
}

/** One line at phone width — with only the plus and Send beside it, a short draft keeps the row on a phone too. */
export const OneLinePhone: Story = {
  name: 'One line at phone width',
  render: () => (
    <div className="w-[358px] max-w-full">
      <ChatComposer
        onSend={(message) => console.log('send', message)}
        placeholder="Message the agent…"
        onAttach={(files) => console.log('attach', files.length)}
        initialValue="Ship it"
      />
    </div>
  ),
}

/** Focus the input to expand it, or start dictation while the composer is at rest.
 *  The transcript comes from a local fixture. Stop returns to the idle composer. */
function PhoneComposer({ streaming = false }) {
  const [running, setRunning] = useState(streaming)
  return (
    <div className="w-[358px] max-w-full">
      <ChatComposer
        twoRows oneRowWhileEmpty
        controls={useModelPill()}
        isStreaming={running} sendWhileStreaming
        onSend={() => setRunning(true)}
        onCancel={() => setRunning(false)}
        onStopAndSend={() => setRunning(true)}
        voice={{ provider: { transcribe: async () => ({ text: 'Compare the field notes.' }) } }}
      />
    </div>
  )
}

export const PhoneWhileEmpty: Story = { render: () => <PhoneComposer /> }
export const PhoneWhileRunning: Story = { render: () => <PhoneComposer streaming /> }

/** Typed — Send enabled. */
export const Typed: Story = {
  render: () => (
    <ChatComposer
      onSend={(message) => console.log('send', message)}
      placeholder="Message the agent…"
      controls={useModelPill()}
      initialValue="Create a workflow that reviews opened PRs with a cheap but good model and posts the review as a comment."
    />
  ),
}

/** Streaming — Send becomes Stop; the textarea stays editable for the next turn. */
export const Streaming: Story = {
  render: () => (
    <ChatComposer
      onSend={(message) => console.log('send', message)}
      onCancel={() => console.log('cancel')}
      isStreaming
      placeholder="Message the agent…"
      controls={useModelPill()}
    />
  ),
}

function AddMenuDemo() {
  const [files, setFiles] = useState<typeof pendingComposerFiles>([])
  return (
    <ChatComposer
      onSend={() => setFiles([])}
      placeholder="Message the agent…"
      controls={useModelPill()}
      onAttach={(picked) => {
        const next = Array.from(picked, (file) => ({
          id: crypto.randomUUID(), name: file.name, kind: 'file' as const, status: 'ready' as const,
        }))
        setFiles((current) => [...current, ...next])
      }}
      renderAttachButton={({ openFilePicker, disabled }) => (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon" disabled={disabled} aria-label="Add files or use tools">
              <Plus className="size-5" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start">
            <DropdownMenuItem onSelect={openFilePicker}><Paperclip aria-hidden />Attach photos or files</DropdownMenuItem>
            <DropdownMenuItem disabled={!files.length} onSelect={() => setFiles([])}>
              <Trash2 aria-hidden />Remove all attachments
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      pendingFiles={files}
      onRemoveFile={(id) => setFiles((current) => current.filter((file) => file.id !== id))}
    />
  )
}

export const AddMenu: Story = {
  name: 'One menu for files and tools',
  render: () => <AddMenuDemo />,
}

/** Attachments — attach + attach-folder buttons, drag-drop, pending chips. */
export const WithAttachments: Story = {
  name: 'With attachments',
  render: () => (
    <ChatComposer
      onSend={(message) => console.log('send', message)}
      placeholder="Ask the agent to inspect files…"
      controls={useModelPill()}
      onAttach={(files) => console.log('attach', files.length)}
      onAttachFolder={(files) => console.log('attach folder', files.length)}
      onRemoveFile={(id) => console.log('remove', id)}
      pendingFiles={pendingComposerFiles}
    />
  ),
}

/** Attachment chip in the error tone, alongside ready + uploading. The chip
 *  names the reason and offers Retry, so a failed upload is recoverable
 *  without re-picking the file. */
export const WithAttachmentError: Story = {
  name: 'With attachment error',
  render: () => (
    <ChatComposer
      onSend={(message) => console.log('send', message)}
      placeholder="Ask the agent to inspect files…"
      controls={useModelPill()}
      onAttach={(files) => console.log('attach', files.length)}
      onRemoveFile={(id) => console.log('remove', id)}
      onRetryFile={(id) => console.log('retry', id)}
      pendingFiles={pendingComposerFilesWithError}
    />
  ),
}

/** Image thumbnails + a context row — the full staging surface. Paste a
 *  screenshot into the input to watch a `pasted-image-<n>.png` file arrive. */
export const WithImageAttachments: Story = {
  name: 'With image attachments',
  render: () => (
    <ChatComposer
      onSend={(message) => console.log('send', message)}
      placeholder="Paste a screenshot…"
      controls={useModelPill()}
      contextItems={[
        { id: 'c1', label: 'src/web-react/chat-composer.tsx' },
        { id: 'c2', label: 'Design review thread', onRemove: () => console.log('remove context') },
      ]}
      onAttach={(files) => console.log('attach', files.length)}
      onRejectFiles={(rejections) => console.log('rejected', rejections.map((r) => r.reason))}
      onRemoveFile={(id) => console.log('remove', id)}
      accept="image/*"
      canSubmitAttachmentsOnly
      pendingFiles={pendingComposerImageFiles}
      trailing={<span className="text-xs text-muted-foreground">4.2k</span>}
    />
  ),
}

/** A host can preview local pictures before sending without uploading them. */
export const LocalPreviews: Story = {
  name: 'Paste a picture and a question',
  render: function LocalPreviews() {
    const [files, setFiles] = useState<File[]>([])
    const [queue, setQueue] = useState<ComposerFile[]>([])
    useEffect(() => {
      const previews = files.map<ComposerFile>((file, index) => ({
        id: String(index), name: file.name, kind: 'file', status: 'ready', previewUrl: URL.createObjectURL(file),
      }))
      setQueue(previews)
      return () => previews.forEach(file => URL.revokeObjectURL(file.previewUrl!))
    }, [files])
    return (
      <ChatComposer
        accept="image/png,image/jpeg,image/webp"
        placeholder="Paste a picture and a question…"
        onSend={() => setFiles([])}
        onAttach={picked => {
          const next = Array.from(picked)
          setFiles(current => [...current, ...next])
        }}
        pendingFiles={queue}
        renderPendingFiles={pending => (
          <ul aria-label="Selected pictures" className="mb-2 flex flex-wrap gap-2">
            {pending.map(file => (
              <li key={file.id} className="relative">
                <img src={file.previewUrl} alt={file.name} className="size-24 rounded-xl border border-border object-cover" />
                <Button type="button" size="icon" variant="outline" className="absolute right-1 top-1 rounded-full bg-background"
                  aria-label={`Remove ${file.name}`} onClick={() => setFiles(current => current.filter((_, index) => String(index) !== file.id))}>
                  <X className="size-4" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
      />
    )
  },
}

const MENTION_FILES: MentionItem[] = [
  { id: 'src/web-react/chat-composer.tsx', label: 'chat-composer.tsx', detail: 'src/web-react/chat-composer.tsx', kind: 'file' },
  { id: 'src/web-react/mention-editor.tsx', label: 'mention-editor.tsx', detail: 'src/web-react/mention-editor.tsx', kind: 'file' },
  { id: 'docs/api/web-react.md', label: 'web-react.md', detail: 'docs/api/web-react.md', kind: 'file' },
  { id: 'README.md', label: 'README.md', detail: 'README.md', kind: 'file' },
]

/** Mention mode — type `@` to open the file popover (the TipTap editor loads
 *  lazily on this story's first render). Picking a row inserts an atomic pill
 *  that serializes to `@<path>`; the suggestion panel portals through
 *  PopoverSurface, so no host box can clip it. */
export const WithMentions: Story = {
  name: 'With mentions',
  render: () => (
    <ChatComposer
      onSend={(message) => console.log('send', message)}
      placeholder="Type @ to mention a workspace file…"
      controls={useModelPill()}
      mention={{
        fetchItems: async (query) => {
          const q = query.toLowerCase()
          return MENTION_FILES.filter(
            (file) => file.label.toLowerCase().includes(q) || file.id.toLowerCase().includes(q),
          )
        },
        onMentionsChange: (mentions) => console.log('mentions', mentions.map((m) => m.id)),
      }}
    />
  ),
}

const MENTION_AGENTS: MentionItem[] = [
  { id: 'research-lead', label: 'Research Lead', detail: 'Finds risks and prior art', kind: 'agent' },
  { id: 'writer', label: 'Writer', detail: '@writer', kind: 'agent' },
]

/** Agents and files share the `@` popover: the workspace's agents first (a
 *  handful), then the box's files. A picked agent serializes to `@<handle>`
 *  and the turn is addressed to it; `useFileMentions({ agents })` builds
 *  exactly this provider from a roster and the file index. */
export const WithAgentMentions: Story = {
  name: 'With agent mentions',
  render: () => (
    <ChatComposer
      onSend={(message) => console.log('send', message)}
      placeholder="Type @ to address an agent or mention a file…"
      controls={useModelPill()}
      mention={{
        fetchItems: async (query) => {
          const q = query.toLowerCase()
          const agents = MENTION_AGENTS.filter((agent) => agent.label.toLowerCase().includes(q) || agent.id.includes(q))
          const files = MENTION_FILES.filter((file) => file.label.toLowerCase().includes(q) || file.id.toLowerCase().includes(q))
          return [...agents, ...files]
        },
        onMentionsChange: (mentions) => console.log('mentions', mentions.map((m) => `${m.kind}:${m.id}`)),
      }}
    />
  ),
}

/** Above placement — the pill floats outside the card; no focus hint. */
export const AbovePlacement: Story = {
  name: 'Above placement',
  render: () => (
    <ChatComposer
      onSend={(message) => console.log('send', message)}
      placeholder="Message the agent…"
      controls={useModelPill()}
      controlsPlacement="above"
      focusShortcut={false}
    />
  ),
}

/** Disabled — input + send blocked (e.g. while restoring a session). */
export const Disabled: Story = {
  render: () => (
    <ChatComposer
      onSend={(message) => console.log('send', message)}
      placeholder="Restoring the session…"
      controls={useModelPill()}
      initialValue="This draft is preserved but not editable yet."
      disabled
    />
  ),
}

/** Floating — the opt-in two-layer soft shadow; radius, ring, and controls
 *  layout are unchanged (elevation only). Compare against Default. */
export const Floating: Story = {
  render: () => (
    <ChatComposer
      onSend={(message) => console.log('send', message)}
      placeholder="Message the agent…"
      controls={useModelPill()}
      floating
    />
  ),
}

/** Flat vs floating side by side — the elevation-only diff, judged against
 *  both themes via the toolbar. */
export const FlatVsFloating: Story = {
  name: 'Flat vs floating',
  decorators: [
    (Story) => (
      <div className="w-[640px] max-w-full p-4">
        <Story />
      </div>
    ),
  ],
  render: () => {
    const pill = useModelPill()
    return (
      <div className="space-y-7">
        <Demo title="current: flat">
          <ChatComposer onSend={() => {}} placeholder="Message the agent…" controls={pill} />
        </Demo>
        <Demo title="new: floating">
          <ChatComposer onSend={() => {}} placeholder="Message the agent…" controls={pill} floating />
        </Demo>
      </div>
    )
  },
}

/** The canon send shape: 34px circular inverted arrow (stop: circular outlined
 *  square), the grammar the legacy sandbox-ui AgentComposer shipped. */
export const IconSend: Story = {
  name: 'Icon send (canon)',
  render: () => (
    <ChatComposer
      onSend={(message) => console.log('send', message)}
      placeholder="Message the agent…"
      controls={useModelPill()}
      sendVariant="icon"
      floating
    />
  ),
}

/** A constrained composer can occupy one pane on a wide screen or the whole phone. */
export const InlineSessionFooter: Story = {
  render: function InlineSessionFooter() {
    const [model, setModel] = useState(DEFAULT_MODEL_ID)
    const [harness, setHarness] = useState<Harness>('claude-code')
    const [effort, setEffort] = useState('low')
    return <div className="w-[min(742px,calc(100vw-2rem))]">
      <ChatComposer onSend={() => {}} onAttach={() => {}} onAttachFolder={() => {}}
        controls={<AgentSessionControls layout="inline" models={catalogModels}
          model={model} onModelChange={setModel} harness={harness} onHarnessChange={setHarness}
          effort={effort} onEffortChange={setEffort} />}
      />
    </div>
  },
}

/** Phone width (358px card inside a 390px viewport): a Plan chip in the
 *  controls slot and the session controls in the trailing slot cannot share a
 *  line with Send, so the trailing group and Send wrap below, right-aligned,
 *  instead of being drawn over the chip. */
export const PhoneWidthPlanAndPicker: Story = {
  name: 'Phone width — Plan chip and trailing picker',
  decorators: [
    (Story) => (
      <div className="w-[358px] max-w-full">
        <Story />
      </div>
    ),
  ],
  render: function PhoneWidth() {
    const [plan, setPlan] = useState(false)
    const [model, setModel] = useState(DEFAULT_MODEL_ID)
    const [harness, setHarness] = useState<Harness>('claude-code')
    const [effort, setEffort] = useState('medium')
    return (
      <ChatComposer
        onSend={() => {}}
        placeholder="Ask about compliance, filings, or regulations..."
        onAttach={() => {}}
        controls={<ComposerModeControls planMode={{ enabled: plan, setEnabled: setPlan }} />}
        trailing={
          <AgentSessionControls
            models={catalogModels}
            model={model}
            onModelChange={setModel}
            harness={harness}
            onHarnessChange={setHarness}
            effort={effort}
            onEffortChange={setEffort}
          />
        }
      />
    )
  },
}

/** Pill vs both icon tones — the canon shape and the opt-in brand surface. */
export const PillVsIconSend: Story = {
  name: 'Pill vs icon send tones',
  decorators: [
    (Story) => (
      <div className="w-[640px] max-w-full p-4">
        <Story />
      </div>
    ),
  ],
  render: () => {
    const pill = useModelPill()
    return (
      <div className="space-y-7">
        <Demo title="pill send (current default)">
          <ChatComposer onSend={() => {}} placeholder="Message the agent…" controls={pill} />
        </Demo>
        <Demo title="icon send — contrast (default)">
          <ChatComposer onSend={() => {}} placeholder="Message the agent…" controls={pill} sendVariant="icon" />
        </Demo>
        <Demo title="icon send — primary">
          <ChatComposer onSend={() => {}} placeholder="Message the agent…" controls={pill} sendVariant="icon" sendTone="primary" />
        </Demo>
        <Demo title="icon send — contrast, typed + floating">
          <ChatComposer onSend={() => {}} initialValue="Ship the weekly report every Monday." controls={pill} sendVariant="icon" floating />
        </Demo>
        <Demo title="icon send — primary, typed + floating">
          <ChatComposer onSend={() => {}} initialValue="Ship the weekly report every Monday." controls={pill} sendVariant="icon" sendTone="primary" floating />
        </Demo>
      </div>
    )
  },
}

/** Every ComposerRoute state side by side — the spacing/polish audit. */
export const AllStates: Story = {
  name: 'All states',
  decorators: [
    (Story) => (
      <div className="w-[640px] max-w-full p-4">
        <Story />
      </div>
    ),
  ],
  render: () => {
    const pill = useModelPill()
    return (
      <div className="space-y-7">
        <Demo title="Default — model pill on the action row, empty">
          <ChatComposer onSend={() => {}} placeholder="Message the agent…" controls={pill} />
        </Demo>
        <Demo title="Typed — Send enabled">
          <ChatComposer
            onSend={() => {}}
            placeholder="Message the agent…"
            controls={pill}
            initialValue="Create a workflow that reviews opened PRs with a cheap but good model and posts the review as a comment."
          />
        </Demo>
        <Demo title="Streaming — Send becomes Stop">
          <ChatComposer onSend={() => {}} onCancel={() => {}} isStreaming placeholder="Message the agent…" controls={pill} />
        </Demo>
        <Demo title="Attachments — attach button, drag-drop, pending chips">
          <ChatComposer
            onSend={() => {}}
            placeholder="Ask the agent to inspect files…"
            controls={pill}
            onAttach={() => {}}
            onAttachFolder={() => {}}
            onRemoveFile={() => {}}
            pendingFiles={pendingComposerFiles}
          />
        </Demo>
        <Demo title="Attachment error tone">
          <ChatComposer
            onSend={() => {}}
            placeholder="Ask the agent to inspect files…"
            controls={pill}
            onAttach={() => {}}
            onRemoveFile={() => {}}
            pendingFiles={pendingComposerFilesWithError}
          />
        </Demo>
        <Demo title="Above placement — pill outside the card (no focus hint)">
          <ChatComposer
            onSend={() => {}}
            placeholder="Message the agent…"
            controls={pill}
            controlsPlacement="above"
            focusShortcut={false}
          />
        </Demo>
        <Demo title="Disabled — restoring">
          <ChatComposer onSend={() => {}} placeholder="Restoring the session…" controls={pill} disabled />
        </Demo>
      </div>
    )
  },
}
