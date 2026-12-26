---
'@tangle-network/agent-app': patch
---

`AgentSessionControls` takes `panel`, which opens one small panel for the agent, the model with the coding agent it works in, and the thinking on one line. Its lists open in the panel's own place, and typing in it finds any of them. On a phone it is a sheet that stays above the keyboard. `ModelPicker` and `HarnessPicker` keep their inputs, and their rows show both prices: the one for reading large, the one for answers under the name. The model in use leads the recommended ones, which go by price, and the rest are one group in place of one for each maker. An app that passes its own groups keeps their names and has no recommended section, and a model with `paidBy` says so where the price stands. An app sets `paidBy: "Your Claude plan"` on the models the person's own plan pays for; without it the row shows the price as before. This needs `@tangle-network/ui` with `ChoicePanel`.
