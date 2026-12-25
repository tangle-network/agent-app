---
"@tangle-network/agent-app": patch
---

`RouteChunkBoundary` reloads the history entry in place, so what an app keeps in `history.state` (an open part, a place in a list) survives. `autoReloadOnChunkError` also takes a function, asked once as the route fails and while its fields are still in the document, so a page can reload by itself except when something unsent is on it. It no longer leaves the page while the site does not answer.
