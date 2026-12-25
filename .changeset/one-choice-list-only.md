---
"@tangle-network/agent-app": major
---

`AgentSessionControls` always opens the one panel: who answers, the model with the coding agent it works in, and the thinking. It needs the `@tangle-network/ui` major that removes `ComposerControls`. What is removed, and what to use:

- `panel`: delete it. The panel is what always opens.
- `layout` and `variant` of `AgentSessionControls`: delete them. They changed nothing.
- `profileControl` and `settingsSummary`: pass the profiles as `agents={{ options, value, onChange, onNew }}`. The button shows the chosen one's name.
- `modelFooter`, `footer` of `ModelPicker`, and `footer` of the profile editor's model catalogue: say how a model is paid in the label of its section in `modelGroups` or `groups`, and put the product's own link beside the control.
- `EffortPicker` and `EffortPickerProps`: `ThinkingLine` from `@tangle-network/ui/chat`, with the harness and the model.

`ModelPicker` and `HarnessPicker` keep their names and their other inputs. Without a `variant` each is now a field, no longer a row of the settings: pass `variant="quiet"` inside a composer. In the profile editor a model without thinking levels has no Thinking field.
