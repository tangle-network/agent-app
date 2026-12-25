/**
 * Agent App's local merge gate.
 *
 * Step names and commands mirror the source checks in
 * `.github/workflows/publish.yml`.
 * The steps run as a graph instead of a line.
 *
 * `NODE_OPTIONS` pins every step's heap independently of host RAM.
 * Measured peaks: typecheck 1.6 GB, build 1.0 GB, suite 0.7 GB.
 */
export default {
  install: {
    // `--ignore-scripts=false` is not a preference. A developer machine can
    // carry `ignore-scripts=true` in `~/.npmrc` (this one does) and pnpm honours
    // it for dependency lifecycle scripts, while a CI runner has no such file.
    // An install that inherits it builds a DIFFERENT dependency tree than the
    // one CI verifies: measured here, `better-sqlite3` links with no compiled
    // binding and 210 tests go red that CI passes.
    //
    // This does not widen what may build — `allowBuilds` in
    // `pnpm-workspace.yaml` still decides that, and it names better-sqlite3.
    // It stops a host setting from silently narrowing it.
    //
    // The flag has to be on the command line: `NPM_CONFIG_IGNORE_SCRIPTS=false`
    // and `npm_config_ignore_scripts=false` are both ignored by pnpm 11.17.
    run: 'pnpm install --frozen-lockfile --ignore-scripts=false',
  },
  env: {
    NODE_OPTIONS: '--max-old-space-size=4096',
  },
  // Four at once fits: the heaviest step holds 1.6 GB and vitest runs its files
  // in one process (`fileParallelism: false`). The graph never offers four here
  // anyway — the suite waits on the build.
  maxParallel: 4,
  // This repo deploys no Worker. examples/hosted-agent is documentation outside
  // the pnpm workspace, so no Wrangler is installed to read it; the template
  // Workers are checked in `generated projects` against the scaffold's own
  // Wrangler instead.
  workerConfigs: [],
  steps: [
    {
      name: 'typecheck',
      run: 'pnpm run typecheck',
      timeoutMs: 10 * 60_000,
    },
    {
      name: 'build',
      run: 'pnpm run build',
      timeoutMs: 20 * 60_000,
    },
    {
      // `tests/rollout-ruler.integration.test.ts` runs the built CLI, and a build
      // deletes `dist/` before it writes it again.
      name: 'unit tests',
      run: 'pnpm run test',
      needs: ['build'],
      timeoutMs: 30 * 60_000,
    },
    {
      // The generated projects install the built package.
      name: 'generated projects',
      run: 'pnpm run test:generated',
      needs: ['build'],
      timeoutMs: 30 * 60_000,
    },
    {
      name: 'dead-surface (knip)',
      run: 'pnpm run knip',
      timeoutMs: 10 * 60_000,
    },
  ],
}
