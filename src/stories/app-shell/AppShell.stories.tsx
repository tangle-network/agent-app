import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import type { Harness } from '../../harness'
import { AgentSessionControls } from '../../web-react/agent-session-controls'
import {
  ChatComposer,
  ChatMessages,
  type ChatEmptyStateProps,
  type ChatUiMessage,
  type ProposalApprovalHandlers,
} from '../../web-react'
import { AppShell, type AppShellProps } from './shell'
import {
  chatThread,
  proposalAwaitingApprovalMessage,
  shellModels,
  shellSections,
  streamingAssistantMessage,
  withSessionStatus,
} from './fixtures'

const meta: Meta<typeof AppShell> = {
  title: 'App Shell/AppShell',
  component: AppShell,
  parameters: { layout: 'fullscreen' },
  args: {
    sections: shellSections,
    activeSessionId: 'launch-poster',
    pendingApprovals: 0,
    user: { name: 'Rowan Vale', email: 'rowan@example.com' },
    onToggleCollapse: () => console.log('toggle-collapse'),
    onOpenSettings: () => console.log('open-settings'),
  },
}

export default meta
type Story = StoryObj<typeof meta>

// ── shared scene ──────────────────────────────────────────────────────────────

interface SceneProps {
  args: AppShellProps
  messages: ChatUiMessage[]
  /** Marks the last assistant turn as in-flight (streaming cursor in the
   *  thread, Stop in the composer). */
  streaming?: boolean
  approval?: ProposalApprovalHandlers
  emptyState?: ChatEmptyStateProps
  /** Opt the transcript + composer into the quiet chrome / floating variants. */
  quiet?: boolean
}

/**
 * The composed scene every shell story renders. Sidebar collapse is real
 * (local state, not console.log) because it is the interaction the sidebar
 * variants exist to evaluate; everything else is a logged callback.
 */
function ShellScene({ args, messages, streaming = false, approval, emptyState, quiet = false }: SceneProps) {
  const [collapsed, setCollapsed] = useState(false)
  const [model, setModel] = useState(shellModels[0]!.id)
  const [agent, setAgent] = useState('editor')
  const [harness, setHarness] = useState<Harness>('opencode')
  const [effort, setEffort] = useState('high')
  const composerControls = <AgentSessionControls models={shellModels} model={model} onModelChange={setModel}
    agents={{ value: agent, onChange: setAgent, options: [{ value: 'editor', label: 'Editor' }, { value: 'review', label: 'Reviewer' }] }}
    harness={harness} onHarnessChange={setHarness} effort={effort} onEffortChange={setEffort}
    effortLevels={(model === shellModels[0]!.id ? ['low', 'medium', 'high'] : ['low', 'medium']).map(id => ({ id, label: id }))} />
  return (
    <AppShell
      {...args}
      sidebarCollapsed={collapsed}
      onToggleCollapse={() => setCollapsed((v) => !v)}
      composer={
        <ChatComposer
          onSend={(message) => console.log('send', message)}
          onCancel={() => console.log('cancel-stream')}
          isStreaming={streaming}
          placeholder="Message the agent…"
          controls={composerControls}
          floating={quiet}
        />
      }
    >
      <ChatMessages
        messages={messages}
        models={shellModels}
        loading={streaming}
        approval={approval}
        emptyState={emptyState}
        userLabel="You"
        agentLabel="Agent"
        onToolCallClick={(call) => console.log('tool-call', call.id)}
        chrome={quiet ? 'quiet' : 'labeled'}
      />
    </AppShell>
  )
}

// ── domain states ─────────────────────────────────────────────────────────────

/** The everyday state: a long settled thread with reasoning, tool chips,
 *  per-message cost lines, and one background session still running. */
export const Default: Story = {
  name: 'Default — populated thread',
  render: (args) => <ShellScene args={args} messages={chatThread} />,
}

