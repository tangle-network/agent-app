---
"@tangle-network/agent-app": patch
---

When an answer fails, the request can now wake the Cloudflare Workflow to check the run, save the failure and free the conversation before the next scheduled poll. Polling continues if the event cannot be delivered or the run is still active.
