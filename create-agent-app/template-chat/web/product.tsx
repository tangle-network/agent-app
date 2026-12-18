import type { AgentProductIdentity } from '@tangle-network/agent-app/workspace-react'
import { FileCheck2, MessagesSquare } from 'lucide-react'
import task from '../task.json'

// Replace the mark here once. The shared shell places it on desktop and mobile.
const Mark = task.review ? FileCheck2 : MessagesSquare
export const product: AgentProductIdentity = {
  name: document.title,
  mark: <Mark aria-hidden className="size-5 text-primary" />,
  href: '/',
}
