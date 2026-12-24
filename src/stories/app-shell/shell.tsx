import type { ReactNode } from 'react'
import { Clock3, MoreHorizontal, Share2, ShieldCheck, SquarePen } from 'lucide-react'
import { AgentWorkspaceLayout } from '../../workspace-react'
import { TangleKnot } from '../../brand'

export type SessionStatus = 'idle' | 'running' | 'approval'

interface ShellSession {
  id: string
  title: string
  /** `running` shows a spinner, `approval` an amber dot — the two states a
   *  background agent session can be in while you're looking at another one. */
  status?: SessionStatus
}

export interface ShellSessionSection {
  id: string
  label: string
  sessions: ShellSession[]
}

interface ShellUser {
  name: string
  email: string
}

export interface AppShellProps {
  sections: ShellSessionSection[]
  activeSessionId?: string | null
  sidebarCollapsed?: boolean
  pendingApprovals?: number
  user?: ShellUser | null
  onToggleCollapse?: () => void
  onOpenSettings?: () => void
  onShare?: () => void
  onOpenThreadMenu?: () => void
  /** The thread — typically `<ChatMessages/>`. Rendered in the scroll area. */
  children?: ReactNode
  /** Typically `<ChatComposer/>`; pinned to the bottom of the main column and
   *  aligned to the same `max-w-3xl` reading column `ChatMessages` uses. */
  composer?: ReactNode
}

export function AppShell(props: AppShellProps) {
  const sessions = props.sections.flatMap(section => section.sessions.map(session => ({
    ...session, updatedAt: null, status: session.status === 'approval' ? 'attention' as const
      : session.status === 'running' ? 'running' as const : undefined,
  })))
  return <AgentWorkspaceLayout product={{ name: 'Workspace', mark: <TangleKnot />, href: '#home' }}
    user={props.user} settingsHref={null} onSettingsClick={props.onOpenSettings}
    railCollapsed={props.sidebarCollapsed} onRailCollapsedChange={props.onToggleCollapse}
    sessions={{ icon: Clock3, label: 'Recent chats', href: '#history', sessions,
      activeSessionId: props.activeSessionId, hrefForSession: id => '#' + id, presentation: 'group' }}
    navItems={[{ id: 'new', label: 'New chat', icon: SquarePen, href: '#new' },
      { id: 'approvals', label: 'Approvals', icon: ShieldCheck, href: '#approvals', badge: props.pendingApprovals }]}
    contentClassName="relative flex h-full min-h-0 flex-col overflow-hidden">
    {(props.onShare || props.onOpenThreadMenu) && <div className="absolute right-3 top-3 z-10 flex gap-2">
      {props.onShare && <button className="tangle-rail-button" aria-label="Share chat" onClick={props.onShare}><Share2 size={16} /></button>}
      {props.onOpenThreadMenu && <button className="tangle-rail-button" aria-label="Chat actions" onClick={props.onOpenThreadMenu}><MoreHorizontal size={16} /></button>}
    </div>}
    <div className="min-h-0 flex-1 overflow-y-auto">{props.children}</div>
    <div className="mx-auto w-full max-w-3xl shrink-0 px-3 pb-3">{props.composer}</div>
  </AgentWorkspaceLayout>
}
