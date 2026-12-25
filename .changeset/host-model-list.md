---
'@tangle-network/agent-app': patch
---

There is one list for choosing a model or a coding agent. `ModelPicker`, `HarnessPicker` and `AgentSessionControls` all open it, in chat, forms and settings. A row is a large logo, the name over the model's `capability` or why it cannot run, and the price. What can run comes first, and search takes whole words in any order. `ModelPicker` takes `noMatches` and `note`; `AgentSessionControls` takes `modelNoMatches`, `modelsError` and `onModelsRetry`.

`ChatComposer` takes `twoRows`: the words use the whole width, the controls under them are larger, and the button for who answers joins the logos of the agent, the model's maker and the coding agent.

`AgentProfileEditor` passes a product's model `groups`, `footer`, `noMatches` and `renderProviderBadge` to its lists. Its coding agent field is called "Runs on", and its model field "Model" when there is only one.
