---
"@tangle-network/agent-app": patch
---

`agent-app-upgrade` leaves a folder alone that has its own npm, yarn or pnpm lockfile, or that the app's workspace list leaves out. The plan names each one that uses a shared package. Before, it raised the versions there too.
