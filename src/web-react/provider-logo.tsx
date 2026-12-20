import type { ReactNode } from 'react'
import * as primitives from '@tangle-network/ui/primitives'
import { ProviderMark } from '@tangle-network/sandbox-ui/dashboard'

// UI 11 and 12 are both supported peers. A static named import would prevent
// an ESM consumer on 11 from loading the picker.
export const SharedProductMark = (primitives as Partial<typeof primitives>).ProductMark

export interface ProviderLogoProps {
  provider?: string
  size?: number
}

export function ProviderLogo({ provider = '', size = 16 }: ProviderLogoProps): ReactNode {
  if (SharedProductMark) return <SharedProductMark name={provider || '?'} size={size} />
  return <ProviderMark provider={provider === 'x-ai' ? 'xai' : provider}
    size={size <= 14 ? 'xs' : size <= 20 ? 'sm' : 'md'}
    fallback={<span role="img" aria-label={provider || 'model'}>{(provider[0] || '?').toUpperCase()}</span>} />
}
