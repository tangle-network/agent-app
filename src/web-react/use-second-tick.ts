import { useEffect, useState } from 'react'

/** Re-render once a second while `active`, so a live timer advances between events. */
export function useSecondTick(active: boolean): void {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [active])
}
