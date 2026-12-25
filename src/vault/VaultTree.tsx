/**
 * The vault's file tree: the shared tree from `@tangle-network/ui/files`, fed the vault's nodes and remembering this
 * reader's open folders in this browser. Two trees with the same `storageKey` start from the same open folders.
 */
import { useMemo, useState } from 'react'
import { FileBrowserTree } from '@tangle-network/ui/files'
import type { VaultTreeNode } from './contracts'

const STORAGE_PREFIX = 'tangle:vault-tree:'
/** Stored folder paths kept per key; the oldest drop first. */
const STORED_PATH_LIMIT = 1000

export interface VaultTreeProps {
  /** The listed collection; its children are the top-level rows. */
  root: VaultTreeNode
  /** The open file. Its row is selected and its folders open when it changes. */
  selectedPath?: string
  onSelect: (path: string) => void
  /** Called after the reader opens or closes a folder. */
  onFolderToggle?: (path: string, expanded: boolean) => void
  /** Remembers open folders under this key, such as `${userId}:${workspaceId}`. Omit to keep them for this mount only. */
  storageKey?: string
  /** Every folder open, as while filtering. What the reader had open comes back after. */
  expandAll?: boolean
  /** The tree's name for a screen reader. */
  label?: string
  className?: string
}

export function VaultTree({ storageKey, ...props }: VaultTreeProps) {
  // Another scope is another tree, with its own open folders.
  return <ScopedTree key={storageKey} storageKey={storageKey} {...props} />
}

function ScopedTree({ root, selectedPath, onSelect, onFolderToggle, storageKey, expandAll, label = 'Files', className }: VaultTreeProps) {
  const entries = useMemo(() => entriesOf(root.children), [root])
  const [expanded] = useState(() => readExpanded(storageKey))
  return (
    // The shared tree draws only the rows that fit its height, so it gets one in any container: all of it, or 10rem at least.
    <div data-vault-tree-rows className={`relative h-full min-h-40 flex-1 ${className ?? ''}`}>
      <div className="absolute inset-0">
        <FileBrowserTree
          entries={entries}
          active={selectedPath}
          expanded={expanded}
          onExpanded={(paths) => writeExpanded(storageKey, paths)}
          unfolded={expandAll}
          onFolder={onFolderToggle}
          onOpen={onSelect}
          label={label}
        />
      </div>
    </div>
  )
}

/** Every file by path, and each empty folder with a slash at its end so it keeps its row. */
export function entriesOf(nodes: readonly VaultTreeNode[] = []): { path: string; size?: number }[] {
  return nodes.flatMap((node) => {
    if (node.type === 'file') return [{ path: node.path, size: node.size }]
    return node.children?.length ? entriesOf(node.children) : [{ path: `${node.path.replace(/\/+$/, '')}/` }]
  })
}

/**
 * Case-insensitive name filter. A file stays when its name matches. A folder stays whole when its own name matches, and
 * otherwise with the files inside it that match.
 */
export function filterVaultNodes(nodes: readonly VaultTreeNode[], query: string): VaultTreeNode[] {
  const words = query.trim().toLowerCase()
  if (!words) return [...nodes]
  return nodes.flatMap((node) => {
    if (node.name.toLowerCase().includes(words)) return [node]
    const children = node.type === 'directory' ? filterVaultNodes(node.children ?? [], words) : []
    return children.length > 0 ? [{ ...node, children }] : []
  })
}

function storageFor(key: string | undefined): Storage | null {
  if (!key || typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function readExpanded(key: string | undefined): string[] {
  try {
    const stored: unknown = JSON.parse(storageFor(key)?.getItem(STORAGE_PREFIX + key) ?? '[]')
    return Array.isArray(stored) ? stored.filter((path): path is string => typeof path === 'string').map((path) => `${path}/`) : []
  } catch {
    return []
  }
}

function writeExpanded(key: string | undefined, paths: readonly string[]) {
  const storage = storageFor(key)
  try {
    if (paths.length === 0) storage?.removeItem(STORAGE_PREFIX + key)
    else storage?.setItem(STORAGE_PREFIX + key, JSON.stringify(paths.slice(-STORED_PATH_LIMIT).map((path) => path.replace(/\/$/, ''))))
  } catch {
    // Storage can be full or blocked. The tree keeps its folders for this visit.
  }
}
