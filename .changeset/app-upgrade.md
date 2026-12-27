---
"@tangle-network/agent-app": patch
---

`agent-app-upgrade` moves an app to the matching set of shared packages in one go. It reads every pin, works out versions that accept each other from what is published, rewrites the pins, and prints what is left for a person: imports that no longer exist, copies of code a package now owns, and rules that hold a range. See `docs/app-upgrade.md`.
