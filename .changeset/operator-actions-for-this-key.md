---
"@tangle-network/agent-app": minor
"@tangle-network/create-agent-app": patch
---

`GET /api/operator/v1` now lists every action and whether this key may do it (#1730). Each entry in `actions` has an id, a plain title, its method and path, and `granted`. When the key may not do it, `needs` says what to ask the owner for, with the missing scopes and a link. Before, the answer listed only optional parts of the API, so agents told owners that a key could not start turns when it could, and met a 403 after doing the work. Every app gets the standard actions with no change. An app can add its own routes with `actions`, its own refusals with `actionNeeds`, and the page where keys are issued with `keysUrl`. `OperatorClient.describe()` returns them as `OperatorDescription`. New chat apps are wired to all of it.
