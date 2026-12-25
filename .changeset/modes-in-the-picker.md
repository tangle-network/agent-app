---
"@tangle-network/agent-app": patch
---

`AgentSessionControls` draws the agent in the same row as the model, with the same logo and text size. It can offer the ways of working one agent has, such as Claude Code's Ultracode and Codex's Persistent: pass `modesFor`, `mode` and `onModeChange`. Choosing a mode of another agent moves to that agent. `harnessNote` says before the choice what another agent does, such as starting a new chat. The picker needs `@tangle-network/ui` 12.0.39 or later, and `@tangle-network/brand` 1.31.35.
