---
'@tangle-network/agent-app': patch
---

`AgentSessionControls` takes `panel`, which opens one small panel for the agent, the model with the coding agent it works in, and the thinking on one line. Its lists open in the panel's own place, and typing in it finds any of them. On a phone it is a sheet that stays above the keyboard. `ModelPicker` and `HarnessPicker` keep their inputs, and their rows show both prices: the one for reading large, the one for answers under the name. The model in use leads the recommended ones, which go by price, and the rest are one group in place of one for each maker. This needs `@tangle-network/ui` with `ChoicePanel`.
