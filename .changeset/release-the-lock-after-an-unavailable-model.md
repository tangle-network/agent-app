---
"@tangle-network/agent-app": patch
---

After a quota error, unavailable model or 502, the chat route now reads for up to two seconds beyond the failure. It releases the conversation lock when the sandbox confirms every run ended, including any blank answer that triggered a retry.
