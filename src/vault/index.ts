/**
 * `@tangle-network/agent-app/vault` — the shared 3-pane VaultPane (tree |
 * artifact viewer | optional agent dock) every Tangle agent product otherwise
 * hand-rolls: selection, the dirty-guard state machine, rich/source editor
 * modes, create/delete, skeletons, an error boundary, and the vault's file tree
 * (`VaultTree`, drawn by the shared tree in `@tangle-network/ui/files`). The product supplies the data (`VaultDataPort`) and the artifact
 * renderer; the pane imports no artifact viewer and no dialog library.
 *
 * Never re-exported from the package root barrel — `react` is an optional peer
 * and DOM access begins only inside component render. A `React.lazy` code-split
 * entry lives at `./vault/lazy`.
 */
export * from './contracts'
export { VaultPane } from './VaultPane'
export { VaultTree, type VaultTreeProps } from './VaultTree'
export { ConfirmDialog, type ConfirmDialogProps } from '../web-react/confirm-dialog'
