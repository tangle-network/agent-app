import type { ReactNode } from 'react'
import { SharedProductMark } from './shared-product-mark'
import { ProviderMark } from '@tangle-network/sandbox-ui/dashboard'

export interface ProviderLogoProps {
  provider?: string
  size?: number | string
}

export function ProviderLogo({ provider = '', size = 16 }: ProviderLogoProps): ReactNode {
  if (SharedProductMark) return <SharedProductMark name={provider || '?'} size={size} />
  return <ProviderMark provider={provider === 'x-ai' ? 'xai' : provider}
    size={typeof size === 'string' ? 'md' : size <= 14 ? 'xs' : size <= 20 ? 'sm' : 'md'}
    fallback={<span role="img" aria-label={provider || 'model'}>{(provider[0] || '?').toUpperCase()}</span>} />
}
