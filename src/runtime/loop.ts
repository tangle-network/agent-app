/**
 * The bounded agent tool-loop — owned by `@tangle-network/agent-runtime`.
 *
 * A model turn may emit tool calls (integration-hub actions, the app tools from
 * `../tools`, delegation). The loop streams a turn, collects the executable tool
 * calls, dispatches each, appends the results to history in OpenAI
 * function-calling shape, and re-runs so the model reads them — bounded by
 * `maxToolTurns`, a wall-clock `deadlineMs`, and a `maxCostUsd` budget.
 *
 * The history shape is the OpenAI function-calling contract: the assistant turn
 * that emitted tool calls is preserved as an `assistant` message carrying its
 * `tool_calls` array, and each result is its own `{ role: 'tool', tool_call_id,
 * content }` message keyed to the call. A strict model (Claude, and any
 * OpenAI-compatible provider that validates tool history) needs this to read its
 * own tool use back; folding results into a `user` message makes such models
 * re-issue the same call in a loop.
 *
 * The loop is substrate-owned (`runToolLoop` / `streamToolLoop`); the app
 * supplies `streamTurn` (wrapping its model endpoint) and `executeToolCall`
 * (routing to its integration + app-tool executors). The app-facing names below
 * are 1:1 aliases of the canonical symbols, kept so this package's consumers and
 * the in-package `createAgentRuntime` read against a single, stable vocabulary.
 *
 * This is the LEAF the runtime barrel and its children both import — keeping the
 * tool-loop vocabulary out of any import cycle. The barrel re-exports it.
 */

export {
  runToolLoop as runAppToolLoop,
  streamToolLoop as streamAppToolLoop,
} from '@tangle-network/agent-runtime/tool-loop'
export type {
  ToolLoopCall as LoopToolCall,
  ToolLoopAssistantToolCall as LoopAssistantToolCall,
  ToolLoopMessage as LoopMessage,
  ToolLoopEvent,
  ToolLoopStopReason,
  ToolLoopResult,
  RunToolLoopOptions as AppToolLoopOptions,
  StreamToolLoopOptions as StreamAppToolLoopOptions,
  StreamToolLoopYield as StreamLoopYield,
} from '@tangle-network/agent-runtime/tool-loop'

/**
 * Events the app's OpenAI-compat stream adapter ({@link toLoopEvents}) yields.
 *
 * This is the app's own `Raw` event type for the streaming loop — the canonical
 * `streamToolLoop<Raw>` is generic over it. It widens the substrate's
 * tool-loop event with `reasoning` (DeepSeek/router `reasoning_content` /
 * `thinking` deltas, rendered as thinking sections) and `usage` (per-message
 * token accounting) — neither belongs in the substrate's loop contract, so they
 * stay here. The adapter maps each into the `streamTurn` seam; `text` and
 * `tool_call` drive the loop, `reasoning` / `usage` pass through to the UI.
 */
export type LoopEvent =
  | { type: 'text'; text: string }
  /** The current text item is finished. Responses emits this on
   *  `output_text.done` / message `output_item.done`; chat-completions emits it
   *  when `finish_reason` arrives or the stream moves to tool calls. Consumers
   *  that buffer text (citation guards, sentence hold-back) can release without
   *  waiting for the next item. Never drives the loop. */
  | { type: 'text_end' }
  | { type: 'reasoning'; text: string; partId?: string }
  /** The model has begun a tool call: its name is known, its arguments are
   *  still streaming. Emitted once per call, before its `tool_call`. Lets a
   *  caller start slow work the call will need (resuming a sandbox box for
   *  `sandbox_run`) while the arguments arrive. Consumers that do not care
   *  ignore it: it never drives the loop. */
  | { type: 'tool_call_start'; toolCallId?: string; toolName: string }
  | {
      type: 'tool_call'
      call: import('@tangle-network/agent-runtime/tool-loop').ToolLoopCall
    }
  /** One model call's usage, with why the call ended (`finish_reason`, or a Responses status) when the provider says. */
  | { type: 'usage'; usage: { promptTokens: number; completionTokens: number; cachedPromptTokens?: number; reasoningTokens?: number }
      finishReason?: string }
  | { type: 'other'; event: unknown }
