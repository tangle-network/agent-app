# Worker defaults

Every agent-app Worker ships with these Cloudflare settings.
`create-agent-app` writes them into new projects, and `agent-app-signoff` fails a repo whose Wrangler config, or any `[env.*]` in it, lacks them.

```toml
compatibility_date = "2026-09-01"   # or later
compatibility_flags = ["nodejs_compat"]
upload_source_maps = true

[observability]
enabled = true
head_sampling_rate = 1

[observability.logs]
enabled = true
head_sampling_rate = 1
invocation_logs = true

[observability.traces]
enabled = true
head_sampling_rate = 1
```

## Why each key

- **Logs and traces at a sampling rate of 1.** Production incidents are read from Workers Logs and traces.
  Agent apps carry little traffic, so a 0.1 sample mostly drops the failing turn you need.
  `observability.enabled` turns on logs only while tracing is in beta, so traces are enabled explicitly.
- **`upload_source_maps`.** Exceptions in Workers Logs and on-demand CPU and memory profiles then name source functions instead of minified bundle offsets.
- **`nodejs_compat` and a current `compatibility_date`.** The floor is `WORKER_COMPATIBILITY_DATE_FLOOR` in `src/signoff/worker-defaults.ts`; raise it together with the templates and the Wrangler version they pin.
  2026-09-01 is the newest date the templates' Wrangler 4.126 runtime accepts in `wrangler dev`; a newer date fails local startup with "the newest date supported by this server binary is …".
  Review the [compatibility flags](https://developers.cloudflare.com/workers/configuration/compatibility-flags/) that turn on between your old and new date before moving a live Worker.

## Apps built with `@cloudflare/vite-plugin`

The Vite plugin writes the deployed Wrangler config and copies `upload_source_maps` into it, but Wrangler can only upload maps the build emitted.
Emit maps for the Worker environment only, so browser assets do not publish theirs, and leave embedded sources out:

```ts
// vite.config.ts — "ssr" is the Worker environment when the plugin sets viteEnvironment: { name: 'ssr' }
environments: { ssr: { build: { sourcemap: true } } },
build: { rolldownOptions: { output: { sourcemapExcludeSources: true } } },
```

Cloudflare caps a Worker's source maps at 15 MB gzipped.
gtm-agent's server maps measured 13.3 MB with embedded sources and 2.6 MB without; mappings and names are all that symbolizing stack traces and profiles needs.
After a build, `build/server` holds `.map` files and `build/client` holds none.

## Recover a failed browser entry

The generated chat starter uses `startupRecovery` in its client build. An existing
Vite app can use the same plugin. Its `#root` may be empty, hold hidden words for
search engines, or arrive with a page to read.

```ts
import { startupRecovery } from '@tangle-network/agent-app/worker-build'

plugins: [startupRecovery({ retryRoutes: ['/'] }), react()],
```

Serve `agent-app-start.js` and `agent-app-start.css` from the same origin at
the Vite base path. Keep them outside the immutable asset cache. The opening
screen works with a self-only script policy. If the independent script is also
unavailable, the HTML tells the reader how to refresh. Together they add about
2.7 kB compressed. If the site's policy allows inline scripts and styles, set
`inline: true` to put them in the page itself and save both requests. A page of the
build without the root element stays as it is.

An entry script or first stylesheet that fails on the way is asked for again
after about 1, 4 and 12 seconds, or once the browser is back online, on every
route. A site that answers 429 for a few seconds then opens without a reload.
Safari does not ask again for a file that the entry imports. Once the entry and the
files listed with it answer, such a page counts as one whose script has left the site.

A page that arrives ready to read stays in view while its script is asked for
again, and never reloads itself. If the script stays away, a line at the foot of
the page offers “Try again”. A static panel of your own gets
`data-shown="beside"` then. A build step that fills `#root` must keep the opening
panel that follows it.

Only list routes where requesting a new document is safe and read-only.
On a matching route, an entry script that has left the site gets one fresh
document before the user has to retry. One that still fails after those tries
goes straight to “Try again”. Omit `retryRoutes` for manual recovery only. Query strings,
forms, offline browsers, and unavailable session storage suppress automatic
navigation. Hash routes match their exact path, such as `/#/chat`. Manual
retry preserves the current URL. A slow page never reloads itself. After 30
seconds with an empty mount the user can choose to reload. Recovery
ends for good once the app has drawn its first content, or, on a page that arrived
ready to read, once its script has run.

To reuse a static opening screen, supply `openingId` for its container and
`retryId` for a nested slot with plain refresh instructions. Include a
`role="status"` paragraph. Reserve space for the slot and hide it with
`html[data-starting] #your-retry-id { visibility: hidden }`. Hide the entire
panel once the mount has content, even if the independent script fails.
An app that detects a failed initial import can add `data-failed` to the
container to offer immediate manual recovery.

## Keep open tabs working through a release

An already open tab may request a lazy import for the first time after a
[Worker version change](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/).
A single-page fallback can return HTML with status 200 for the old script.
Entry recovery has already finished by then.

For a Cloudflare v1 prebuilt app, run the opt-in Node CLI **after a clean
production build and before archiving and signing the output**.

```sh
pnpm exec agent-app-carry-assets \
  --previous "$verified_prior/.cloudflare/output" \
  --current .cloudflare/output
```

- The release owner verifies the last successful deployment, its archive
  digest and its age. Pass one prior build within your rollback window.
  Skip this step on first deploy or when that build is too old. The CLI has
  no deployment clock, credentials or network access.
- Both builds must use the same account, mode and named default Worker,
  with preview disabled. Reserve the flat `assets/assets` directory beneath
  that Worker for generated Vite files with default eight-character hashes.
  The CLI recognizes this naming convention on trusted inputs. It carries
  JS, CSS, WebAssembly, fonts, images and media. It skips maps, HTML,
  unversioned files, headers and server bundles. Custom file names or asset
  layouts need a separate compatibility check.
- Keep the entire output, including `agent-app-carry.json` beside `v1`,
  in the qualified archive. Cloudflare serves only the Worker's public assets.
  The private inventory excludes inherited files from the next carry. A
  pre-adoption archive without an inventory is treated as a native build.
  On any failure discard the new output and rebuild cleanly.
- Deploy the qualified output with `cf deploy --prebuilt`. Test an open
  tab through a deploy by visiting a previously unopened route. Check the
  old script's bytes and JavaScript content type, unchanged draft and absence
  of a reload. Open a fresh tab to confirm it gets the new build.

This covers one forward release. Keep route-level recovery for older tabs
and rollbacks, and keep backend contracts compatible with the prior client.
Do not retain a build containing assets that must be withdrawn.

### Let the old deployment serve new pages

During propagation, new HTML can reach a browser before requests for its
scripts and styles reach the new deployment. For [Cloudflare's two-step
rollout](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/#plan-for-related-requests),
run the normal carry above, qualify the new archive and keep both originals.
Extract a **disposable copy** of the verified prior output for the first step.

```sh
pnpm exec agent-app-carry-assets \
  --stage-into "$staging/.cloudflare/output" \
  --next "$qualified_release/.cloudflare/output"
```

1. Qualify and deploy the staged copy through the normal release path. It
   keeps the prior HTML, Worker and inventory and adds the next release's
   hashed client files. Check unversioned files and API compatibility separately.
2. Allow that deployment to propagate. Verify prior HTML plus new file bytes
   and MIME types on every hostname, then deploy the untouched qualified new
   output. Verify a fresh page and an open tab. Serialize these deployments.

The CLI requires a carry inventory on `--next` and checks the shared files
byte for byte. The release owner still verifies both archive digests.
`agent-app-stage.json` marks the temporary copy before files move. Discard
that copy on failure. The CLI refuses it as input to any later carry or stage.
Use the final archive as the prior release next time.

## Keep the Worker's chunks out of cycles

Cloudflare evaluates a Worker's chunks in import order.
When two chunks import each other, one runs before the chunk it reads: the Worker either crashes at startup (`Cannot read properties of undefined (reading 'optional')`) or survives only because of the order its chunks happen to load in.
Rolldown splits `@tangle-network/agent-interface` across chunks, and a chunk size limit makes it worse: gtm-agent's 450 KB limit cut the package into 7 chunks that imported each other.

Add `workerChunkGraph()` to the plugins of every app whose Worker the Vite plugin builds:

```ts
import { workerChunkGraph } from '@tangle-network/agent-app/worker-build'

plugins: [cloudflare({ viteEnvironment: { name: 'ssr' } }), reactRouter(), workerChunkGraph()],
```

In the `ssr` environment it puts every agent-interface module in one chunk (`maxSize: Infinity`, so the app's own `codeSplitting.maxSize` cannot split it), and after the bundle is generated it fails the build when any chunk imports another that imports it back.
The check runs inside `vite build`, so the adopt gate, the deploy build and a local build all stop at the same error, naming the chunks in the cycle.
Measured on gtm-agent: one chunk cycle (`dist` and `supervisor`, 23 agent-interface modules) before, none after, median startup within noise (163.7 ms against 159.1 ms) and a bundle 201 KiB smaller.

An app-local group that matches agent-interface (priority above 90) captures those modules first; remove agent-interface from it.
A rolldown `manualChunks` option is ignored once `codeSplitting` is set, so express an app's own chunk pins as `codeSplitting.groups`.
A Worker that Wrangler bundles itself (`main` in `wrangler.toml`, no Vite Worker environment) is one file and has no chunk graph.

## Smart placement is not a default

Smart placement moves a Worker toward the back end it calls most when that is measurably faster.
Whether it pays depends on each app's D1 region and where its callers are, which a shared default cannot know.
Measured over 7 days: gtm-agent's D1 primary is in WNAM and 52% of its requests already run at LAX (median wall time 312 ms); its European colos serve a different route mix, so their 138–902 ms medians do not isolate placement.
Enable `[placement] mode = "smart"` per app only after comparing request duration against the 1% of requests Cloudflare keeps unplaced as a baseline.

## Pin the Worker beside its D1 primary

A chat turn makes tens of sequential D1 reads and writes before its first model byte, and D1 has one primary (read replication is off unless you turn it on).
A Worker that runs at the caller's colo pays a cross-country round trip for each one: Legal's `admission.history`, a single query, took 74 ms from LAX against a primary in ENAM.
Read the primary with `GET /accounts/<id>/d1/database/<id>` (`running_in_region`), then pin the Worker next to it with a targeted placement, not Smart Placement:

```toml
[placement]
mode = "targeted"
region = "aws:us-east-1"   # beside an ENAM primary
```

Measured on Legal (operator API turns, one trace each): over 6 turns before and 5 after, `admission.lock` went from 2.1 to 1.6 s, `admission.before_turn` from 1.19 to 0.71 s and the lane's setup from 1.04 to 0.75 s, and the first model byte from 10.3 to 9.3 s, while the Worker-to-Router leg grew from 0.26 to 0.66 s.
Keep that trade in view: a Worker whose time goes to a far service gains less.

Two hazards of a targeted placement on wrangler 4.127:

- Cloudflare's API cannot serialize the Worker's latest version afterwards (`GET .../workers/workers/<name>/versions/latest` answers `json: error calling MarshalJSON for type *placement.Placement: invalid placement target type`). `wrangler versions secret put` reads that version and fails with code 10013, which blocked Legal's releases until its release script stopped staging a secret that way.
  Deliver a secret with the deploy (`wrangler deploy --secrets-file`) instead of a step that reads the latest version.
- Read a served version by its id (`wrangler versions view <id>`, `wrangler deployments status`), not as `latest`.

## Checking a repo

`agent-app-signoff` runs the check as its `worker defaults` step after install, reading each config through the repo's own `wrangler`, for the top level and every `[env.*]`.
By default it checks every tracked `wrangler*.toml`, `wrangler*.json` and `wrangler*.jsonc`, including named variants such as `wrangler.health.toml`; set `workerConfigs` in `signoff.config.mjs` to name the deployed configs explicitly, for example to leave out a local-only config.
For a Vite-plugin app the check reads the source config the build copies from; whether the build emitted maps is shown by `build/server/*.map`.
The same check is exported as `checkWorkerDefaults` from `@tangle-network/agent-app/signoff`.
