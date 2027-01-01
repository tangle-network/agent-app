/** The earlier names of `./router-models`, which owns the read, its cache and the choice. */
import { modelWithinAllowList, readSandboxRouterModels } from './router-models'

/** The models a workspace box may call. See {@link readSandboxRouterModels}. */
export type SandboxModelPolicy =
  | { ok: true; allowedModels: string[] | null }
  | { ok: false; error: string }

/**
 * Platform's model policy for a box minted under the payer of `apiKey`, cached per key for ten minutes.
 *
 * @deprecated Call {@link readSandboxRouterModels}, whose failure also carries the HTTP status.
 */
export async function readSandboxModelPolicy(
  apiKey: string,
  options: { platformUrl: string | undefined; signal?: AbortSignal },
): Promise<SandboxModelPolicy> {
  const read = await readSandboxRouterModels({ apiKey, platformUrl: options.platformUrl?.trim() ?? '', signal: options.signal })
  return read.succeeded ? { ok: true, allowedModels: read.value } : { ok: false, error: read.error.message }
}

/**
 * The first preferred model the policy allows.
 *
 * @deprecated Call {@link modelWithinAllowList}.
 */
export function sandboxModelWithinPolicy(preferred: readonly string[], allowedModels: readonly string[] | null): string | undefined {
  return modelWithinAllowList(preferred, allowedModels)
}
