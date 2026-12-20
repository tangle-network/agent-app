---
"@tangle-network/agent-app": patch
"@tangle-network/create-agent-app": patch
---

The generated chat app now verifies read-only operator access on a disposable loopback server. The library checks the origin before sign-in and requires an explicit opt-in for the fixture. The deployed command still requires HTTPS.
