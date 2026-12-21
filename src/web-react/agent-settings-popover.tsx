import { useEffect, useState, type ReactNode } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@tangle-network/ui/primitives'
import { PickerTrigger } from './picker-presentation'

export interface AgentSettingsPopoverProps {
  /** Accessible name of the trigger and its non-modal dialog. */
  label?: string
  /** Current profile or model, kept visible without opening the panel. */
  summary?: ReactNode
  children: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  disabled?: boolean
  className?: string
  panelClassName?: string
}

/** @deprecated Use AgentSessionControls for composer settings. Remove in 5.0.0. */
export function AgentSettingsPopover({
  label = 'Agent settings', summary, children, open: controlled, onOpenChange,
  disabled = false, className, panelClassName,
}: AgentSettingsPopoverProps) {
  const [localOpen, setLocalOpen] = useState(false)
  const open = controlled ?? localOpen
  useEffect(() => {
    if (disabled && open) { setLocalOpen(false); onOpenChange?.(false) }
  }, [disabled, open, onOpenChange])
  return <Popover open={!disabled && open} onOpenChange={next => { setLocalOpen(next); onOpenChange?.(next) }}>
    <PopoverTrigger asChild>
      <PickerTrigger aria-label={label} title={label} disabled={disabled} className={className}>{summary ?? label}</PickerTrigger>
    </PopoverTrigger>
    <PopoverContent align="end" collisionPadding={8} aria-label={label} className={panelClassName}>
      {children}
    </PopoverContent>
  </Popover>
}
