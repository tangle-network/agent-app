---
"@tangle-network/agent-app": minor
"@tangle-network/create-agent-app": patch
---

An operator turn start can answer while the turn runs (#1729). Before, `createChatOperatorAdapter` held `POST .../turns` open until the turn settled (433 s measured), so an outside agent's tool gave up first, and the turn could end with the request. Give `createOperatorApi` a `turnHost` and each start runs in its own object of the app's turn-stream binding: the caller gets 202 with the turn `working` as soon as it is admitted, and the turn finishes even if the caller disconnects. Pass the new third argument of `runTurn` to the chat route, `routes.turn(request, turn)`, and the platform's context to `handle(request, ctx)`. A chat route that hands its turns to a durable owner then also returns early, once that owner holds the turn (`ChatTurnRequestContext.onTurnOwned`). Without a host or an owner a start still waits, because ending the request would end the turn. New chat apps use the host. Apps that read a settled reply from the start response itself should follow the turn with `waitForTurn` before they adopt it. `createMemoryTurnStreamHarness` can now host turns in tests.
