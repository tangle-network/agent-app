---
"@tangle-network/agent-app": patch
---

A page whose code fails to load on the way, as when Wi-Fi changes or the site refuses requests for a few seconds, now opens anyway. `lazyRoute` asks again after about 1, 4 and 12 seconds or once the browser is back online, and loads a lost stylesheet too. A file that a release removed is asked for once: `RouteChunkBoundary` then reloads the page where that loses nothing. It takes `loadFailuresOnly` for apps with their own crash page and `resetKey` for a boundary around several routes. `RouteLoading` is a fallback that speaks up only when a load takes long, and `hasUnsentText` says whether a reload would lose words.
