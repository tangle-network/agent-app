import type { SandboxInstance } from '@tangle-network/sandbox'
import { describe, expect, it } from 'vitest'
import { createSandboxRunTool, SandboxRunError } from './sandbox-run-tool'

const box = async () => ({ id: 'test-box' }) as unknown as SandboxInstance

describe('sandbox_run at its cap', () => {
  // The runner gets the call's remaining time; its own stream timer can fire a moment before the cap's signal.
  it('reports the cap, with what the box produced, when the runner loses its stream at the deadline first', async () => {
    const tool = createSandboxRunTool({ box, timeoutMs: 1_000, runTask: (_box, _task, step) => {
      step.produced?.(() => '== northflank ==\n$0.01667/ vCPU / hour')
      return new Promise((_, reject) => setTimeout(() => reject(new SandboxRunError('sandbox_unconfirmed',
        `The computer stopped reporting before its completion was confirmed. Its work may still be running. Prompt stream timed out after ${step.timeoutMs}ms`)),
      Math.max(0, step.timeoutMs - 2)))
    } })
    const error = await tool.run({ task: 'Extract the rates.' }).catch((caught: unknown) => caught as SandboxRunError)
    expect(error).toBeInstanceOf(SandboxRunError)
    expect((error as SandboxRunError).code).toBe('sandbox_unconfirmed')
    expect((error as SandboxRunError).message).toBe('The computer step stopped at its 1 s cap before it finished. Its completion could not be confirmed.'
      + ' What it had produced by then, which may be incomplete:\n== northflank ==\n$0.01667/ vCPU / hour')
  })

  it('keeps the runner\'s own account of a stream lost well before the cap', async () => {
    const lost = 'The computer stopped reporting before its completion was confirmed. Its work may still be running.'
    const tool = createSandboxRunTool({ box, timeoutMs: 5_000, runTask: () => Promise.reject(new SandboxRunError('sandbox_unconfirmed', lost)) })
    const error = await tool.run({ task: 'Extract the rates.' }).catch((caught: unknown) => caught as SandboxRunError)
    expect((error as SandboxRunError).message).toBe(lost)
  })
})
