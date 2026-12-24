import { useCallback, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Lock, Search } from 'lucide-react'
import { Input } from '@tangle-network/ui/primitives'
import { CheckGlyph } from './control-glyphs'
import { PopoverSurface, useBrowserLayoutEffect, usePopover } from './popover-surface'
import { fieldPickerTriggerClass, OVERLAY_SHADOW, pickerRootClass, PICKER_OPTION_DETAIL, PICKER_OPTION_LABEL, PickerTrigger, quietPickerTriggerClass, type PickerVariant } from './picker-presentation'

/** `description` is one muted line under the label, truncated with an ellipsis; the row's title carries the full text. */
export interface ChoiceOption { value: string; label: string; description?: string; icon?: ReactNode; /** A row that cannot be chosen; its description says why. */ disabled?: boolean }

export interface ChoicePickerProps {
  value: string
  onChange: (value: string) => void
  options: readonly ChoiceOption[]
  /** The trigger's text when `value` matches no option. */
  placeholder?: string
  fullWidth?: boolean
  /** Pin the control and say why; see the component notes. */
  lockReason?: string
  variant?: PickerVariant
  /** Disable the trigger; unlike `lockReason` it explains nothing. */
  disabled?: boolean
  id?: string
  title?: string
  'aria-label'?: string
  'aria-describedby'?: string
  /** Start in the menu after a navigation remount. This does not emit an open event. */
  defaultOpen?: boolean
  /** Restore focus to the trigger on mount. An open menu takes precedence. */
  autoFocus?: boolean
  /** User opens or dismisses the menu. The picker owns its open state. */
  onOpenChange?: (open: boolean) => void
}

// A separate trigger beside an existing label. Only this variant requires an explicit name.
type CaretChoicePickerProps = Omit<ChoicePickerProps, 'variant'> & { variant: 'caret'; 'aria-label': string }

