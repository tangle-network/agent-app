/**
 * The confirmation for a setting that costs money, reaches people, removes
 * something or acts outside the product. It states the consequence, any
 * from → to changes and an optional notice, can require the person to type a
 * name, and closes only when the write is confirmed: a refusal stays in the
 * dialog with the server's sentence, and any action that answers it, such as
 * View plans for a plan limit, so the person can act, try again or cancel.
 *
 * `ConfirmDialog` draws it; this adds the write and its outcome.
 */

import { Alert } from '@tangle-network/ui/primitives'
import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { useConfirmedMutation, type MutationOutcome } from '../web-react/async'
import { ConfirmDialog } from '../web-react/confirm-dialog'
import { settingFailure, type SettingFailure } from './setting-outcome'

/** One value the action changes, shown as `label: from → to`. */
export interface ConfirmChange {
  label: string
  from: ReactNode
  to: ReactNode
}

export interface ConfirmActionProps<T = unknown> {
  /** The control that opens the dialog, such as a `Button`. Leave it out and drive `open` from a menu item. */
  trigger?: ReactElement
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** A question naming the action: "Delete Fieldnote GTM?" */
  title: string
  /** What happens, in one or two sentences: cost, reach, what is removed and whether it can be undone. */
  consequence: ReactNode
  changes?: ConfirmChange[]
  /** A note the person should read before confirming, such as what else this allows. */
  notice?: ReactNode
  /** The verb on the confirming button: "Delete project", "Turn on". */
  confirmLabel: string
  cancelLabel?: string
  /** `danger` draws the confirming button destructive. */
  tone?: 'default' | 'danger'
  /** Fields the action needs, such as an address and a role. Drawn between the notice and `requireText`. */
  children?: ReactNode
  /** False keeps the confirming button unavailable, such as until a live check passes. */
  canConfirm?: boolean
  /** The text the person types before the action is available, such as the project name. */
  requireText?: string
  /** Performs the action. Only a confirmed outcome closes the dialog. */
  onConfirm: () => Promise<MutationOutcome<T>>
  /** Runs after a confirmed outcome, with its value: navigate away, refresh a list. */
  onConfirmed?: (value: T) => void
  /** The action shown after a refusal's sentence, such as a View plans link for `plan_limit`; null shows none. */
  refusalAction?: (failure: SettingFailure) => ReactNode
}

export function ConfirmAction<T = unknown>({
  trigger,
  open: openProp,
  onOpenChange,
  title,
  consequence,
  changes,
  notice,
  confirmLabel,
  cancelLabel,
  tone = 'default',
  children,
  canConfirm = true,
  requireText,
  onConfirm,
  onConfirmed,
  refusalAction,
}: ConfirmActionProps<T>) {
  const [innerOpen, setInnerOpen] = useState(false)
  const open = openProp ?? innerOpen

  const mutation = useConfirmedMutation<void, T>({ mutate: () => onConfirm(), concurrency: 'reject' })
  const failure = mutation.state.status === 'failed' ? settingFailure(mutation.state) : null
  const failureAction = failure && refusalAction?.(failure)
  const { reset } = mutation

  const setOpen = (next: boolean) => {
    setInnerOpen(next)
    onOpenChange?.(next)
  }

  useEffect(() => { if (open) reset() }, [open, reset])

  const confirm = async () => {
    const outcome = await mutation.run()
    if (!outcome.succeeded) return
    setOpen(false)
    onConfirmed?.(outcome.value)
  }

  const hasDetails = Boolean(changes?.length) || notice != null || children != null
  return (
    <ConfirmDialog
      open={open}
      trigger={trigger}
      onOpen={() => setOpen(true)}
      title={title}
      description={consequence}
      confirmLabel={confirmLabel}
      cancelLabel={cancelLabel}
      destructive={tone === 'danger'}
      confirmDisabled={!canConfirm}
      requireText={requireText}
      pending={mutation.state.status === 'pending'}
      error={failure && <>{failure.message}{failureAction != null && <>{' '}{failureAction}</>}</>}
      // These actions cost money, reach people or remove something: Enter starts one only from the typed confirmation.
      enterConfirms={false}
      onConfirm={() => void confirm()}
      onCancel={() => setOpen(false)}
    >
      {hasDetails && <>
        {changes && changes.length > 0 && (
          <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-lg border border-border px-4 py-3">
            {changes.map((change) => (
              <div key={change.label} className="contents">
                <dt className="text-muted-foreground">{change.label}</dt>
                <dd className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="text-muted-foreground">{change.from}</span>
                  <span aria-hidden="true" className="px-1.5 text-muted-foreground">→</span>
                  <span className="sr-only"> to </span>
                  <span className="font-medium text-foreground">{change.to}</span>
                </dd>
              </div>
            ))}
          </dl>
        )}
        {notice != null && <Alert tone="info">{notice}</Alert>}
        {children}
      </>}
    </ConfirmDialog>
  )
}
