---
"@tangle-network/agent-app": patch
---

`agent-app-upgrade` moves an app to the matching set of shared packages in one go. It reads every pin, pnpm catalogs and overrides included, works out versions that accept each other from what is published, rewrites the pins without lowering any, and prints what is left for a person: imports that no longer exist, copies of code a package now owns, rules that hold a range, and patches and overrides made for one version or package. See `docs/app-upgrade.md`.
