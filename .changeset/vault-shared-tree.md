---
"@tangle-network/agent-app": patch
---

The Vault draws its files with the shared tree from `@tangle-network/ui/files`, so a long list scrolls smoothly and its icons match the other apps. `VaultTree` keeps its props except `activeFolder`, `onFolderSelect` and `status`. `VAULT_TREE_CHILD_PAGE` is gone, because every row of a folder now shows. A folder that holds only one folder shares its row with it. The tree fills its container and scrolls by itself. It needs `@tangle-network/ui` 12.0.51 and `@tangle-network/brand` 1.31.37.
