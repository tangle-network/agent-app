/**
 * The plain confirmation: a question, an optional body such as a file-path
 * field, and Cancel beside the confirming button. Brand's `AlertDialog` draws
 * it and owns the backdrop, focus containment and Escape.
 *
 * Focus goes back to whatever opened it. Brand's dialog returns focus only to
 * a trigger it owns, and these confirmations open from the caller's own
 * control (a Delete button in Studio's viewer, a vault toolbar button), so the
 * dialog remembers that control itself.
 *
 * It opens on its first field, otherwise on Cancel, so Enter never confirms a
 * destructive action by accident. Enter in a one-line text field confirms.
 * A confirmation that performs a write and keeps the server's refusal in the
 * dialog is `ConfirmAction` from `@tangle-network/agent-app/settings-react`.
 */

import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@tangle-network/ui/primitives'

export interface ConfirmDialogProps {
  open: boolean
  title: string
  description?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /** Styles the confirm button as a destructive action. */
  destructive?: boolean
  /** Disables the confirm button (e.g. while the action is in flight). */
  confirmDisabled?: boolean
  onConfirm: () => void
  onCancel: () => void
  /** Optional body (e.g. an input field for the create flow). */
  children?: ReactNode
  /** Classes for the dialog panel, such as a host's layer above its own overlays. */
  className?: string
}

const SUBMITTING_INPUTS = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number'])

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
  children,
  className,
}: ConfirmDialogProps) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target
    if (
      event.key === 'Enter'
      && !event.defaultPrevented
      && !event.nativeEvent.isComposing
      && !confirmDisabled
      && target instanceof HTMLInputElement
      && SUBMITTING_INPUTS.has(target.type)
    ) {
      event.preventDefault()
      onConfirm()
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next) onCancel() }}>
      <AlertDialogContent
        // `sm:` keeps Brand's phone width (the screen less a 1rem margin each side).
        className={['sm:max-w-md', className].filter(Boolean).join(' ')}
        // With no description, say so, rather than pointing at an element that is not there.
        {...(description == null ? { 'aria-describedby': undefined } : {})}
        onOpenAutoFocus={(event) => {
          // Runs before focus moves in, so the focused element is still the control that opened it.
          const opener = document.activeElement
          openerRef.current = opener instanceof HTMLElement && opener !== document.body ? opener : null
          const field = bodyRef.current?.querySelector<HTMLElement>('input, textarea')
          if (!field) return
          event.preventDefault()
          field.focus()
        }}
        onCloseAutoFocus={(event) => {
          const opener = openerRef.current
          openerRef.current = null
          if (!opener?.isConnected) return
          event.preventDefault()
          opener.focus({ preventScroll: true })
        }}
        onKeyDown={onKeyDown}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description != null && <AlertDialogDescription>{description}</AlertDialogDescription>}
        </AlertDialogHeader>
        {children != null && <div ref={bodyRef}>{children}</div>}
        <AlertDialogFooter>
          <AlertDialogCancel>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction
            tone={destructive ? 'destructive' : 'default'}
            disabled={confirmDisabled}
            // The caller closes the dialog by changing `open`; the click only confirms.
            onClick={(event) => { event.preventDefault(); onConfirm() }}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
