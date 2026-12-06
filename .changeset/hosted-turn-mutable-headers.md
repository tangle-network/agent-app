---
"@tangle-network/agent-app": patch
---

A hosted turn's response (`turnHost`) now has headers the product Worker can set. It was the turn-stream object's stub response, whose headers are immutable, so a Worker that adds security or CORS headers to every route response threw "Can't modify immutable headers." and the browser got HTTP 500 while the turn ran to completion in the object. The stream and status are unchanged.