export function ChoicePicker({ value, onChange, options, placeholder = '', fullWidth = false, lockReason, variant = 'chip', disabled = false,
  id, title, 'aria-label': ariaLabel, 'aria-describedby': ariaDescribedBy, defaultOpen, autoFocus, onOpenChange }: ChoicePickerProps | CaretChoicePickerProps) {
  const [requestedOpen, setRequestedOpen] = useState(false)
  const pendingFocus = useRef<'menu' | 'trigger' | null>(defaultOpen ? 'menu' : autoFocus ? 'trigger' : null)
  const [filter, setFilter] = useState('')
  const find = useRef<HTMLInputElement>(null)
  const searchable = options.length > 6
  // The first screen can end on a whole row. Count every option, including those below the fold.
  const available = searchable && !filter ? options.filter(option => !option.disabled).length : null
  const needle = searchable ? filter.trim().toLowerCase() : ''
  const visible = needle ? options.filter(o => [o.label, o.description].join(' ').toLowerCase().includes(needle)) : options
  const setOpen = useCallback((next: boolean) => {
    setRequestedOpen(next)
    if (!next) setFilter('')
    onOpenChange?.(next)
  }, [onOpenChange])
  const open = requestedOpen && !disabled
  const [hintOpen, setHintOpen] = useState(false)
  const { containerRef, triggerRef, panelRef, triggerProps } = usePopover(open, setOpen)
  const hintPanelRef = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const reasonId = useId()
  const locked = lockReason !== undefined
  const field = variant === 'field'
  const caret = variant === 'caret'
  const showHint = () => setHintOpen(true)
  const hideHint = () => setHintOpen(false)
  const selected = options.find((o) => o.value === value)
  const choices = useCallback(() => Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]:enabled') ?? []), [panelRef])
  const focusChoice = useCallback((direction: number) => {
    const rows = choices()
    const current = rows.find(row => row.getAttribute('aria-checked') === 'true')
    const target = current ?? rows.at(direction < 0 ? -1 : 0) ?? find.current ?? triggerRef.current
    target?.focus()
  }, [choices, triggerRef])
  // Open after the trigger mounts so PopoverSurface can find its modal owner and place the portal.
  // A destination restoring the menu must not ask its host to navigate again.
  useBrowserLayoutEffect(() => {
    if (!pendingFocus.current) return
    if (pendingFocus.current === 'menu' && !disabled && !locked) {
      if (!open) { setRequestedOpen(true); return }
      focusChoice(1)
    } else if (pendingFocus.current === 'trigger') triggerRef.current?.focus({ preventScroll: true })
    pendingFocus.current = null
  }, [disabled, locked, open, focusChoice, triggerRef])
  const choose = (next: string) => {
    triggerRef.current?.focus({ preventScroll: true })
    onChange(next)
    setOpen(false)
  }
  // A portaled menu is outside the form's tab order. Enter it after placement
  // and put Tab back on the trigger so the browser advances to the next field.
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (locked || disabled || event.altKey || event.metaKey || event.ctrlKey) return
    const { key } = event
    // usePopover reserves Escape during capture in a dialog. Clear this filter before dismissing the popup.
    if (open && key === 'Escape' && filter && event.target === find.current) {
      event.preventDefault()
      event.stopPropagation()
      setFilter('')
      return
    }
    if (event.defaultPrevented) return
    if (open && key === 'Tab') {
      triggerRef.current?.focus({ preventScroll: true })
      setOpen(false)
      return
    }
    const direction = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0
    if (!open) {
      if (!direction && key !== 'Enter' && key !== ' ') return
      event.preventDefault()
      setOpen(true)
      requestAnimationFrame(() => {
        if (document.activeElement !== triggerRef.current) return
        if (find.current && !direction) { find.current.focus(); return }
        focusChoice(direction)
      })
      return
    }
    if (event.target === find.current && !direction) {
      if (key === 'Enter' && !event.nativeEvent.isComposing) {
        event.preventDefault()
        const rows = choices()
        if (rows.length === 1) rows[0]?.click()
        else rows[0]?.focus()
      }
      return
    }
    if (!direction && key !== 'Home' && key !== 'End') return
    event.preventDefault()
    const rows = choices()
    const index = rows.findIndex(row => row === document.activeElement)
    if (index === 0 && direction < 0 && find.current) find.current.focus()
    else if (key === 'Home' || (direction > 0 && index < 0)) rows[0]?.focus()
    else if (key === 'End' || index < 0) rows.at(-1)?.focus()
    else rows[(index + direction + rows.length) % rows.length]?.focus()
  }
  return (
    <div ref={containerRef} className={pickerRootClass(fullWidth || field)} data-session-picker="choice" onKeyDown={navigate}>
      <PickerTrigger variant={caret ? 'quiet' : variant} icon={selected?.icon} trailing={locked ? <Lock aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : undefined}
        {...triggerProps}
        id={id}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup={locked ? undefined : caret ? 'menu' : true}
        aria-expanded={locked ? undefined : open}
        aria-controls={!locked && open ? (caret ? panelId + '-options' : panelId) : undefined}
        aria-disabled={locked || undefined}
        aria-describedby={[caret ? panelId + '-value' : undefined, locked ? reasonId : undefined, ariaDescribedBy].filter(Boolean).join(' ') || undefined}
        onClick={locked ? undefined : () => {
          if (caret && !open) pendingFocus.current = 'menu'
          setOpen(!open)
        }}
        onMouseEnter={locked ? showHint : undefined}
        onMouseLeave={locked ? hideHint : undefined}
        onFocus={locked ? showHint : undefined}
        onBlur={locked ? hideHint : undefined}
        title={title ?? (caret ? ariaLabel : undefined)}
        data-state={!locked && open ? 'open' : 'closed'}
        className={
          caret
            ? `${quietPickerTriggerClass({ interactive: !locked && !disabled })} min-h-[44px] w-[44px] justify-center disabled:opacity-50`
            : field
            ? fieldPickerTriggerClass({ interactive: !locked && !disabled })
            : variant === 'quiet'
            ? `${quietPickerTriggerClass({ interactive: !locked })} w-full justify-between`
            : `w-full ${locked ? 'cursor-default hover:bg-transparent' : ''}`
        }
      >
        {!caret && <span className={`flex min-w-0 items-center ${field ? 'flex-1 gap-2' : 'gap-1.5'}`}>
          {variant !== 'chip' && selected?.icon && <span aria-hidden className="inline-flex shrink-0">{selected.icon}</span>}
          <span title={selected?.label} className={`choice-value truncate ${value ? '' : 'text-muted-foreground'}`}>{selected?.label ?? placeholder}</span>
        </span>}
      </PickerTrigger>
      {caret && <span id={panelId + '-value'} className="sr-only">{selected?.label ?? (value || placeholder)}</span>}
      {locked && (
        <>
          <span id={reasonId} className="sr-only">
            {lockReason}
          </span>
          <PopoverSurface
            open={hintOpen}
            role="tooltip"
            triggerRef={triggerRef}
            panelRef={hintPanelRef}
            matchTriggerWidth={fullWidth || field}
            className={`max-w-[248px] rounded-lg border border-card-edge bg-popover px-2.5 py-1.5 text-sm leading-snug text-muted-foreground ${OVERLAY_SHADOW}`}
          >
            <span aria-hidden>{lockReason}</span>
          </PopoverSurface>
        </>
      )}
      <PopoverSurface
        open={!locked && open}
        id={panelId}
        contentKey={needle}
        triggerRef={triggerRef}
        panelRef={panelRef}
        matchTriggerWidth={!caret}
        side={field || caret ? 'below' : undefined}
        className={`flex ${searchable ? 'max-h-96' : 'max-h-80'} ${caret && !searchable ? 'min-w-[min(11rem,calc(100vw-2rem))]' : 'min-w-[min(15.5rem,calc(100vw-2rem))]'} max-w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-card-edge bg-popover p-1 ${OVERLAY_SHADOW}`}
      >
        {searchable && <div className="relative shrink-0 p-1">
          <Search aria-hidden className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"/>
          <Input ref={find} id={panelId + '-search'} type="text" autoComplete="off" value={filter} placeholder="Search" className="pl-9"
            aria-label={`Search ${ariaLabel ?? title ?? 'choices'}`} aria-controls={panelId + '-options'}
            aria-describedby={available === null ? undefined : panelId + '-availability'}
            onChange={event => setFilter(event.currentTarget.value)}/>
          {available !== null && <span id={panelId + '-availability'}
            className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
            {available === options.length ? `${available} options` : `${available} of ${options.length} available`}
          </span>}
        </div>}
        <div id={panelId + '-options'} role="menu" aria-label={ariaLabel ?? title} className="min-h-0 overflow-y-auto overscroll-contain">
          {visible.map((o, index) => (
            <button
              key={o.value}
              type="button" disabled={o.disabled}
              role="menuitemradio"
              aria-labelledby={panelId + '-label-' + index}
              aria-checked={o.value === value}
              title={o.description ? `${o.label}. ${o.description}` : o.label}
              onClick={() => choose(o.value)}
              className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition focus-visible:[outline-offset:-2px] disabled:cursor-not-allowed disabled:opacity-60 ${
                o.value === value ? 'bg-primary/10' : o.disabled ? '' : 'hover:bg-accent'
              }`}
            >
              {o.icon && <span className="grid size-6 shrink-0 place-items-center">{o.icon}</span>}
              <span id={panelId + '-label-' + index} className="min-w-0 flex-1">
                <span className={`block [overflow-wrap:anywhere] ${PICKER_OPTION_LABEL}`}>{o.label}</span>
                {o.description && <span className={`block [overflow-wrap:anywhere] ${PICKER_OPTION_DETAIL}`}>{o.description}</span>}
              </span>
              {o.value === value && <CheckGlyph className="h-3.5 w-3.5 shrink-0 text-primary" />}
            </button>
          ))}
        </div>
        {!visible.length && <p role="status" className="px-3 py-4 text-sm text-muted-foreground">No matches</p>}
      </PopoverSurface>
    </div>
  )
}
