import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const memoryLimit = process.constrainedMemory()
// Leave room for Vitest, esbuild and the workerd peers used by integration tests.
const defaultWorkers = memoryLimit ? Math.max(1, Math.min(8, Math.floor((memoryLimit - 1024 ** 3) / (1024 ** 3)))) : 8
const workerBudget = Number(process.env.VITEST_MAX_WORKERS ?? defaultWorkers)
if (!Number.isSafeInteger(workerBudget) || workerBudget < 1) throw new Error('VITEST_MAX_WORKERS must be a positive integer')

const timingProofs = [
  'tests/lock-prewarm-workers.integration.test.ts',
  'tests/computer-step-durability.integration.test.ts',
  'tests/chat-routes/router-reasoning-release.test.ts',
]
const excluded = ['**/node_modules/**', '**/dist/**', 'create-agent-app/template/**', 'create-agent-app/template-chat/**']

export default defineConfig({
  test: {
    // The example imports the published subpath. Resolve it to this checkout's
    // source when its Worker is exercised inside the repository test suite.
    alias: {
      '@tangle-network/agent-app/hosted-agent': fileURLToPath(new URL('./src/hosted-agent/index.ts', import.meta.url)),
    },
    // The framework's own tests live in `tests/**` and co-located `src/**`.
    // EXCLUDE `create-agent-app/template*/**`: those are scaffolder templates
    // whose tests run inside a GENERATED project, not here (they import the
    // published `@tangle-network/agent-app`, absent in this repo's module
    // graph). The scaffolders themselves are exercised by
    // `tests/create-agent-app.test.ts` / `tests/create-agent-app-chat.test.ts`.
    projects: [
      { extends: true, test: {
        name: 'main', include: ['tests/**/*.test.{ts,tsx}', 'src/**/*.test.{ts,tsx}'],
        exclude: [...excluded, ...timingProofs], sequence: { groupOrder: 1 },
      } },
      // Run wall-clock checks serially after the main suite.
      { extends: true, test: {
        name: 'lock-prewarm', include: timingProofs, exclude: excluded,
        fileParallelism: false, sequence: { groupOrder: 2 },
      } },
    ],
    // Unmount @testing-library React trees between tests (this repo doesn't run
    // with `globals: true`, so RTL's auto-cleanup hook isn't registered).
    setupFiles: ['./src/test-setup.ts'],
    // sandbox-ui's workbench chunks import xterm.css; inlining sandbox-ui lets
    // vite stub the CSS import instead of node rejecting the extension (the
    // same fix every fleet app on sandbox-ui carries in ITS vitest config).
    server: { deps: { inline: [/@tangle-network\/sandbox-ui/] } },
    // Forks honor the runner's worker budget. Each fork loads the full module
    // graph (React, TipTap, drizzle, better-sqlite3, konva), about 0.7 GB, so the
    // fork count bounds peak RSS; one fork at a time made the suite several
    // times slower.
    pool: 'forks',
    maxWorkers: workerBudget,
    execArgv: ['--max-old-space-size=4096'],
  },
})
