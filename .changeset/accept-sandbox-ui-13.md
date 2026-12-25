---
"@tangle-network/agent-app": patch
"@tangle-network/create-agent-app": patch
---

Accept `@tangle-network/sandbox-ui` 13. For the Files slot of a workspace, use `FileBrowser` from `@tangle-network/ui/files`; `WorkspaceFilesPane` is gone there. A new project made with `--chat` starts with 13.0.0 and no longer pins `@pierre/diffs`. `@tangle-network/charts` is 4.0.72 or newer, which sandbox-ui needs.
