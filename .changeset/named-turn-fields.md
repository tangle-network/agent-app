---
"@tangle-network/agent-app": major
"@tangle-network/create-agent-app": patch
---

An app names the fields it adds to a chat turn in one place, `chatTurnFields`, and reads them checked and typed.

`ChatTurnRequestPayload` no longer allows any name. Where your code reads a field of its own, such as `body.workspaceId`, the type check now fails. Pass `fields: chatTurnFields({ workspaceId: check })` to `createChatTurnRoutes` and read `fields.of(body).workspaceId`. A field that nobody named no longer reaches your callbacks; the route logs its name once. A cast such as `body as Record<string, unknown>` hides this from the type check, so look for those by hand.
