/**
 * The one confirmation: a question, what happens, optional fields, and Cancel
 * beside the confirming button. `ConfirmDialog` is the controlled dialog,
 * `useConfirm` asks and awaits the answer, and `ConfirmAction` from
 * `@tangle-network/agent-app/settings-react` performs a write inside it and
 * keeps the server's refusal there.
 *
 * Wide screens get an `AlertDialog`; below 40rem it is a bottom `Sheet` with
 * full-width buttons, the confirming one first. It opens on its first field,
 * otherwise on Cancel, so Enter never confirms by accident, and focus goes
 * back to whatever opened it.
 */

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Input,
  Label,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@tangle-network/ui/primitives'
import { cn } from '@tangle-network/ui/utils'
import { CircleAlert } from 'lucide-react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react'

export interface ConfirmDialogProps {
  /** The caller closes the dialog by changing this; confirming does not. */
  open: boolean
  /** A question naming the action: "Delete Fieldnote GTM?" */
  title: string
  /** What happens, in one or two sentences. */
  description?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /** Styles the confirm button as a destructive action. */
  destructive?: boolean
  /** Keeps the confirm button unavailable, such as until a field is valid. */
  confirmDisabled?: boolean
  /** The text the person types before the action is available, such as the project name. */
  requireText?: string
  /** The action is running: the confirm button shows it and the dialog stays until it ends. */
  pending?: boolean
  /** Why the action was refused, under the fields. */
  error?: ReactNode
  /** Enter in one of the caller's one-line fields confirms. Default true. It always does in the `requireText` field. */
  enterConfirms?: boolean
  /** The control that opens the dialog, with `onOpen`. Leave both out and drive `open`. */
  trigger?: ReactElement
  onOpen?: () => void
  onConfirm: () => void
  onCancel: () => void
  /** Optional body (e.g. an input field for the create flow). */
  children?: ReactNode
  /** Classes for the dialog panel, such as a host's layer above its own overlays. */
  className?: string
}

const SUBMITTING_INPUTS = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number'])

const NARROW = '(max-width: 40rem)'

