import { Dialog, DialogContent, DialogTitle } from '@tangle-network/ui/primitives'
import { useRef } from 'react'
import { SettingsLayout, type SettingsLayoutProps } from './settings-layout'

export interface SettingsDialogProps extends SettingsLayoutProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** A stable return target when the control that opened settings may unmount. */
  returnFocusTo?: () => HTMLElement | null
}

/** The routed settings page in a modal: full-screen on phones, bounded on desktop. */
export function SettingsDialog({ open, onOpenChange, returnFocusTo, ...layoutProps }: SettingsDialogProps) {
  const restoreFocus = useRef<HTMLElement | null>(null)
  const restoreScroll = useRef<{ left: number; top: number } | null>(null)
  const wasOpen = useRef(false)
  if (open && !wasOpen.current && typeof document !== 'undefined') {
    restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    restoreScroll.current = { left: window.scrollX, top: window.scrollY }
  }
  wasOpen.current = open
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        data-settings-dialog=""
        className="top-0 left-0 flex h-dvh max-h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 bg-background p-0 text-foreground sm:top-[50%] sm:left-[50%] sm:h-[min(54rem,calc(100dvh-4rem))] sm:max-h-[calc(100dvh-4rem)] sm:w-[calc(100vw-4rem)] sm:max-w-6xl sm:translate-x-[-50%] sm:translate-y-[-50%] sm:rounded-xl sm:border"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const target = returnFocusTo?.() ?? restoreFocus.current
          restoreFocus.current = null
          if (target?.isConnected) target.focus({ preventScroll: true })
          const scroll = restoreScroll.current
          restoreScroll.current = null
          if (scroll && (window.scrollX !== scroll.left || window.scrollY !== scroll.top)) {
            window.scrollTo({ left: scroll.left, top: scroll.top })
          }
        }}
      >
        <DialogTitle className="sr-only">{layoutProps.title}</DialogTitle>
        <div data-settings-dialog-scroll="" className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
          <SettingsLayout {...layoutProps} />
        </div>
      </DialogContent>
    </Dialog>
  )
}
