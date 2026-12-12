import { useCallback, useMemo, useState } from "react"

/**
 * The crew and material picker's ticks, kept as the operator's explicit changes over the
 * LATEST assigned list – never as a copy of the list from when the picker opened.
 *
 * Two desks work the same Einsatz. A snapshot taken on open made «Fertig» undo the other
 * desk: whom it added meanwhile was released again, whom it released was assigned again
 * (Astra hunt 2026-12-12, kp-rueck-2). Here an id the operator did not touch follows the
 * board, and «Fertig» commits only `pending()`: the changes the board does not already show.
 *
 * `selected` is what the tiles show. `set` records a tick; a tick back to what the board
 * shows drops the change. `reset` on every open.
 */
export function useTickChanges(assigned: readonly string[]) {
  const [changes, setChanges] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const onBoard = useMemo(() => new Set(assigned), [assigned])

  const selected = useMemo(() => {
    const ticks = new Set(assigned)
    for (const [id, on] of changes) {
      if (on) ticks.add(id)
      else ticks.delete(id)
    }
    return ticks
  }, [assigned, changes])

  const set = (ids: readonly string[], on: boolean) =>
    setChanges((prev) => {
      const next = new Map(prev)
      for (const id of ids) {
        if (on === onBoard.has(id)) next.delete(id)
        else next.set(id, on)
      }
      return next
    })

  /** What «Fertig» still has to do: ids to assign and ids to release. */
  const pending = () => {
    const add: string[] = []
    const remove: string[] = []
    for (const [id, on] of changes) {
      if (on && !onBoard.has(id)) add.push(id)
      else if (!on && onBoard.has(id)) remove.push(id)
    }
    return { add, remove }
  }

  const reset = useCallback(() => setChanges(new Map()), [])

  return { selected, set, pending, reset }
}
