---
"@tangle-network/agent-app": major
"@tangle-network/create-agent-app": patch
---

An app names the fields it adds to a chat turn in one place, `chatTurnFields`, and reads them checked and typed.

`ChatTurnRequestPayload` no longer allows any name, so code that reads a field of its own, such as `body.workspaceId`, no longer passes the type check. Pass `fields: chatTurnFields({ workspaceId: check })` to `createChatTurnRoutes` and read `fields.of(body).workspaceId`. Once you pass `fields`, a field it does not name no longer reaches your callbacks. Until then every field arrives as before.

Name all of them at once. The type check does not see a field read through a cast, such as `body as Record<string, unknown>`, or through `'studyFile' in body`. The route logs the name of each unnamed field once.
