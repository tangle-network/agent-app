---
"@tangle-network/agent-app": patch
---

Let a bundler leave `AgentWorkspaceCompanion` out of an app that draws only `AgentWorkspaceLayout`. The unused companion kept the file viewer, its Markdown and its maths fonts on every page with the workspace sidebar: 390 kB compressed in Disco.
