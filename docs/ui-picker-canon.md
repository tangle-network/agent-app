# Choosing an agent, model and thinking level

A model and a coding agent are chosen from one list everywhere: [`ChoiceList`](https://github.com/tangle-network/brand/blob/main/packages/ui/src/chat/choice-list.tsx) in `@tangle-network/ui/chat`. `ModelPicker` puts a model catalogue into it, `HarnessPicker` the coding agents, and `AgentSessionControls` uses both. A row is a large logo, the name over one line that is true of it and not of every other one, and the price for reading. Say that something is not available, never that it is. Do not draw another list of models.

Use `AgentSessionControls panel` inside the chat composer. It opens one panel over the message box: who answers, the model with the coding agent it works in, and the thinking on one line. A list opens in the panel's own place and a choice closes it. Without `panel` it still opens the older settings, which leave with the next major version. Pass it to `EntryComposer.agent` on a new chat. The display, phone sheet, model search, agent tiles and thinking scale come from `@tangle-network/ui/chat`. Products supply the available choices and route the resulting IDs to the session.

## Session choices

Pass the model catalogue whole. A model the router cannot serve right now carries `status: 'unavailable'` and a `statusReason`; the list puts it after the models that can run, shows the reason in place of `capability` and does not let it be chosen. Keep the reason to a few words. A default or a fallback the product picks for itself uses `isModelAvailable`.

Pass the saved model ID, current harness and their change handlers. Pass agent profiles through `agents` with their IDs, display names and selection callback. A product can also provide pictures and a new-agent action. Omit choices the product cannot change. The assistant dock and media composer offer a model menu because their requests only take a model.

The harness and the model decide the thinking levels, and the control names each level the way that agent does: Max on Claude Code, Ultra on Codex, On and Off for Kimi. Pass both and no list. Pass `effortLevels` only when the product's server admits fewer levels than the agent takes. When a pair does not take the preferred level, the control uses the nearest one and says so. It remembers the preferred level across agent and model changes. To save that preference across visits, pass `thinking.wish` and `thinking.onWishChange`. Pass `thinking.order` for a product-specific ladder. `thinking.onChange` reports the level to run, including `undefined` when the model has no levels.

Model IDs can identify a particular account. A product with this kind of catalogue supplies `harnessOffer` and resolves the pair itself. Supply `harnessLockReason` when the current chat must stay on the same backend. A model change respects that lock. The coding agent has the same row and list as the model. A long list has a search, which includes unavailable agents so people can see the reason. Pass `harnessNote` when choosing another agent does more than change it, such as starting a new chat: the list opens with it.

Some agents have a way of working beside their thinking levels, such as Ultracode in Claude Code and Persistent in Codex. Pass `modesFor`, which is `harnessModesFor` from `@tangle-network/agent-interface` narrowed to what the server can turn on, with `mode` and `onModeChange`. A mode of another agent is offered with that agent's name, and choosing it moves there first. Leaving the agent or the model turns the mode off.

## Two rows

`ChatComposer twoRows` gives the words the whole width and puts larger controls on a row under them. The button for who answers joins the logos of the agent, the model's maker and the coding agent, beside the agent's name; the exact model is in its tooltip and accessible name. Use it where the composer is the page's main control. The other composers keep one row.

Pass `oneRowWhileEmpty` with `twoRows` on phones to give the conversation more room. The composer expands when the input gets focus or contains a draft or attachment. Pass `phoneWaiting={{ count: 1, words: 'One chat needs your attention' }}` to `AgentWorkspaceLayout` to show a count on the phone menu button and describe it for screen readers. Set the count to zero to clear it.

Both options require the [chat components from Brand #1045](https://github.com/tangle-network/brand/pull/1045). With `@tangle-network/ui` 12.0.71 the composer keeps both rows and the menu button has no count.

## Forms and other settings

A form uses `ThinkingLine` from `@tangle-network/ui/chat`, the thinking line of the composer's panel on its own. A form's model is `ModelPicker variant="field"` and its coding agent `HarnessPicker variant="field"`: a field that shows the logo, the name and the price, and opens the same list. Give each an accessible name. `defaultOption` offers no choice of its own as the first row.

The host owns the catalogue request. Pass `loading`, `error` and `onRetry` (`modelsLoading`, `modelsError` and `onModelsRetry` on `AgentSessionControls`), and `onOpenChange` to load it on the first open. `groups` puts models under the host's own headings, in its order. `footer` is one line under the list: how a model is paid, and a link to the product's own action. `triggerContent` makes the button the host's own, such as "Switch model". Search matches every word typed and keeps the list's order; `noMatches` (`modelNoMatches` on `AgentSessionControls`) replaces what a miss says.

Use `ChoicePicker variant="caret"` for a separate setting beside a tab. Give the button an accessible name describing the view and setting. The selected value is its description. Use `defaultOpen` only when arriving at a setting that the person asked to open.
