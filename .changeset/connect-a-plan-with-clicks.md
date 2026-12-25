---
"@tangle-network/agent-app": patch
---

`ModelPlansSection` connects a plan with clicks alone. Each plan is a row with the vendor's mark, its name and one Connect button; the press opens the vendor's page, copies a code the vendor wants typed, and the row turns to Connected by itself. The form that asked for a name, a key and a model is gone; a provider that only takes a key opens its key page and takes the key from the clipboard. New: `ConnectPlans` (the same rows without the section, with `adding` for a dialog that only adds), `continuePlanWindow`, the `apps` and `errand` props, and `unavailable` on a provider this account can't connect. The account service must serve `/sign-ins` for providers it lists with `how: 'sign-in'`; the routes are in `docs/agent-profiles.md`.
