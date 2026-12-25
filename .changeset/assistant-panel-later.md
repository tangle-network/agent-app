---
"@tangle-network/agent-app": patch
---

A closed assistant no longer loads its panel. `AssistantDock` asks for the panel's code when somebody points at the toggle or opens the assistant, and shows a message box at once until it arrives. What is typed or sent in that moment is kept, with the focus and the caret. `AssistantPanelToggle` takes `onPoint` for a host that places the toggle itself.
