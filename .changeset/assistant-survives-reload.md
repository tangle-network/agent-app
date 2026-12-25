---
"@tangle-network/agent-app": patch
---

The assistant panel comes back as it was after a reload. It saves a new chat as soon as the server names it, so a reload during the first answer finds the question again. While the server's history says `answering`, the panel asks again until the reply is there; a question that got no answer goes back in the box. Cancel now tells the server through `AssistantClient.cancelProposal` (`POST /tools/cancel`), so a cancelled card does not return, and its note no longer carries a success tick. A server without the endpoint or the `answering` field behaves as before.
