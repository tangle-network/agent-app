---
"@tangle-network/agent-app": minor
---

`buildCatalog` keeps a chat model the Router lists but cannot serve right now, with `status: 'unavailable'` and a plain `statusReason`, instead of dropping it. The composer menu lists it after the models that can run, with the reason, and does not let it be chosen. Defaults, saved-model fallbacks and harness switches use only models that can run; `isModelAvailable` says which. `featured` can now name an unavailable model. `fetchModelCatalog` accepts `waitUntil` and then answers from the last completed catalogue while it refreshes. DeepSeek Flash joins the recommended families.