function FloatingActionsScene({ args }: { args: AppShellProps }) {
  const [panel, setPanel] = useState<'share' | 'actions' | null>(null)
  return (
    <div className="relative">
      <ShellScene
        args={{
          ...args,
          onShare: () => setPanel('share'),
          onOpenThreadMenu: () => setPanel('actions'),
        }}
        messages={chatThread}
      />
      {panel && (
        <div
          role="dialog"
          aria-label={panel === 'share' ? 'Share conversation' : 'Conversation actions'}
          className="absolute right-3 top-14 z-20 rounded-xl border border-border bg-card p-4 shadow-lg"
        >
          <p className="mb-3 text-sm font-medium text-foreground">
            {panel === 'share' ? 'Share conversation' : 'Conversation actions'}
          </p>
          <button
            type="button"
            onClick={() => setPanel(null)}
            className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            Close
          </button>
        </div>
      )}
    </div>
  )
}

/** Optional actions open stateful fixture panels without reserving a header. */
export const FloatingActions: Story = {
  name: 'Optional floating actions',
  render: (args) => <FloatingActionsScene args={args} />,
}

/** A turn in flight: partial assistant text with a live tool call, streaming
 *  cursor on the last message, and the composer's Stop button. */
export const Streaming: Story = {
  args: {
    sections: withSessionStatus(shellSections, 'launch-poster', 'running'),
  },
  render: (args) => (
    <ShellScene args={args} messages={[...chatThread.slice(0, 10), streamingAssistantMessage]} streaming />
  ),
}

/** First run in a fresh workspace: `ChatMessages` with no messages falls back
 *  to the branded `ChatEmptyState` with three concrete doors. */
export const EmptyState: Story = {
  name: 'Empty state',
  args: { activeSessionId: null },
  render: (args) => (
    <ShellScene
      args={args}
      messages={[]}
      emptyState={{
        productName: 'Agent',
        headline: 'What should the agent work on?',
        subline:
          'Describe the outcome you want. The agent works through it step by step, and pauses for your approval before anything irreversible.',
        doors: [
          {
            label: 'Review pending approvals',
            description: 'Two proposals are waiting on a human ruling.',
            onSelect: () => console.log('door: approvals'),
          },
          {
            label: 'Start from a template',
            description: 'Launch a campaign workspace with the standard checklist.',
            onSelect: () => console.log('door: template'),
          },
          {
            label: 'Audit last week’s spend',
            description: 'Token usage and cost across every active workspace.',
            onSelect: () => console.log('door: spend-audit'),
          },
        ],
      }}
    />
  ),
}

/** The quiet transcript end to end: label-free rows with hover-revealed meta
 *  lanes + the floating composer, inside the full shell. This is the
 *  Conductor/qm-comparison surface — evaluate it against Default. */
export const QuietTranscript: Story = {
  name: 'Quiet transcript',
  render: (args) => <ShellScene args={args} messages={chatThread} quiet />,
}

/** The approval gate, end to end: the queued proposal card gets Approve /
 *  Reject buttons, the sidebar shows the pending count, and the active sidebar
 *  session carries the amber awaiting-approval dot. */
export const ProposalPending: Story = {
  name: 'Proposal pending',
  args: {
    pendingApprovals: 1,
    sections: withSessionStatus(shellSections, 'launch-poster', 'approval'),
  },
  render: (args) => (
    <ShellScene
      args={args}
      messages={[...chatThread.slice(0, 1), proposalAwaitingApprovalMessage]}
      approval={{
        onApprove: (proposalId, toolCallId) => console.log('approve', proposalId, toolCallId),
        onReject: (proposalId, toolCallId) => console.log('reject', proposalId, toolCallId),
      }}
    />
  ),
}

/** Phone: the sidebar is hidden below `md` and the header's panel button opens
 *  it as a drawer (tap it — the drawer is live local state, like production). */
export const Mobile: Story = {
  name: 'Mobile viewport',
  globals: { viewport: { value: 'mobile2', isRotated: false } },
  render: (args) => <ShellScene args={args} messages={chatThread} />,
}
