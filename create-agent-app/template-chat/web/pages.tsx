import type { AgentWorkspaceIdentity } from '@tangle-network/agent-app/workspace-react'
import type { LucideIcon } from 'lucide-react'
import type { ComponentType } from 'react'
import type { Session } from './api'

export interface ProductPage {
  /** The page opens at `/?view=<view>`. */
  view: string
  label: string
  /** Puts it in the navigation. */
  icon?: LucideIcon
  Page: ComponentType<{ session: Session }>
}

/** This app's own pages. */
export const pages: ProductPage[] = []

/**
 * The company, client or project this app's pages are about. It heads the navigation, where the shared shell lists the
 * others and the way to add one. Null when the app has none.
 */
export const useWorkspace = (): AgentWorkspaceIdentity | null => null

/** One line above the sign-in form, such as what an invitation is for. */
export const signInNote: string | null = null
