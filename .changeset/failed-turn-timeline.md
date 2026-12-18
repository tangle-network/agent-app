---
"@tangle-network/agent-app": patch
---

Keep a bounded timeline of phase offsets in the existing `agent_app_turn_trace` log when a chat request fails. The timeline remains available if the trace collector refuses the upload. Successful requests keep the same log format.
