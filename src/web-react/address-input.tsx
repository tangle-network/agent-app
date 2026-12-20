import { useCallback, useEffect, useRef, useState, type AriaAttributes, type ReactNode } from 'react'
import { useBrowserLayoutEffect } from './popover-surface'
import { SuggestInput } from './agent-profile-suggest-input'

/** The form stores value. Label and detail describe the choice while the list is open. */
export interface AddressSuggestion {
  value: string
  label?: string
  detail?: string
}

export interface AddressInputProps extends AriaAttributes {
  id: string
  name?: string
  value: string
  onChange(next: string): void
  /** Receives a trimmed, typed query after a short pause. Abort work when the signal fires. */
  lookup(query: string, signal: AbortSignal): Promise<readonly AddressSuggestion[]>
  /** Credit for the directory, displayed only while its suggestions are visible. */
  attribution?: ReactNode
  required?: boolean
  minLength?: number
  maxLength?: number
  disabled?: boolean
  className?: string
  placeholder?: string
}

const noResults: readonly AddressSuggestion[] = []

/**
 * An editable address, with optional suggestions as the person types.
 * The enclosing form owns validation and can always submit a manual address.
 * A saved value, a dictation result and a chosen address never initiate a lookup.
 */
export function AddressInput({ lookup, value, disabled, ...props }: AddressInputProps) {
  const [typed, setTyped] = useState<string | null>(null)
  const [matches, setMatches] = useState<readonly AddressSuggestion[] | null>(null)
  const latest = useRef(lookup)
  useEffect(() => { latest.current = lookup }, [lookup])

  const search = useCallback((next: string | null) => {
    setMatches(null)
    setTyped(next !== null && next.trim().length >= 3 ? next : null)
  }, [])

  // Only edit events set typed. A parent replacing the draft cancels the old
  // query without sending its replacement to the directory.
  const current = !disabled && typed !== null && typed === value
  useBrowserLayoutEffect(() => {
    if (!current || typed === null) { search(null); return }
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(async () => {
      try {
        const results = await latest.current(typed.trim(), signal)
        if (!signal.aborted) setMatches(results)
      } catch {
        // Lookup is optional. Keep manual entry usable when it is unavailable.
        if (!signal.aborted) setMatches(noResults)
      }
    }, 250)
    return () => { clearTimeout(timer); controller.abort() }
  }, [current, typed, search])

  return <SuggestInput {...props} value={value} disabled={disabled}
    onQueryChange={search} pending={current && matches === null} suggestions={current && matches ? matches : noResults} />
}
