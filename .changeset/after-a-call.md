---
"@tangle-network/agent-app": minor
---

Add a follow-up for finished phone calls to `/voice`. `followUpCall` sends the person who owns a call one plain text message: the result, the facts, and who does what by when. It sends once per call however often the webhook repeats, leaves out names, numbers and dates nobody said, and still sends the person's own words when the model fails. `summarizeCall` and `callSummaryText` do the two halves on their own.
