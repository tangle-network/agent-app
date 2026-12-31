# Dev preview for any agent app

Use this to work on an agent app that has no production deployment: one retired on 2026-12-19 (creative, hardware, relationships, unlearn, legal, taxes, insurance, construction, hospitality, health, trading, agent-builder), or a new one.
The app runs in a Tangle Sandbox and gets a public preview URL. Nothing is deployed to Cloudflare and no production name is reused.

## Steps

1. Get the code. Reading needs nothing. To push changes, unarchive the repository first: `gh repo unarchive tangle-network/<app>`.
2. Create one sandbox with the code in it, install, and start the app in the background:

   ```bash
   tangle sandbox create --name <app>-dev --git-url https://github.com/tangle-network/<app>.git --lifetime 8h --idle-timeout 60m
   tangle exec <app>-dev --cwd <checkout> --timeout 600000 'pnpm install --frozen-lockfile'
   tangle process spawn <app>-dev --cwd <checkout> 'pnpm exec wrangler dev --ip 0.0.0.0 --port 8787'
   tangle process logs <app>-dev <pid>   # until it says it is ready
   ```

   Do not use `tangle sandbox run` here. It starts a separate sandbox for one command and ends it, so nothing would be listening in `<app>-dev`.
   A sandbox stops after an hour unless `--lifetime` says otherwise.

   `wrangler dev` runs the Worker locally with local D1, R2, KV and Durable Objects, so the preview needs no Cloudflare resources.
   Put secrets the app reads in `.dev.vars` inside the sandbox; never commit them.
3. Publish the port: `tangle preview create <app>-dev 8787`. `tangle preview start <app>-dev --cwd <checkout>` can start the app's own dev server and publish it in one step. The URL has the form `https://<sandbox>-8787.tangle.sh`.
   A preview URL is reachable from outside the sandbox only; inside the box, use `http://localhost:8787`.
4. Tear it down when done: `tangle sandbox delete <app>-dev`.

## Data

The retired apps' D1 databases were exported to SQL before deletion (`~/company/cloudflare-exports-2026-12-19/<database>.sql` on the owner's Mac).
Load one into the local database with `pnpm exec wrangler d1 execute <binding-database> --local --file <database>.sql`.
Health's member records were deleted without a copy.

## Sign-in

Tangle Platform refuses sign-in for the retired apps, including on their old callbacks (agent-container `products/platform/api/src/lib/trusted-apps.ts`).
To sign in from a preview, register the preview origin as the app's callback in Platform trusted apps, or use the app's local auth mode if it has one.

## Not yet proven

The commands and flags match `--help` in the CLI on 2026-12-26; no app has yet been run end to end this way.
The first person to use this should record the run and fix this page where it differs.
