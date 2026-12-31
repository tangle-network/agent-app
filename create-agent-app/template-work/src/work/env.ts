import type { AppEnv } from '../env'

/** The bucket is bound at the end of wrangler.toml. */
export type WorkEnv = AppEnv & { FILES: R2Bucket }
