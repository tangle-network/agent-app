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

/** One line above the sign-in form, such as what an invitation is for. */
export const signInNote: string | null = null
