# Dev preview for any agent app

Use this to work on an agent app that has no production deployment: one retired on 2026-12-19 (creative, hardware, relationships, unlearn, legal, taxes, insurance, construction, hospitality, health, trading, agent-builder), or a new one.
The app runs in a Tangle Sandbox and gets a public preview URL. Nothing is deployed to Cloudflare and no production name is reused.

## Steps

1. Get the code. Reading needs nothing. To push changes, unarchive the repository first: `gh repo unarchive tangle-network/<app>`.
2. Create a sandbox and start the app inside it:

   ```bash
   tangle sandbox create --name <app>-dev --environment node:20
   tangle sandbox run --repo https://github.com/tangle-network/<app>.git -- 'pnpm install && pnpm exec wrangler dev --ip 0.0.0.0 --port 8787'
   ```

   `wrangler dev` runs the Worker locally with local D1, R2, KV and Durable Objects, so the preview needs no Cloudflare resources.
   Put secrets the app reads in `.dev.vars` inside the sandbox; never commit them.
3. Publish the port: `tangle preview create <app>-dev 8787`. The URL has the form `https://<sandbox>-8787.tangle.sh`.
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

These steps use commands from the Sandbox CLI source (`tangle sandbox create`, `tangle sandbox run`, `tangle preview create`); a retired app has not yet been run end to end this way.
The first person to use this should record the run and fix this page where it differs.
