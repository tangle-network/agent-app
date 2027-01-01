---
"@tangle-network/agent-app": patch
---

`/reach`: when telling a line or the app about a stop fails and is tried again, only what is still stopped is told, and a line that already took the stop is not asked twice. The notice has the channels in `stop.channels`: on a channel that is not listed the person has agreed again.
