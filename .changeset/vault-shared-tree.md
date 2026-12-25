---
"@tangle-network/agent-app": patch
---

The Vault draws its files with the shared tree from `@tangle-network/ui/files`, so a long list scrolls smoothly and its icons match the other apps. `VaultTree` keeps its props except `activeFolder`, `onFolderSelect` and `status`. `VAULT_TREE_CHILD_PAGE` is gone, because every row of a folder now shows.
