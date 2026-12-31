import { ListTodo, Users, type LucideIcon } from 'lucide-react'
import type { ComponentType } from 'react'
import type { Session } from './api'
import { NewCompany } from './work/company'
import { Invite, People } from './work/People'
import { Work } from './work/Work'

export interface ProductPage {
  /** The page opens at `/?view=<view>`. */
  view: string
  label: string
  /** Puts it in the navigation. */
  icon?: LucideIcon
  Page: ComponentType<{ session: Session }>
}

/** This app's own pages. */
export const pages: ProductPage[] = [
  { view: 'work', label: 'Work', icon: ListTodo, Page: Work },
  { view: 'people', label: 'People', icon: Users, Page: People },
  { view: 'invite', label: 'Invitation', Page: Invite },
  { view: 'new-company', label: 'New company', Page: NewCompany },
]

/** The open company, for the switcher at the top of the navigation. */
export { useCompanySwitcher as useWorkspace } from './work/company'

/** One line above the sign-in form, such as what an invitation is for. */
export const signInNote: string | null = new URL(location.href).searchParams.get('view') === 'invite'
  ? 'You have been invited to a company. Use the email address the invitation was made for.' : null
