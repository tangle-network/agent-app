/**
 * src/product.ts — this app's own routes, chat tools and scheduled work.
 * The Worker, chat and the schedule call these three; add yours here and leave
 * those files alone. `create-agent-app --work` ships a filled one.
 */

import type { RouterTurnTool } from '@tangle-network/agent-app/runtime'
import type { ChatApp } from './chat'
import type { AppEnv } from './env'

export interface ProductContext {
  env: AppEnv
  app: ChatApp
  waitUntil(work: Promise<unknown>): void
}

/** Answer the app's own paths under `/api/`; null lets the Worker carry on. */
export async function productRoute(_request: Request, _context: ProductContext): Promise<Response | null> {
  return null
}

/**
 * What the chat model can look up and do for this signed-in person. A message with a file is answered in the sandbox,
 * which does not get these: say in the prompt what the agent does then. Key anything it creates by `turnId` and the
 * call id together: a model may use the same call id in every turn.
 */
export function productTools(_env: AppEnv, _userId: string, _turnId: string): RouterTurnTool[] {
  return []
}

/** Runs on the `[triggers] crons` in wrangler.toml. */
export async function productSchedule(_env: AppEnv): Promise<void> {}
