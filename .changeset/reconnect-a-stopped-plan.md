---
"@tangle-network/agent-app": patch
---

A plan that stopped is renewed in its own row. Answer the plan with `reconnect: true` beside `unavailableReason`, and Reconnect takes the same steps as Connect and sends the plan's ID as `connection` with `POST /sign-ins` or with the key, so the server saves the new login over the old one and the plan keeps its ID. `reconnect` may instead be the address of the page that can renew it. Without it, the vendor is offered among the tiles again; the earlier "Connect again" button, which added a second plan, is gone. New: `only` on `ConnectPlans` shows one saved plan's row, for a page with a list of its own, and a provider with `how: 'sign-in'` and a `keyPage` offers "Use a key instead" in its row.
