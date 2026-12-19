import type { Meta, StoryObj } from '@storybook/react'
import type { ComponentProps } from 'react'

import { WorkspaceList, type WorkspaceListItem } from '../../workspace-react'

const items: WorkspaceListItem[] = [
  { id: 'acme', name: 'Acme Holdings', href: '#acme', description: '2025 return, waiting on two brokerage forms', updatedAt: '2026-12-18T16:00:00Z', values: { year: '2025', status: 'In review' } },
  { id: 'globex', name: 'Globex', href: '#globex', updatedAt: '2026-12-12T09:30:00Z', values: { year: '2025', status: 'Filed' } },
  { id: 'initech', name: 'Initech payroll and the 1099s for every contractor paid this year', href: '#initech', updatedAt: '2026-11-02T12:00:00Z', values: { year: '2024' } },
]

function StoryLink({ href, to, ...props }: ComponentProps<'a'> & { to?: string }) {
  return <a {...props} href={href ?? to} onClick={(event) => event.preventDefault()} />
}

const meta: Meta<typeof WorkspaceList> = {
  title: 'Workspace/List',
  component: WorkspaceList,
  args: {
    items,
    noun: { singular: 'client', plural: 'clients' },
    fields: [{ id: 'year', label: 'Tax year' }, { id: 'status', label: 'Status' }],
    create: { onCreate: async () => {} },
    rename: async () => {},
    remove: async () => {},
    canRemove: (item) => item.id !== 'globex',
    actions: () => [{ id: 'export', label: 'Export', onSelect: () => {} }],
    LinkComponent: StoryLink,
  },
  parameters: {
    // A page, not a widget: it fills the frame, as it does in a product.
    layout: 'fullscreen',
    docs: {
      description: {
        component: 'Each row\'s overflow menu is Brand\'s ItemActions: Rename, product actions, then Delete behind a confirmation.',
      },
    },
  },
}
export default meta

export const Rows: StoryObj<typeof WorkspaceList> = {}
export const Cards: StoryObj<typeof WorkspaceList> = { args: { layout: 'grid' } }
