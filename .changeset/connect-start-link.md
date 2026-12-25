---
"@tangle-network/agent-app": patch
---

`POST /api/connect/start` also returns `verification_uri_complete`, a link that carries the code after `#`. An agent can give its owner that link instead of asking them to type the code. Opening it approves nothing.
