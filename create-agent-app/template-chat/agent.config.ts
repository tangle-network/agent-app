/**
 * agent.config.ts — the DATA surface of this chat product.
 *
 * This is the ONE file (plus `prompts/system.md`) you fill to define who the
 * agent is and how its turns execute. It is plain data consumed by
 * `@tangle-network/agent-app`'s modules through typed seams — NOT behavior.
 * Control flow lives in `src/` (the assembled chat vertical). See CUSTOMIZE.md
 * for the ordered fill-checklist and AGENTS.md for the layering contract.
 *
 * Every field below is stubbed with a placeholder. Replace the placeholders;
 * keep the shape. `pnpm typecheck` proves the shape; `pnpm test` proves the
 * wiring end to end (fake sandbox producer → turn → persisted transcript).
 */

import type { Harness } from '@tangle-network/agent-app/harness'
import type { PreparedSandboxEnvironment } from '@tangle-network/agent-app/sandbox'
// Imported as a Text module: wrangler's `[[rules]]` and the vitest plugin in
// `vitest.config.ts` both load `.md` files as strings (see declarations.d.ts).
import systemPrompt from './prompts/system.md'

export const config = {
  /** Product/agent name — cookie prefix, sandbox box names, email subjects. */
  name: '__PROJECT_NAME__',
  /** Select the release image, its workspace snapshot, or a pinned public template version. */
  preparedEnvironment: undefined,

  /**
   * The system prompt, verbatim from `prompts/system.md`. State intents and
   * hard rules, never implementations — the executing agent chooses its own
   * tools at execution time (see AGENTS.md "prompts state intents").
   */
  systemPrompt,

  model: {
    /**
     * Model used when the client doesn't pick one and the `MODEL_NAME` env
     * var is unset. Any model your Tangle Router key can reach.
     */
    default: 'REPLACE_WITH_MODEL',
    /**
     * Candidate fallback models for a product with verified retry admission.
     * The generated detached sandbox lane disables automatic failover because
     * transport loss is not proof the first backend stopped doing work.
     * This list is inert until the product wires a policy that proves a failed
     * attempt was never admitted or has actually stopped. Review it before use.
     */
    fallbacks: ['google/gemini-3.8-flash', 'deepseek/deepseek-v4.1-flash'],
    /** Default reasoning effort for turns that don't specify one. */
    effort: 'auto',
  },

  /**
   * The agent harness the sandbox runs (`opencode`, `claude-code`, `codex`,
   * …). Vendor-locked harnesses reject foreign-provider models — the sandbox
   * lane enforces that pairing server-side.
   */
  harness: 'opencode',

  /**
   * Which sidecar ask kinds this app renders as cards. Anything the agent
   * asks outside this set is auto-declined so a turn never hangs waiting on
   * a card no client will show.
   */
  interactions: { question: true, plan: true },

  /** API-key access to this workspace agent. The browser and API share one
   *  thread store and one sandbox turn path. */
  gateway: {
    enabled: true,
    description: '__PROJECT_NAME__ workspace agent',
    pricePerTokenUsd: 0.00002,
    platformFeePercent: 0.20,
    /** Maximum provider input for the configured model. Include retained
     *  sidecar history and tool output that is absent from the transcript. */
    maxProviderInputTokens: 1_000_000,
    defaultOutputTokens: 1024,
    maxOutputTokens: 4096,
  },
} as const satisfies {
  name: string
  preparedEnvironment?: PreparedSandboxEnvironment | undefined
  systemPrompt: string
  model: { default: string; fallbacks: readonly string[]; effort: 'auto' | 'low' | 'medium' | 'high' }
  harness: Harness
  interactions: { question?: boolean; permission?: boolean; plan?: boolean }
  gateway: {
    enabled: boolean
    description: string
    pricePerTokenUsd: number
    platformFeePercent: number
    maxProviderInputTokens: number
    defaultOutputTokens: number
    maxOutputTokens: number
  }
}
