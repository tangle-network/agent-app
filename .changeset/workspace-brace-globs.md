---
"@tangle-network/agent-app": patch
---

`agent-app-upgrade` reads workspace patterns with braces, such as `{apps,libs}/*`. Since 4.0.271 it took their folders for outside ones and left them alone.
