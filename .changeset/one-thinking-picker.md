---
"@tangle-network/agent-app": patch
---

`AgentSessionControls` and `AgentProfileEditor` offer the thinking levels the chosen harness and model take, by the agent's own names, and say which level runs when a pair does not take the one you prefer. Omit `effortLevels` and `thinkingLevels` unless your server admits fewer. `CatalogModel.reasoningEfforts` carries the values the Router lists for a model. A model without thinking says so.

`EffortPicker`, `EffortMeter`, `effortLevelLabel`, `effortLevelsFromIds`, `reconcileEffortLevels` and `DEFAULT_EFFORT_LEVELS` are deprecated in favor of `ThinkingPicker` from `@tangle-network/ui/chat`, and their level names now match it (Low, Medium, High). They are removed in 5.0.0.
