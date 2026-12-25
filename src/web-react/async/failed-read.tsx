import { useEffect, useRef, type ReactElement, type ReactNode } from 'react'

import { Button } from '@tangle-network/ui/primitives'
import { cn } from '@tangle-network/ui/utils'

import { canRepairRead, readFailureReason, readRepairWait, type ReadFailure } from './read-failure'

export interface FailedReadProps {
  failure: ReadFailure
  /** What could not be read, as a sentence: "The reports could not be read." */
  children: ReactNode
  /** Reads again. Leave it out when nothing on the page can. */
  retry?: () => void
  /** Nothing else tries this read again, so the notice does, after growing waits. */
  repair?: boolean
  /** Tells apart two notices that repair the same address. */
  place?: string
  /** Runs instead of `retry` when the person presses Try again, for a product that counts presses. */
  onTryAgain?: () => void
  /** Replaces the plain-words reason. */
  reason?: ReactNode
  /** Said while the read is still being tried without anybody asking. */
  repairingLabel?: ReactNode
  /** What still works, beside Try again. */
  actions?: ReactNode
  className?: string
}

// The notice can be taken down and drawn again between tries, so the count lives outside it.
const tried = new Map<string, { tries: number; at: number }>()
const FORGET_MS = 5 * 60_000

/**
 * The one notice for a read that failed: what could not be read, why, what
 * happens next, and Try again. The rest of the page still works, so it is a
 * line in it and no alarm.
 */
export function FailedRead({
  failure,
  children,
  retry,
  repair = false,
  place = '',
  onTryAgain = retry,
  reason = readFailureReason(failure),
  repairingLabel = 'Still trying.',
  actions,
  className,
}: FailedReadProps): ReactElement {
  const again = useRef(retry)
  again.current = retry
  const { path, status, code, trying, retryAfterMs } = failure
  const key = place + ' ' + path

  useEffect(() => {
    if (!repair || trying) return
    const last = tried.get(key)
    const tries = last && Date.now() - last.at < FORGET_MS ? last.tries + 1 : 1
    const wait = readRepairWait({ path, status, code, retryAfterMs }, tries)
    if (wait === undefined) return
    const timer = setTimeout(() => {
      tried.set(key, { tries, at: Date.now() })
      again.current?.()
    }, wait)
    return () => clearTimeout(timer)
  }, [repair, trying, key, path, status, code, retryAfterMs])

  const repairing = !trying && (failure.nextAt !== undefined || (repair && canRepairRead(failure, (tried.get(key)?.tries ?? 0) + 1)))
  return (
    <div
      role="status"
      data-failed-read
      className={cn(
        'flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[var(--radius-md)] px-4 py-3 text-start',
        'bg-[var(--container-fill,hsl(var(--muted)/0.5))] text-[length:var(--font-size-base)] leading-normal',
        className,
      )}
    >
      <p className="m-0 min-w-0 flex-[1_1_16rem] text-pretty [overflow-wrap:anywhere]">
        {children} {reason}{repairing && <> {repairingLabel}</>}
      </p>
      {(trying || onTryAgain || actions) && (
        <span className="flex flex-wrap gap-2">
          {(trying || onTryAgain) && (
            <Button type="button" variant="outline" size="sm" disabled={trying} onClick={() => onTryAgain?.()}>
              {trying ? 'Trying…' : 'Try again'}
            </Button>
          )}
          {actions}
        </span>
      )}
    </div>
  )
}
