import { ArrowUpRight, Check, Copy } from 'lucide-react'
import { Button } from '@tangle-network/ui/primitives'
import { copyText } from '@tangle-network/ui/utils'
import { useEffect, useRef, useState } from 'react'

export interface AgentSetupBlockProps {
  productName: string
  /** Absolute URL of the product's `/agent-setup.md`. */
  setupUrl: string
  /** Short link text in compact settings. Defaults to the setup address. */
  linkLabel?: string
  /** The setup skill text. When given, the button copies it verbatim. */
  markdown?: string
  /** Product-specific authority/setup copy; keep it aligned with the served skill. */
  description?: string
  className?: string
}

/**
 * The "Hand this to your agent" block for a product's docs page.
 *
 * It copies the product's agent setup skill (from `agentSurfaceFiles`), or a
 * one-line instruction to fetch it when the text is not supplied. The skill is
 * the same file served at `/agent-setup.md`, so the page cannot drift from it.
 */
export function AgentSetupBlock({ productName, setupUrl, linkLabel, markdown, description, className }: AgentSetupBlockProps) {
  const [notice, setNotice] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const copiedResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mounted = useRef(true)
  const prompt = markdown ?? `Set up ${productName} for me. Fetch ${setupUrl} and follow every step in it.`

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (copiedResetTimer.current !== null) clearTimeout(copiedResetTimer.current)
    }
  }, [])

  async function copy() {
    const copiedPrompt = await copyText(prompt)
    if (!mounted.current) return
    if (copiedPrompt) {
      if (copiedResetTimer.current !== null) clearTimeout(copiedResetTimer.current)
      setCopied(true)
      setNotice('Copied. Paste it into your coding agent.')
      copiedResetTimer.current = setTimeout(() => {
        setCopied(false)
        copiedResetTimer.current = null
      }, 2000)
    } else {
      if (copiedResetTimer.current !== null) clearTimeout(copiedResetTimer.current)
      copiedResetTimer.current = null
      setCopied(false)
      setNotice(`Clipboard unavailable. Open ${setupUrl} and copy it from there.`)
    }
  }

  return (
    <section
      aria-labelledby="agent-setup-heading"
      className={`grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4 sm:p-5 ${className ?? ''}`.trim()}
    >
      <div className="grid min-w-0 gap-1">
        <h2 id="agent-setup-heading" className="font-medium text-foreground">Hand this to your agent</h2>
        <p className="text-sm text-muted-foreground">
          {description ?? `Give your coding agent the setup instructions for ${productName}. Review the access it requests before you approve it.`}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button type="button" variant="outline" onClick={copy}>
          {copied ? <Check aria-hidden size={16}/> : <Copy aria-hidden size={16}/>}
          {copied ? 'Copied' : 'Copy setup prompt'}
        </Button>
        <a href={setupUrl} title={setupUrl} className="inline-flex min-w-0 max-w-full items-center gap-1 text-sm font-medium text-foreground underline-offset-4 hover:underline">
          <span className="truncate">{linkLabel || setupUrl}</span><ArrowUpRight aria-hidden size={15} className="shrink-0"/>
        </a>
      </div>
      {notice ? (
        <p role="status" className="text-sm text-foreground">
          {notice}
        </p>
      ) : null}
    </section>
  )
}