function subscribeNarrow(onChange: () => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => undefined
  const query = window.matchMedia(NARROW)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

function useNarrowViewport(): boolean {
  return useSyncExternalStore(
    subscribeNarrow,
    () => typeof window !== 'undefined' && Boolean(window.matchMedia?.(NARROW).matches),
    () => false,
  )
}

/** A menu's exit animation is 150ms; a menu still on the page after this is not closing. */
const MENU_EXIT_LIMIT_MS = 1000

/**
 * `open`, held back while the ⋯ menu that opened the dialog is still closing.
 * ui 11.40.0's `AlertDialog` and `DropdownMenu` run different copies of
 * Radix's dismissable layer, which do not see each other: a dialog that mounts
 * while the menu that opened it is still closing records the menu's pointer
 * lock as the page's own and puts it back when it closes, leaving the page
 * unclickable. Only the menus on the page when `open` turned true are waited
 * for, and for at most `MENU_EXIT_LIMIT_MS`, so a menu that stays open, or one
 * opened later, never keeps the dialog shut.
 */
function useOpenAfterMenus(open: boolean): boolean {
  const [clear, setClear] = useState(false)
  useEffect(() => {
    if (!open) {
      setClear(false)
      return
    }
    const closing = Array.from(document.querySelectorAll('[role="menu"]'))
    const deadline = performance.now() + MENU_EXIT_LIMIT_MS
    let frame = 0
    const wait = () => {
      if (closing.some((menu) => menu.isConnected) && performance.now() < deadline) frame = requestAnimationFrame(wait)
      else setClear(true)
    }
    wait()
    return () => cancelAnimationFrame(frame)
  }, [open])
  return open && clear
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  confirmDisabled = false,
  requireText,
  pending = false,
  error,
  enterConfirms = true,
  trigger,
  onOpen,
  onConfirm,
  onCancel,
  children,
  className,
}: ConfirmDialogProps): ReactElement {
  const shown = useOpenAfterMenus(open)
  const narrow = useNarrowViewport()
  const [typed, setTyped] = useState('')
  const bodyRef = useRef<HTMLDivElement>(null)
  const typedRef = useRef<HTMLInputElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const inputId = useId()
  const errorId = useId()

  useEffect(() => { if (open) setTyped('') }, [open])

  const ready = !confirmDisabled && !pending && (requireText === undefined || typed.trim() === requireText)
  const onOpenChange = (next: boolean) => {
    if (next) onOpen?.()
    // Closing while the action runs would hide its outcome.
    else if (!pending) onCancel()
  }

  const content = {
    // With no description, say so, rather than pointing at an element that is not there.
    ...(description == null && { 'aria-describedby': undefined }),
    // Focus moves a task later: a ⋯ menu that opened the dialog still holds focus in its own trap until it closes.
    onOpenAutoFocus: (event: Event) => {
      const opener = document.activeElement
      openerRef.current = opener instanceof HTMLElement && opener !== document.body ? opener : null
      event.preventDefault()
      setTimeout(() => {
        const target = bodyRef.current?.querySelector<HTMLElement>('input, textarea, [role="combobox"]') ?? cancelRef.current
        target?.focus()
      }, 0)
    },
    // Radix returns focus only to a trigger it owns, and most confirmations open from the caller's own control.
    onCloseAutoFocus: (event: Event) => {
      const opener = openerRef.current
      openerRef.current = null
      if (!opener?.isConnected) return
      event.preventDefault()
      opener.focus({ preventScroll: true })
    },
    onKeyDown: (event: KeyboardEvent) => {
      const { target } = event
      if (event.key !== 'Enter' || event.defaultPrevented || event.nativeEvent.isComposing) return
      if (!(target instanceof HTMLInputElement) || !SUBMITTING_INPUTS.has(target.type)) return
      if (!enterConfirms && target !== typedRef.current) return
      event.preventDefault()
      if (ready) onConfirm()
    },
  }

  const hasBody = (children != null && children !== false) || requireText !== undefined || error != null
  const body = hasBody && (
    <div ref={bodyRef} className="grid min-w-0 gap-4 text-sm">
      {children}
      {requireText !== undefined && (
        <div className="grid gap-2">
          <Label htmlFor={inputId}>Type <span className="font-semibold [overflow-wrap:anywhere]">{requireText}</span> to confirm</Label>
          <Input
            ref={typedRef}
            id={inputId}
            value={typed}
            autoComplete="off"
            spellCheck={false}
            aria-describedby={error != null ? errorId : undefined}
            onChange={(event) => setTyped(event.target.value)}
          />
        </div>
      )}
      {error != null && (
        <p id={errorId} role="alert" className="flex items-start gap-1.5 text-[var(--surface-danger-text)] [overflow-wrap:anywhere]">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0">{error}</span>
        </p>
      )}
    </div>
  )

  const confirmButton = (
    <Button
      type="button"
      variant={destructive ? 'destructive' : 'default'}
      loading={pending}
      disabled={!ready}
      onClick={onConfirm}
      data-confirm-action
    >
      {confirmLabel}
    </Button>
  )

  if (narrow) {
    return (
      <Sheet open={shown} onOpenChange={onOpenChange}>
        {trigger && <SheetTrigger asChild>{trigger}</SheetTrigger>}
        <SheetContent side="bottom" hideCloseButton {...content} className={cn('max-h-[90dvh] overflow-y-auto', className)}>
          <SheetHeader className="pb-0">
            <SheetTitle>{title}</SheetTitle>
            {description != null && <SheetDescription asChild><div>{description}</div></SheetDescription>}
          </SheetHeader>
          {body && <div className="px-4">{body}</div>}
          <SheetFooter className="pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]">
            {confirmButton}
            <Button ref={cancelRef} type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>{cancelLabel}</Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <AlertDialog open={shown} onOpenChange={onOpenChange}>
      {trigger && <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>}
      <AlertDialogContent {...content} className={className}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description != null && <AlertDialogDescription asChild><div>{description}</div></AlertDialogDescription>}
        </AlertDialogHeader>
        {body}
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancelRef} disabled={pending}>{cancelLabel}</AlertDialogCancel>
          {confirmButton}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export interface ConfirmOptions
  extends Pick<ConfirmDialogProps, 'title' | 'description' | 'confirmLabel' | 'cancelLabel' | 'destructive' | 'requireText'> {
  /** Answers no when the work that asked ends. */
  signal?: AbortSignal
}

/** Resolves true on confirm, and false on Cancel, Escape, an aborted `signal` or a newer question. */
export type Confirm = (options: ConfirmOptions) => Promise<boolean>

const ConfirmContext = createContext<Confirm | null>(null)

interface Question {
  id: number
  options: ConfirmOptions
  answer: (confirmed: boolean) => void
}

/** Draws the questions asked with `useConfirm` below it, one at a time. Mount it once, at the app's root. */
export function ConfirmProvider({ children }: { children: ReactNode }): ReactElement {
  const [question, setQuestion] = useState<Question | null>(null)
  const current = useRef<Question | null>(null)
  const nextId = useRef(0)

  const confirm = useCallback<Confirm>((options) => new Promise((resolve) => {
    current.current?.answer(false)
    const { signal } = options
    if (signal?.aborted) return resolve(false)
    const cancel = () => asked.answer(false)
    const asked: Question = {
      id: ++nextId.current,
      options,
      answer: (confirmed) => {
        if (current.current !== asked) return
        current.current = null
        signal?.removeEventListener('abort', cancel)
        setQuestion(null)
        resolve(confirmed)
      },
    }
    signal?.addEventListener('abort', cancel, { once: true })
    current.current = asked
    setQuestion(asked)
  }), [])

  useEffect(() => () => current.current?.answer(false), [])

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {question && (
        <ConfirmDialog key={question.id} open {...question.options} onConfirm={() => question.answer(true)} onCancel={() => question.answer(false)} />
      )}
    </ConfirmContext.Provider>
  )
}

/** Asks before acting: `if (!(await confirm({ title: 'Revoke key?', destructive: true }))) return`. */
export function useConfirm(): Confirm {
  const confirm = useContext(ConfirmContext)
  if (!confirm) throw new Error('useConfirm must be used inside <ConfirmProvider>')
  return confirm
}
