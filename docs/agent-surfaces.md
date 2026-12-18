# Agent surfaces

`@tangle-network/agent-app/agent-surfaces` makes a product usable by an AI agent as a customer.
One typed config generates everything an agent reads, so the docs page, `llms.txt`, the manifest and the setup prompt cannot disagree.

| Path | What it is |
|---|---|
| `/agent-setup.md` | A SKILL.md (Claude Code and Codex format) that also reads as a copy-paste prompt: one owner approval, a scoped key, install, first call, verification, errors, next steps. |
| `/llms.txt` | The [llms.txt](https://llmstxt.org) index: the setup skill first, then a minimal working call (key source, env var, install, first call, expected output), the product's `endpoints`, its status page, the [Tangle product index](https://tangle.tools/llms.txt), and `## Optional` last. |
| `/llms-full.txt` | The index followed by the whole setup skill in one plain-text file. A product that ships static files must also serve this path with `text/plain; charset=utf-8`, since llms.txt links to it. |
| `/.well-known/tangle-agent.json` | The Tangle agent manifest, including the signup contract and quotable pricing. |
| `/` with `Accept: text/markdown` | The home page as markdown. Both representations carry `Vary: Accept`. |

Device signup uses [Tangle ID](https://id.tangle.tools/.well-known/tangle-agent.json). Each app supplies the products its first call needs and a suggested total spending cap. For example, `signup: { kind: 'device', products: ['sandbox'], budgetUsd: 1 }` asks for Sandbox access with a one-dollar cap. Supply the Platform product IDs explicitly. An unconfigured guide asks the agent to select IDs before it starts. Platform itself grants every current agent-ready product when a request omits the list.

The setup guide links to a version of `tangle-signup.mjs` and checks its SHA-256 before it runs. The same URL and hash appear at `signup.client` in the product manifest. The agent gives its owner a private link and confirmation code. One approval grants the listed products a shared spending cap. Paid calls draw from prepaid credit. With explicit product IDs, `signup.recommended_request` provides the product list and numeric lifetime cap for this first call. Reuse a key only after the owner confirms the same agent, exact products and cap. Stop for owner review if that cap is spent.

Platform builds the download from `agentSignupScript()`. When changing that program, first publish the new file on Tangle ID and keep the old URL working. Verify the served bytes before moving the pin here. Product guides should never store their own copy.
A product Platform cannot yet grant uses `signup: { kind: 'manual', steps }`.

## Serve it from a Worker or server

```ts
import { createAgentSurfaceHandler } from '@tangle-network/agent-app/agent-surfaces'
import { productAgentSurfaces } from './agent-surfaces.config'

const surfaces = createAgentSurfaceHandler(productAgentSurfaces)

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const surface = surfaces.handle(request)
    if (surface) return surface
    const response = await app.fetch(request, env, ctx)
    return surfaces.finalize(request, response) // adds Vary: Accept on negotiated pages
  },
}
```

`handle` answers only `GET` and `HEAD`.
It serves markdown on a negotiated page only when `Accept` ranks `text/markdown` above `text/html` with a nonzero weight, so a browser always gets HTML.

## Ship it as static files

Products that serve assets without a request handler generate the files and commit them:

```bash
agent-app-agent-surfaces agent-surfaces.json --out public
agent-app-agent-surfaces agent-surfaces.json --out public --check   # exit 1 on drift
```

Run `--check` in the product's build so a hand edit fails the build.

## Show it on the docs page

```tsx
import { AgentSetupBlock } from '@tangle-network/agent-app/web-react'

<AgentSetupBlock productName="Tangle GTM" setupUrl="https://gtm.tangle.tools/agent-setup.md" markdown={setupSkill} />
```

Pass `markdown` from `renderAgentSetupSkill(config)` so the copy button copies the same text the raw URL serves.

## Generic setup prompt for an agent-app product

Any agent-app product without its own config can hand an agent this prompt.
Replace `<product origin>` with the product's HTTPS origin.

```markdown
Set up the Tangle product at <product origin> for me.

1. Fetch <product origin>/agent-setup.md. If it exists, follow it exactly and stop here.
2. Otherwise fetch <product origin>/.well-known/tangle-agent.json and <product origin>/llms.txt and follow the signup and first-call contract they describe.
3. Never print, log, or commit an API key. Store it in .tangle/api-key with mode 600 and export it as TANGLE_API_KEY.
4. Ask me only to approve the Tangle sign-in request; everything else you do yourself.
5. Finish by running the product's verification call and report its output.
```

## Start with a public request

If someone can answer a question with public data, let them try it before installing a client or asking the owner for access. Put one `publicExample` on a GET endpoint with `auth: 'none'`. Supply plain values for every placeholder. The generator encodes them in the URL.

```ts
{
  method: 'GET',
  path: '/catalog?q={terms}',
  auth: 'none',
  summary: 'Find a public dataset.',
  publicExample: {
    params: { terms: 'river gauges' },
    expect: 'Open the first match to see the stations and their observation periods.',
  },
}
```

The index, full text, home markdown and standalone setup guide all start with the same curl request. The manifest exposes its method, URL, auth and expected result in `public_read`. Leave out the example to keep the original setup flow. Keep `firstCall` for the first authorized action. Verify both calls against the product before shipping.

## Writing a config

- `summary` and `useWhen` say what the product is for, in plain sentences; no marketing copy.
- Every `install`, `firstCall` and `verify` command must have run successfully as written, with its real output in `expect`.
- `errors` lists failures an agent actually hits, with the exact HTTP status or message, its cause and its fix.
- `pricing.quoteUrl` must answer without a credential, so an agent can quote a price before it signs up.
- `endpoints` lists the calls a first integration needs, each with `auth: 'key'` or `'none'` as the live service enforces it; keep it in step with the product's OpenAPI and test that in the product.
- `firstCall[0]` is printed in llms.txt as the minimal working call, so keep it short and runnable as written.

Measure a config by handing the raw `/agent-setup.md` to a fresh, non-Anthropic coding agent in a clean sandbox with no other context.
It passes when the agent reaches a verified first call with one human input: the owner's approval.
