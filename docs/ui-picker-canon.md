# Choosing an agent, model and thinking level

Use `AgentSessionControls` inside the chat composer. Pass it to `EntryComposer.agent` on a new chat. The display, phone sheet, model search, agent tiles and thinking scale come from `@tangle-network/ui/chat`. Products supply the available choices and route the resulting IDs to the session.

## Session choices

Pass the model catalogue whole. A model the router cannot serve right now carries `status: 'unavailable'` and a `statusReason`; the menu lists it after the models that can run, shows the reason and does not let it be chosen. A default or a fallback the product picks for itself uses `isModelAvailable`.

Pass the saved model ID, current harness and their change handlers. Pass agent profiles through `agents` with their IDs, display names and selection callback. A product can also provide pictures and a new-agent action. Omit choices the product cannot change. The assistant dock and media composer offer a model menu because their requests only take a model.

The harness and the model decide the thinking levels, and the control names each level the way that agent does: Max on Claude Code, Ultra on Codex, On and Off for Kimi. Pass both and no list. Pass `effortLevels` only when the product's server admits fewer levels than the agent takes. When a pair does not take the preferred level, the control uses the nearest one and says so. It remembers the preferred level across agent and model changes. To save that preference across visits, pass `thinking.wish` and `thinking.onWishChange`. Pass `thinking.order` for a product-specific ladder. `thinking.onChange` reports the level to run, including `undefined` when the model has no levels.

Model IDs can identify a particular account. A product with this kind of catalogue supplies `harnessOffer` and resolves the pair itself. Supply `harnessLockReason` when the current chat must stay on the same backend. A model change respects that lock. The coding agent has the same row and menu as the model. A long list has a search, which includes unavailable agents so people can see the reason. Pass `harnessNote` when choosing another agent does more than change it, such as starting a new chat: the list opens with it.

Some agents have a way of working beside their thinking levels, such as Ultracode in Claude Code and Persistent in Codex. Pass `modesFor`, which is `harnessModesFor` from `@tangle-network/agent-interface` narrowed to what the server can turn on, with `mode` and `onModeChange`. A mode of another agent is offered with that agent's name, and choosing it moves there first. Leaving the agent or the model turns the mode off.

## Forms and other settings

A form uses `ThinkingPicker` from `@tangle-network/ui/chat`, the composer's thinking control on its own. Profile forms can keep the public model and harness field names for one release. Named form fields, host-managed loading and retry, account-specific model groups and actions remain supported. The shared model menu accepts a list of model choices. It has no slots for host actions or request state, so those forms use the shared command list and popover. A row has one line under its name: why the model cannot run, else its `capability`. Search matches every word typed and keeps the list's order; `noMatches` (`modelNoMatches` on `AgentSessionControls`) says what a miss searched. A profile form's coding agent field is `HarnessPicker`, which opens the same menu as `ChoicePicker`.

Use `ChoicePicker variant="caret"` for a separate setting beside a tab. Give the button an accessible name describing the view and setting. The selected value is its description. Use `defaultOpen` only when arriving at a setting that the person asked to open.
