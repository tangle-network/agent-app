---
"@tangle-network/agent-app": patch
---

The assistant panel comes back as it was after a reload. It saves a new chat as soon as the server names it, so a reload during the first answer finds the question again. While the server's history says `answering`, the panel asks again until the reply is there; a question that got no answer goes back in the box.

Cancel now tells the server through the optional `AssistantClient.cancelProposal` (`POST /tools/cancel`), so a cancelled card does not return. The card says when the cancel did not go through or when it was already answered elsewhere, and a cancel no longer carries a success tick. Against a server without that endpoint, a cancel stays in the page as before.

`createAssistantClient` accepts `headers` that return a promise, so a host that has to look its session up first needs no wrapper around the client.
