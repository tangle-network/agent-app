---
"@tangle-network/agent-app": patch
---

`ChoicePicker`, `usePopover`, `PopoverSurface`, `RouteChunkBoundary` and `lazyRoute` are built as their own modules. A page that imports only these from `web-react` no longer loads the chat composer, the model catalog or the product logos. No import changes are needed.
