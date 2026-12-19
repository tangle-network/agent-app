/**
 * Provider and model-maker marks. The marks, and the aliases that name one
 * maker several ways (z-ai, moonshot/kimi, meta-llama, deepseek_ai), live in
 * one table: sandbox-ui's `ProviderMark`, so chat, Studio and every picker show
 * the same glyph. A provider with no bundled mark gets a neutral monogram drawn
 * from theme tokens.
 */

import type { ReactNode } from 'react'
import { ProviderMark } from '@tangle-network/sandbox-ui/dashboard'

export interface ProviderLogoProps {
  provider?: string
  size?: number
}

function Monogram({ name, size }: { name: string; size: number }) {
  // `style` rather than `fill` so the var() references resolve.
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" role="img" aria-label={name || 'model'}>
      <rect width="16" height="16" rx="4" style={{ fill: 'hsl(var(--secondary))' }} />
      <text x="8" y="11.6" textAnchor="middle" style={{ fill: 'hsl(var(--muted-foreground))' }} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
        {(name || '?').charAt(0).toUpperCase()}
      </text>
    </svg>
  )
}

/** The shared brand mark when one is bundled; a neutral monogram otherwise. */
export function ProviderLogo({ provider = '', size = 16 }: ProviderLogoProps): ReactNode {
  return (
    <ProviderMark
      // sandbox-ui 11.0 reads `xai` and `grok` but not the router's `x-ai`.
      provider={provider === 'x-ai' ? 'xai' : provider}
      size={size <= 14 ? 'xs' : size <= 20 ? 'sm' : 'md'}
      fallback={<Monogram name={provider} size={size} />}
    />
  )
}
