---
"@tangle-network/agent-app": patch
---

The chat routes import `@tangle-network/agent-runtime/chat-turn` instead of `/durable`, so a chat Worker no longer loads the Runtime's supervision code or the root of `@tangle-network/agent-eval` when it starts. The routes behave as before, and every accepted Runtime release has the entry. A test that mocks `handleChatTurn` through `/durable` has to mock `/chat-turn`.
