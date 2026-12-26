# Packed React workspace proof

Run from the Agent App repository at the candidate commit, using its pinned
Node/pnpm toolchain. No provider, Sandbox, or Cloudflare account key is needed
for this local proof. Registry/network access and Chromium's operating-system
libraries are required.

```sh
pnpm install --frozen-lockfile
pnpm build
export VERIFICATION_DIR="$(mktemp -d)"
pnpm test:generated
```

`test:generated` is the existing generator gate, not a second packaging path.
It packs Agent App and create-agent-app, installs the packed CLI into a clean
runner, and generates both the headless variant and the chat variant.
The fresh chat install replaces only Agent App's requested version with the
candidate tarball. It keeps strict peers and the generated dependency policy.
The gate prints both tarball integrity values and runs consumer typechecks,
the browser build, the generated server tests, and Wrangler's deploy dry-run.
It requires the browser entry, public declarations, tokens, and compiled JS/CSS
in their real package/build locations. There are no repository source aliases.

Set `VERIFICATION_DIR` to keep evidence in a known location. By default the
gate prints a private directory in the local state tree. On read-only hosts
it allocates a separate temporary directory and prints that path instead.

The gate then invokes `workspace-browser.mjs` against that generated project.
The proof starts the real Worker on loopback and applies the real migrations to
an isolated local D1 directory. Chromium answers 404 for the entry module twice. The
first must trigger a single automatic GET. The second must expose a working
retry button. Clicking it must reach the sign-in form on the original route.
Chromium then signs up through that form,
creates a thread through the authenticated HTTP route, opens it through History,
reloads its exact URL and uses the shared mobile navigation drawer and account menu.
It signs out and checks unauthenticated access. After a Worker restart, a fresh
browser opens the saved History link. Signing in must restore that exact page,
where the member can reopen the same thread. API/gateway 404s must remain JSON, not SPA documents.

The default workspace driver rejects external browser requests, records page
errors and requires zero `POST /api/chat` requests.
It writes `workspace-proof.json`, desktop/mobile screenshots, and uncut WebM recordings under `VERIFICATION_DIR`.
The `workspace-videos.json` manifest also retains recording paths after a failed journey.
Keep the Beelink gate receipt and generated-project log alongside these artifacts. Temporary passwords/auth secrets never enter committed
evidence, and proof-owned processes and local state are removed on exit.

## Recorded review

The same gate also installs a fresh `--intent` app. It runs the emitted
`journeys/review.mjs` against two local QA accounts with real sessions,
Worker routes and D1. Only this proof injects [two recorded answers](./review-worker.mjs.in)
at the sandbox event boundary. That producer stays out of the published
generator. No model or provider credentials are needed.

The first run stops after the reviewer requests a date. A new process reopens
the same account records after a Worker restart, resubmits the edited copy,
approves it, and verifies the downloaded text from a phone-sized browser.
The reviewer must be unable to open the private thread.
Inspect `intent/review-proof.json` and `intent/review/` under `VERIFICATION_DIR`
for the receipts, recordings and timings.

The generated `tests/chat-turn.e2e.test.ts` separately exercises typed parts,
persistence and replay with an injected producer. Live model execution, decision
quality, sandbox disconnects and hosted deployment need independent proof.
