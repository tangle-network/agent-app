---
"@tangle-network/agent-app": patch
---

`startupRecovery` asks again for a first script or stylesheet that failed on the way, after about 1, 4 and 12 seconds or once the browser is back online. A site that refuses requests for a few seconds then opens without a reload, on every route. It also works on pages that arrive with content in their root: a page to read stays in view meanwhile.

`@tangle-network/agent-app/web-react/lazy-load-boundary` can now be imported by itself. `RouteChunkBoundary` shows "Still loading…" over the open page while the next page's file is asked for again.
