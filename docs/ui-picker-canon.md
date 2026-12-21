# Choosing an agent, model and thinking level

Use `AgentSessionControls` inside the chat composer. Pass it to `EntryComposer.agent` on a new chat. The display, phone sheet, model search, agent tiles and thinking scale come from `@tangle-network/ui/chat`. Products supply the available choices and route the resulting IDs to the session.

## Session choices

Pass the model catalogue, saved model ID, current harness and their change handlers. Pass agent profiles through `agents` with their IDs, display names and selection callback. A product can also provide pictures and a new-agent action. Omit choices the product cannot change. The assistant dock and media composer offer a model menu because their requests only take a model.

For each model and harness, supply the ordered list of supported IDs in `effortLevels`. Use an empty list for a model without thinking. The shared control uses the nearest allowed level and explains the change. It remembers the person's preferred level across model changes. To save that preference across visits, pass `thinking.wish` and `thinking.onWishChange`. Pass `thinking.order` for a product-specific ladder. `thinking.onChange` reports the level to run, including `undefined` when the model has no levels.

Model IDs can identify a particular account. A product with this kind of catalogue supplies `harnessOffer` and resolves the pair itself. Supply `harnessLockReason` when the current chat must stay on the same backend. A model change respects that lock. The coding agent menu uses `ChoicePicker` in the composer’s `runsOnPicker` slot. Long lists show how many agents can run. Search includes unavailable rows so people can see the reason.

## Forms and other settings

Profile forms can keep the public model, harness and effort field names for one release. Named form fields, host-managed loading and retry, account-specific model groups and actions remain supported. The shared model menu accepts a list of model choices. It has no slots for host actions or request state, so those forms use the shared command list and popover.

Use `ChoicePicker variant="caret"` for a separate setting beside a tab. Give the button an accessible name describing the view and setting. The selected value is its description. Use `defaultOpen` only when arriving at a setting that the person asked to open.
