---
"@tangle-network/agent-app": patch
---

Model replies and MCP checks read event streams with agent-core's parser instead of two parsers of their own. The last frame of a model stream that closes without a newline is no longer lost, with its usage. The MCP check in the profile editor reads a server whose CRLF line ends are cut between two packets, or that closes right after its answer, instead of reporting that it never answered.

`readSandboxModelPolicy` and `sandboxModelWithinPolicy` are deprecated aliases of `readSandboxRouterModels` and `modelWithinAllowList`, which share one read and one cache.
