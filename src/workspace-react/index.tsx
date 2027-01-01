import { RailExpandable, SidebarProvider, useSidebar, type SidebarLayoutNavItem, type SidebarLayoutProps } from '@tangle-network/sandbox-ui/dashboard'
import { ChatSidebar, type ChatSidebarProps, type ChatSidebarEntry } from '@tangle-network/ui/chat'
import { useLiveTime, useLocalTime } from '@tangle-network/ui/hooks'
import { Ellipsis, ExternalLink, MessagesSquare } from 'lucide-react'
import { useState, useSyncExternalStore, type ReactNode } from 'react'

import { useWorkspacePrewarm, WorkspacePrewarmContext, type UseWorkspacePrewarmOptions } from '../web-react/workspace-prewarm'

import type { WorkspaceAppRecord } from '../workspace-apps'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@tangle-network/ui/primitives'
import {
  AgentRailIdentity, WorkspaceAccount, DefaultLink,
  type AgentProductIdentity, type AgentWorkspaceIdentity, type WorkspaceAccountOptions,
} from './rail-identity'

import {
  buildSessionNavItem,
  composeSidebarSessions,
  resolveActiveNavId,
  shortSessionTime,
  type NavRouteDef,
  type RailPrefetch,
  type SessionRailPresentation,
  type SessionRailSubItem,
  type SessionRowActions,
  type SessionSummary,
} from '../session-shell'

type WorkspaceIcon = SidebarLayoutNavItem['icon']

