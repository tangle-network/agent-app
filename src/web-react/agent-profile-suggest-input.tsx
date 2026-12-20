/** One editable combobox for local profile choices and asynchronous directories. */
import { useCallback, useEffect, useId, useRef, useState, type AriaAttributes, type ReactNode } from 'react'
import { Input } from '@tangle-network/sandbox-ui/primitives'
import { OVERLAY_SHADOW, PopoverSurface, POPOVER_OPTION_FOCUS, usePopover } from './controls'
import { noAutofill } from './agent-profile-form-kit'

export interface Suggestion {
  value: string
  label?: ReactNode
  detail?: ReactNode
}

function optionName({ label, value, detail }: Suggestion) {
  const title = label ?? value
  // Inline text can otherwise run together in the accessible name.
  if (typeof title === 'string' && typeof detail === 'string') return `${title} ${detail}`.trim()
}

export interface SuggestInputProps extends AriaAttributes {
  id: string
  name?: string
  value: string
  onChange: (value: string) => void
  /** Profile fields commit on Enter or blur. Other fields retain native form submission. */
  onCommit?: (value: string) => void
  /** Only user edits start a query. Dismissing or choosing a suggestion clears it. */
  onQueryChange?: (query: string | null) => void
  suggestions: readonly Suggestion[]
  /** Reserve Escape for a pending request without showing a loading menu. */
  pending?: boolean
  loading?: boolean
  emptyText?: string
  placeholder?: string
  disabled?: boolean
  required?: boolean
  minLength?: number
  maxLength?: number
  className?: string
  invalid?: boolean
  describedBy?: string
  attribution?: ReactNode
}

export function SuggestInput({ value, onChange, onCommit, onQueryChange, suggestions, loading = false,
  pending = false, emptyText, disabled = false, invalid, describedBy, attribution, ...input }: SuggestInputProps) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const composing = useRef(false)
  const committed = useRef(value)
  const listId = useId()
  const optionId = (index: number) => `${listId}-option-${index}`
  const showList = open && !disabled && (loading || suggestions.length > 0 || Boolean(emptyText && value.trim()))
  const listening = showList || (open && pending && !disabled)
  const changeOpen = useCallback((next: boolean, keepQuery = false) => {
    setOpen(next)
    setActive(-1)
    if (!next && !keepQuery) onQueryChange?.(null)
  }, [onQueryChange])
  const { containerRef, triggerRef, panelRef } = usePopover<HTMLInputElement>(listening, changeOpen)

  useEffect(() => { setActive(-1) }, [suggestions])
  useEffect(() => { if (disabled) changeOpen(false) }, [disabled, changeOpen])
  useEffect(() => {
    if (showList && active >= 0) document.getElementById(`${listId}-option-${active}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active, listId, showList])

  function commit(next: string) {
    changeOpen(false)
    if (next !== committed.current) {
      committed.current = next
      onCommit?.(next)
    }
  }
  function choose(index: number) {
    const suggestion = suggestions[index]
    if (!suggestion) return
    onChange(suggestion.value)
    committed.current = ''
    commit(suggestion.value)
  }

  return <div ref={containerRef} className="relative min-w-0" onBlur={event => {
    const next = event.relatedTarget as Node | null
    if (containerRef.current?.contains(next) || panelRef.current?.contains(next)) return
    commit(value.trim())
  }}>
    <Input {...input} ref={triggerRef} size="compact" value={value} disabled={disabled}
      role="combobox" aria-autocomplete="list" aria-expanded={showList} aria-controls={showList ? listId : undefined}
      aria-activedescendant={showList && active >= 0 ? optionId(active) : undefined}
      aria-invalid={invalid || input['aria-invalid']} aria-describedby={describedBy ?? input['aria-describedby']}
      {...noAutofill}
      onFocus={() => setOpen(true)}
      onCompositionStart={() => { composing.current = true; changeOpen(false) }}
      onCompositionEnd={event => {
        composing.current = false
        if (document.activeElement !== event.currentTarget) return
        changeOpen(true)
        onQueryChange?.(event.currentTarget.value)
      }}
      onChange={event => {
        const next = event.currentTarget.value
        onChange(next)
        if (composing.current || (event.nativeEvent as InputEvent).isComposing) return
        changeOpen(true)
        onQueryChange?.(next)
      }}
      onKeyDown={event => {
        if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          if (!suggestions.length) return
          event.preventDefault()
          setOpen(true)
          const step = event.key === 'ArrowDown' ? 1 : -1
          setActive(current => current < 0 ? (step > 0 ? 0 : suggestions.length - 1)
            : (current + step + suggestions.length) % suggestions.length)
        } else if (event.key === 'Enter') {
          if (showList && active >= 0) { event.preventDefault(); choose(active) }
          else {
            if (onCommit) event.preventDefault()
            commit(value.trim())
          }
        } else if (event.key === 'Escape' && listening) {
          event.preventDefault()
          event.stopPropagation()
          // Keep settled choices for arrow keys while this edit retains focus.
          // Escape still cancels an outstanding search. Blur and commit clear it.
          changeOpen(false, !pending && !loading && suggestions.length > 0)
        }
      }} />
    <PopoverSurface open={showList} triggerRef={triggerRef} panelRef={panelRef}
      matchTriggerWidth side="below" contentKey={suggestions}
      className={`flex max-h-72 w-0 flex-col rounded-xl border border-card-edge bg-popover p-1 text-foreground ${OVERLAY_SHADOW}`}>
      <div role="listbox" id={listId} aria-label={input['aria-label'] ?? 'Suggestions'} className="min-h-0 overflow-y-auto overscroll-contain">
        {loading && <div role="status" className="px-3 py-2 text-sm text-muted-foreground">Loading…</div>}
        {!loading && suggestions.length === 0 && emptyText && <div className="px-3 py-2 text-sm text-muted-foreground">{emptyText}</div>}
        {suggestions.map((suggestion, index) => <div key={optionId(index)} id={optionId(index)} role="option"
          aria-label={optionName(suggestion)} aria-selected={index === active}
          tabIndex={-1} onMouseEnter={onCommit ? () => setActive(index) : undefined}
          onMouseDown={event => event.preventDefault()}
          onClick={() => choose(index)}
          className={`flex min-h-9 cursor-pointer flex-col justify-center rounded-md px-3 py-1.5 text-sm hover:bg-accent
            pointer-coarse:min-h-11 ${POPOVER_OPTION_FOCUS} ${index === active ? 'bg-accent' : ''}`}>
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">{suggestion.label ?? suggestion.value}</span>
          {suggestion.detail && <span className="min-w-0 break-words text-sm text-muted-foreground [overflow-wrap:anywhere]">{suggestion.detail}</span>}
        </div>)}
      </div>
      {suggestions.length > 0 && attribution && <div className="shrink-0 border-t border-card-edge px-3 py-2 text-sm text-muted-foreground">{attribution}</div>}
    </PopoverSurface>
  </div>
}
