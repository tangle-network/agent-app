---
"@tangle-network/agent-app": patch
---

A page whose file left with a release opens again by itself more often. A search on the page before it no longer holds the reload back: `autoReloadOnChunkError` is asked once the failed page has left the document, so only words around it count, such as a message in the frame. The mark of that reload leaves the address before a router reads it, so it no longer comes back into links. In Safari, an app whose first script needs a file that was refused for a moment opens the page again once, on the routes in `retryRoutes`, and elsewhere offers "Try again" within seconds.
