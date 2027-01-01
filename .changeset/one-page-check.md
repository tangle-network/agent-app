---
"@tangle-network/agent-app": patch
---

`agent-app-signoff shell-alignment`, `surface-ladder` and `workspace-surface` share one command line and one browser loop. Flags, messages, reports and exit codes are the same. `workspace-surface` now waits for fonts before it measures and stops animations for its screenshots, as the other two do.
