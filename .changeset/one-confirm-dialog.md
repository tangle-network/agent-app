---
"@tangle-network/agent-app": patch
---

One confirmation dialog draws them all. `web-react/confirm-dialog` has `ConfirmDialog`, and `useConfirm` for code that asks and awaits the answer; `ConfirmAction` and the vault's `ConfirmDialog` use it, so every confirmation is a bottom sheet on a phone.