function routePathFromHref(href: string, base: string): string | null {
  const path = href.split(/[?#]/, 1)[0] ?? ''
  const root = base.replace(/\/+$/, '')
  if (path === root) return '/'
  if (!path.startsWith(`${root}/`)) return null
  return path.slice(root.length)
}

/**
 * A rail row's href must be a local route path; its query and fragment are
 * allowed (`routePathFromHref` drops them for active matching). A bad href
 * drops that row and reports it, since throwing here renders the product's
 * error page for the whole workspace.
 */
function localRailHref(kind: 'app' | 'agent', id: string, href: string): string | null {
  if (href.startsWith('/') && !href.startsWith('//') && !href.includes('\\')) return href
  console.error(`Workspace ${kind} href must be a local route path; dropped ${kind} ${id}: ${href}`)
  return null
}

/** The session data and product-owned URLs needed by the default workspace. */
export interface AgentWorkspaceSessionConfig {
  /** Icon shown beside the expandable History row. */
  icon: WorkspaceIcon
  /** Id for the session row; defaults to `history`. */
  id?: string
  /** Product copy for the session row; defaults to `History`. */
  label?: string
  /** Full-history route used by the row and overflow item. */
  href: string
  /** Product-owned URL for an individual session. */
  hrefForSession: (sessionId: string) => string
  /** Server-loaded rows, ordered by the product's query. */
  sessions: SessionSummary[]
  /** Sessions created by another tab before the loader revalidates. */
  optimisticSessions?: SessionSummary[]
  /** Number of rows shown in the rail before the full-history link. */
  limit?: number
  /** Total persisted session count, used to decide whether overflow exists. */
  totalCount?: number
  /** Session currently open in the route. */
  activeSessionId?: string | null
  /** Sessions with a live turn. */
  respondingSessionIds?: ReadonlySet<string>
  /** Live unread ids from the product's event channel. */
  liveUnreadIds?: ReadonlySet<string>
  /** Ids this tab has opened since the loader ran. */
  locallyReadIds?: ReadonlySet<string>
  /** Optional product-owned rename/delete/pin actions. */
  actions?: SessionRowActions<WorkspaceIcon>
  /** Label for the overflow row. Defaults to `View all chats`. */
  overflowLabel?: string
  /** Empty state for the expanded rail row. Defaults to `No chats yet`. */
  emptyLabel?: string
  /** Fallback title for untitled sessions. */
  untitledLabel?: string
  /** Router prefetch behavior for session links. */
  prefetch?: RailPrefetch
  /** Whether History starts expanded. Defaults to `true`. */
  defaultOpen?: boolean
  /** Group chats by day and show running work first. */
  presentation?: SessionRailPresentation
}

/**
 * Registered apps shown under one expandable workspace destination.
 * Products supply authorized rows and their real route; preview URLs never
 * become navigation hrefs.
 */
export interface AgentWorkspaceAppsConfig {
  icon: WorkspaceIcon
  items: readonly Pick<WorkspaceAppRecord, 'id' | 'name'>[]
  hrefForApp: (appId: string) => string
  prefetch?: RailPrefetch
}

/** One agent in the workspace roster the rail lists. */
export interface AgentWorkspaceAgentRow {
  /** The stable profile id. */
  id: string
  name: string
  /** What the composer's `@` carries; shown beside the name. */
  handle?: string
}

/**
 * The workspace's agents under one expandable rail row, like Apps: each row
 * opens the agent's own thread (its direct line and its feed), and an optional
 * create route adds "New agent". Products supply authorized rows and real
 * routes; the roster comes from the product's agent-profile catalog.
 */
export interface AgentWorkspaceAgentsConfig {
  icon: WorkspaceIcon
  items: readonly AgentWorkspaceAgentRow[]
  hrefForAgent: (agentId: string) => string
  /** Row label. Defaults to `Agents`. */
  label?: string
  /** Route that creates an agent; adds a "New agent" row at the end. */
  createHref?: string
  /** Label for the create row. Defaults to `New agent`. */
  createLabel?: string
  prefetch?: RailPrefetch
}

/** Route data for the shared active-nav resolver. */
export interface AgentWorkspaceActiveRoute {
  /** Current browser pathname, including the product's workspace base. */
  pathname: string
  /** Product route root, for example `/app/ws_123`. */
  base: string
  /** Product-owned rail routes, relative to `base`. */
  routes: NavRouteDef[]
  /** Extra route prefixes that should highlight an existing row. */
  aliases?: Record<string, string>
  /** Route prefixes that intentionally highlight no row. */
  claimsNothing?: string[]
}

type WorkspaceNavItem = SidebarLayoutNavItem & {
  /** Control one disclosure across the labeled sidebar and the phone drawer. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

export interface AgentWorkspaceLayoutProps
  extends WorkspaceAccountOptions, Omit<SidebarLayoutProps, 'activeId' | 'children' | 'navItems' | 'hideBelow' | 'railLabels'> {
  children: ReactNode
  /**
   * The product's name, mark, and home. With it the shell draws the canonical
   * rail top — mark, then the open workspace and product name — so products
   * stop hand-building `logo` and `railHeaderContent`.
   */
  product?: AgentProductIdentity
  /** The open workspace and where else this person can go. Omit on the listing. */
  workspace?: AgentWorkspaceIdentity | null
  /** Product-owned destinations. Shared Apps and History rows follow them. */
  navItems: WorkspaceNavItem[]
  /** Omit for a workflow-only shell with no conversational session rail. */
  sessions?: AgentWorkspaceSessionConfig
  /** Keep chat titles on one line in the sidebar and phone drawer. By default titles can wrap. */
  singleLineSessionTitles?: boolean
  /** Authorized app destinations, in the product's persisted order. */
  apps?: AgentWorkspaceAppsConfig
  /** The workspace's agents, each opening its own thread. */
  agents?: AgentWorkspaceAgentsConfig
  /** When supplied, active navigation is resolved by the shared route rules. */
  activeRoute?: AgentWorkspaceActiveRoute
  /** Escape hatch for routers that already resolved the active item. */
  activeId?: string
  /** Hide the fixed desktop rail below this breakpoint. Defaults to `lg`. */
  hideBelow?: SidebarLayoutProps['hideBelow']
  /** Show labels beside rail icons. Defaults to `true`. */
  railLabels?: SidebarLayoutProps['railLabels']
  /** Show the page as a rounded sheet beside the sidebar on wide screens. */
  framed?: boolean
  /** On a phone, show a positive count on the menu button and describe it in words for screen readers.
   *  Requires a UI with `ChatSidebar.phoneWaiting`. UI 12.0.71 ignores this option. */
  phoneWaiting?: { count: number; words: string }
  /**
   * Warm the open workspace: the shell posts to the product's prewarm route
   * (`createWorkspacePrewarmRoute`) when the page opens in a visible tab, and
   * every `ChatComposer` inside reasserts on focus. Pass the route's URL and
   * whether this member may chat. Omit on pages with no workspace.
   */
  prewarm?: UseWorkspacePrewarmOptions
}

/**
 * The default agent workspace composition.
 *
 * Products own their navigation taxonomy, routes, and session storage. This
 * component owns the repeated assembly: the standard visual layout, the
 * expandable Apps and History rows, capped session composition, unread state,
 * and active route resolution. The full History route and the empty-state composer stay
 * separate because their data and domain copy belong to the product; pair this
 * with `SessionHistoryPanel` and `EntryComposer` for the complete chat-first
 * structure.
 */
export function AgentWorkspaceLayout({
  children,
  navItems,
  sessions,
  apps,
  agents,
  activeRoute,
  activeId,
  product,
  workspace,
  prewarm,
  accountBalance,
  ...sidebarProps
}: AgentWorkspaceLayoutProps) {
  const prewarmHandle = useWorkspacePrewarm(prewarm ?? { url: null })
  const localTime = useLocalTime()
  const sessionNav = sessions
    ? (() => {
        const composed = composeSidebarSessions({
          loaderSessions: sessions.sessions,
          optimisticSessions: sessions.optimisticSessions,
          limit: sessions.limit ?? 20,
          totalCount: sessions.totalCount,
          liveUnreadIds: sessions.liveUnreadIds,
          locallyReadIds: sessions.locallyReadIds,
          currentSessionId: sessions.activeSessionId,
        })

        return buildSessionNavItem<WorkspaceIcon>({
          id: sessions.id,
          label: sessions.label,
          icon: sessions.icon,
          href: sessions.href,
          sessions: composed.sessions,
          hrefForSession: sessions.hrefForSession,
          activeSessionId: sessions.activeSessionId,
          respondingSessionIds: sessions.respondingSessionIds,
          actions: sessions.actions,
          overflow: composed.hasMore
            ? { href: sessions.href, label: sessions.overflowLabel }
            : undefined,
          emptyLabel: sessions.emptyLabel,
          untitledLabel: sessions.untitledLabel,
          prefetch: sessions.prefetch,
          defaultOpen: sessions.defaultOpen,
          presentation: sessions.presentation,
          localTime,
        })
      })()
    : undefined

  const appNavItems: SidebarLayoutNavItem[] = (apps?.items ?? []).flatMap((app) => {
    const href = localRailHref('app', app.id, apps!.hrefForApp(app.id))
    return href ? [{ id: 'workspace-app:' + app.id, label: app.name, icon: apps!.icon, href, prefetch: apps!.prefetch }] : []
  })
  const agentNavItems: SidebarLayoutNavItem[] = [
    ...(agents?.items ?? []).flatMap((agent) => {
      const href = localRailHref('agent', agent.id, agents!.hrefForAgent(agent.id))
      if (!href) return []
      return [{
        id: 'workspace-agent:' + agent.id,
        label: agent.handle ? `${agent.name} · @${agent.handle}` : agent.name,
        icon: agents!.icon,
        href,
        prefetch: agents!.prefetch,
      }]
    }),
    ...(agents?.createHref
      ? [{ id: 'workspace-agent:new', label: agents.createLabel ?? 'New agent', icon: agents.icon, href: agents.createHref, prefetch: agents.prefetch }]
      : []),
  ]
  const agentRoutes: NavRouteDef[] = activeRoute
    ? agentNavItems.map((item) => {
        const path = routePathFromHref(item.href!, activeRoute.base)
        if (!path) throw new Error('Workspace agent href must be under the active workspace')
        return { id: item.id, path }
      })
    : []
  const appRoutes: NavRouteDef[] = activeRoute
    ? appNavItems.map((item) => {
        const path = routePathFromHref(item.href!, activeRoute.base)
        if (!path) throw new Error('Workspace app href must be under the active workspace')
        return { id: item.id, path }
      })
    : []

  const historyRoutePath = sessions && activeRoute
    ? routePathFromHref(sessions.href, activeRoute.base)
    : null

  const resolvedActiveId = activeRoute
    ? resolveActiveNavId({
        ...activeRoute,
        routes: [
          ...activeRoute.routes,
          ...appRoutes,
          ...agentRoutes,
          ...(sessionNav && historyRoutePath
            ? [{ id: sessions?.id ?? 'history', path: historyRoutePath }]
            : []),
        ],
      })
    : activeId

  const activeAppId = appNavItems.some((item) => item.id === resolvedActiveId)
    ? resolvedActiveId
    : undefined
  const appGroup: SidebarLayoutNavItem | undefined = apps && appNavItems.length > 0
    ? {
        id: 'workspace-apps',
        label: 'Apps',
        icon: apps.icon,
        expandable: true,
        defaultOpen: activeAppId !== undefined,
        subItems: appNavItems.map(({ id, label, icon, href, prefetch }) => ({
          id,
          label,
          icon,
          href: href!,
          prefetch,
        })),
        subActiveIds: activeAppId ? [activeAppId] : undefined,
      }
    : undefined
  const activeAgentId = agentNavItems.some((item) => item.id === resolvedActiveId) ? resolvedActiveId : undefined
  const agentGroup: SidebarLayoutNavItem | undefined = agents && agentNavItems.length > 0
    ? {
        id: 'workspace-agents',
        label: agents.label ?? 'Agents',
        icon: agents.icon,
        expandable: true,
        defaultOpen: true,
        subItems: agentNavItems.map(({ id, label, icon, href, prefetch }) => ({ id, label, icon, href: href!, prefetch })),
        subActiveIds: activeAgentId ? [activeAgentId] : undefined,
      }
    : undefined
  const workspaceNavItems: WorkspaceNavItem[] = [
    ...navItems,
    ...(agentGroup ? [agentGroup] : []),
    ...(appGroup ? [appGroup] : []),
    ...(sessionNav ? [sessionNav] : []),
  ]

  const hideBelow = sidebarProps.hideBelow ?? 'lg'
  const railLabels = sidebarProps.railLabels ?? true
  const Link = sidebarProps.LinkComponent ?? DefaultLink
  const header = sidebarProps.railHeaderContent ?? (product
    ? <AgentRailIdentity product={product} workspace={workspace} hideBelow={hideBelow} LinkComponent={Link} />
    : sidebarProps.logo && <Link href={sidebarProps.logoHref} to={sidebarProps.logoHref}>{sidebarProps.logo}</Link>)
  return <WorkspacePrewarmContext.Provider value={prewarm ? prewarmHandle : null}>
    <SidebarProvider labeledRail={railLabels} hasPanels={!!sidebarProps.panel}
      panelOpen={sidebarProps.panelOpen} defaultPanelOpen={sidebarProps.defaultPanelOpen}
      onPanelOpenChange={sidebarProps.onPanelOpenChange} railCollapsed={sidebarProps.railCollapsed}
      defaultRailCollapsed={sidebarProps.defaultRailCollapsed} onRailCollapsedChange={sidebarProps.onRailCollapsedChange}>
      <WorkspaceSidebar {...sidebarProps} header={header} mark={product?.mark} accountBalance={accountBalance} railLabels={railLabels}
        navItems={workspaceNavItems} activeId={resolvedActiveId}>{children}</WorkspaceSidebar>
    </SidebarProvider>
  </WorkspacePrewarmContext.Provider>
}

type WorkspaceRow = SessionRailSubItem<WorkspaceIcon> & { icon?: WorkspaceIcon }

/** On a touch screen every link and button in the menu, the shared Close and row actions included, is at least 44 px square. */
const TOUCH_TARGETS = 'pointer-coarse:[&_a]:min-h-11 pointer-coarse:[&_a]:min-w-11 pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_button]:min-w-11'

/** The shared sidebar's own phone test, which also tolerates a host without `matchMedia`. */
function useMediaMatch(query: string) {
  return useSyncExternalStore(notify => {
    const media = window.matchMedia?.(query)
    media?.addEventListener('change', notify)
    return () => media?.removeEventListener('change', notify)
  }, () => !!window.matchMedia?.(query).matches, () => false)
}

type MenuSection = ChatSidebarProps['sections'][number]

function groupChats(rows: WorkspaceRow[], now: number) {
  const groups: Record<'Running now' | 'Today' | 'Yesterday' | 'Earlier', WorkspaceRow[]> = { 'Running now': [], Today: [], Yesterday: [], Earlier: [] }
  const today = new Date(now).toDateString()
  const previous = new Date(now)
  previous.setDate(previous.getDate() - 1)
  const yesterday = previous.toDateString()
  const overflow = rows.find(row => row.emphasis)
  for (const row of rows) {
    if (row === overflow) continue
    const day = new Date(row.updatedAt ?? '').toDateString()
    const label = row.isLoading || row.status === 'running' ? 'Running now'
      : day === today ? 'Today' : day === yesterday ? 'Yesterday' : 'Earlier'
    groups[label].push(row)
  }
  const visible = Object.entries(groups).filter(([, chats]) => chats.length)
  const last = visible.at(-1)
  if (overflow && last) last[1].push(overflow)
  return visible
}

function WorkspaceSidebar(props: SidebarLayoutProps & WorkspaceAccountOptions &
  Pick<AgentWorkspaceLayoutProps, 'singleLineSessionTitles' | 'framed' | 'phoneWaiting'> & { header: ReactNode; mark?: ReactNode }) {
  const { railCollapsed, setRailCollapsed, panelOpen, setPanelOpen, togglePanel, hidden } = useSidebar()
  const [phoneOpen, setPhoneOpen] = useState(false)
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const Link = props.LinkComponent
  const link = (href: string, prefetch?: RailPrefetch, name?: string, current?: boolean) => {
    const onClick = props.closePanelOnNavigate ? () => setPanelOpen(false) : undefined
    const attrs = { href, onClick, 'aria-label': name, 'aria-current': current ? 'page' as const : undefined }
    return Link ? <Link {...attrs} to={href} prefetch={prefetch} /> : <a {...attrs} />
  }
  const now = useLiveTime(60000)
  const phoneQuery = props.hideBelow === 'md' ? '(max-width: 47.999rem)' : '(max-width: 63.999rem)'
  // The icon rail draws each section as its icon, so day headings there would be a column of identical clocks.
  const compact = !useMediaMatch(phoneQuery) && (!props.railLabels || railCollapsed)
  const sections = props.navItems.filter(item => !item.loadSubItems).flatMap((item: WorkspaceNavItem & { kind?: 'chat' }): MenuSection[] => {
    const group = !!(item.expandable || item.flyoutItems)
    const active = item.id === props.activeId
    const children: WorkspaceRow[] = item.subItems ?? item.flyoutItems ?? []
    const entry = (row: WorkspaceRow): ChatSidebarEntry => {
      const actions = row.actions
      return { id: row.id, label: row.label, link: link(row.href, row.prefetch),
        kind: item.kind ?? 'navigation', time: shortSessionTime(row.updatedAt, now), pinned: row.isPinned,
        ...(item.kind === 'chat' && !row.emphasis && props.singleLineSessionTitles && { singleLine: true }),
        icon: row.icon && <row.icon />, detail: row.detail, unread: row.unread,
        selected: item.subActiveIds?.includes(row.id) || item.flyoutActiveIds?.includes(row.id),
        status: row.isLoading || row.status === 'running' ? { kind: 'running' }
          : row.status === 'attention' ? { kind: 'reply' }
          : row.scheduled ? { kind: 'scheduled', text: 'Scheduled' }
          : row.outcome ? { kind: row.outcome, text: row.outcome === 'failed' ? 'Failed' : 'Finished' } : undefined,
        action: actions?.length ? <DropdownMenu><DropdownMenuTrigger asChild>
          <button type="button" className="tangle-rail-button" aria-label={`Actions for ${row.label}`}><Ellipsis size={16} /></button>
        </DropdownMenuTrigger><DropdownMenuContent>{actions.map(action =>
          <DropdownMenuItem key={action.id} className={action.destructive ? 'text-destructive' : undefined} onSelect={action.onSelect}>{action.icon && <action.icon />}{action.label}</DropdownMenuItem>
        )}</DropdownMenuContent></DropdownMenu> : undefined }
    }
    const rows: ChatSidebarEntry[] = []
    if (!group) {
      const row = { id: item.id, label: item.label, detail: item.description, primary: item.variant === 'primary', icon: <item.icon />, selected: active,
        trailing: item.badge ? item.badgeLabel?.(item.badge) ?? item.badge : undefined }
      rows.push(item.togglesPanel ? { ...row, onClick: togglePanel } : item.href ? { ...row, link: link(item.href, item.prefetch) } : { ...row, disabled: true })
    }
    const section: MenuSection = { id: item.id, label: item.label, icon: <item.icon />, count: children.length, rows, standalone: !group,
      presentation: item.presentation,
      empty: item.emptyLabel, open: item.open ?? opened[item.id] ?? item.defaultOpen ?? false,
      action: group && item.href && (Link
        ? <Link href={item.href} to={item.href} prefetch={item.prefetch} className="inline-grid place-items-center" aria-label={item.label} aria-current={active ? 'page' : undefined}><ExternalLink size={16} /></Link>
        : <a href={item.href} className="inline-grid place-items-center" aria-label={item.label} aria-current={active ? 'page' : undefined}><ExternalLink size={16} /></a>),
      onOpenChange: open => {
        if (item.open === undefined) setOpened(previous => ({ ...previous, [item.id]: open }))
        item.onOpenChange?.(open)
      } }
    if (item.kind === 'chat' && item.presentation === 'group') {
      const days = groupChats(children, now)
      // Folded to icons, the day groups become one Chats button whose flyout lists every chat, running work first.
      if (compact) return [{ ...section, label: 'Chats', icon: <MessagesSquare />, rows: days.flatMap(([, chats]) => chats).map(entry) }]
      if (days.length) return days.map(([label, chats], index) => ({
        ...section, id: `${item.id}/${label}`, label, rows: chats.map(entry),
        count: chats.length, action: index === 0 ? section.action : undefined,
      }))
    }
    return [{ ...section, rows: group ? children.map(entry) : rows }]
  })
  const hasAccount = !props.isLoading && (props.user !== undefined || !!props.onLogout || !!props.onSettingsClick)
  const main = <main className={['agent-workspace-main', props.contentClassName].filter(Boolean).join(' ')}>{props.children}</main>
  if (hidden) return main
  const phone: Pick<ChatSidebarProps, 'phoneActions'> & Pick<AgentWorkspaceLayoutProps, 'phoneWaiting'> = {
    phoneActions: props.mobileBarActions, phoneWaiting: props.phoneWaiting,
  }
  return <div className={props.className}>
    <ChatSidebar label="Workspace navigation" header={props.header} mark={props.mark} framed={props.framed} sections={sections}
      account={<>{props.railFooter}{hasAccount && <WorkspaceAccount account={props} />}</>}
      collapsed={!props.railLabels || railCollapsed} onCollapsedChange={setRailCollapsed} collapsible={props.railLabels}
      phoneOpen={phoneOpen} onPhoneOpenChange={setPhoneOpen} railClassName={['agent-workspace-sidebar', TOUCH_TARGETS, props.sidebarClassName].filter(Boolean).join(' ')}
      phoneQuery={phoneQuery}
      {...phone} drawerPanel={props.panel}
      navigation={compact => props.navItems.filter(item => item.loadSubItems).map(item =>
        <RailExpandable key={item.id} {...item} showLabel={!compact} activeSubIds={item.subActiveIds}
          LinkComponent={Link} isActive={item.id === props.activeId} onNavigate={() => setPhoneOpen(false)} />)}>
      {props.panel && panelOpen ? <div className="flex min-h-0"><aside className={props.hideBelow === 'md' ? 'hidden md:block' : 'hidden lg:block'}>{props.panel}</aside>
        <div className="min-w-0 flex-1">{main}</div></div> : main}
    </ChatSidebar>
  </div>
}

export { AgentWorkspaceCompanion, createAgentWorkspaceCompanionTabs, type AgentWorkspaceCompanionHandle, type AgentWorkspaceCompanionProps, type AgentWorkspaceCompanionTab, type AgentWorkspaceCompanionTool, type AgentWorkspaceCompanionTools, type AgentWorkspaceCompanionNavigation } from './companion'

export { WorkspaceSwitcher, type WorkspaceSwitcherItem, type WorkspaceSwitcherProps } from '../web-react/workspace-switcher'

export { WorkspaceInitial } from '../web-react/workspace-switcher'
export {
  AgentRailIdentity,
  DEFAULT_WORKSPACE_NOUN,
  type AgentProductIdentity,
  type AgentRailIdentityProps,
  type AgentWorkspaceIdentity,
  type AgentWorkspaceNoun,
} from './rail-identity'

export {
  WorkspaceList,
  type WorkspaceListAction,
  type WorkspaceListField,
  type WorkspaceListItem,
  type WorkspaceListProps,
} from './workspace-list'
