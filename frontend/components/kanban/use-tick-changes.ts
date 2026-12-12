import { useCallback, useMemo, useRef, useState } from "react"

/**
 * The crew and material picker's ticks, kept as the operator's explicit changes over the
 * LATEST assigned list – never as a copy of the list from when the picker opened.
 *
 * Two desks work the same Einsatz. A snapshot taken on open made «Fertig» undo the other
 * desk: whom it added meanwhile was released again, whom it released was assigned again
 * (Astra hunt 2026-12-12, kp-rueck-2). Here an id the operator did not touch follows the
 * board, and «Fertig» commits only `pending()`: the changes the board does not already show.
 *
 * `selected` is what the tiles show. `set` records a tick and keeps it, also when the board
 * already shows it (a confirmed move stays the operator's, should the other desk reverse it).
 * Only a plain tick that undoes the operator's own change back to the board drops it, so the
 * board leads again – never one `confirmed` in a dialog («Verschieben», a special function):
 * that one is the operator's decision even if the other desk meanwhile made the board agree.
 * `set` compares with the board at the moment it runs, not at the render that made the
 * handler: a confirm dialog can resolve after the other desk changed it.
 * `reset` on every open.
 */
export function useTickChanges(assigned: readonly string[]) {
  const [changes, setChanges] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const onBoard = useMemo(() => new Set(assigned), [assigned])
  // The latest board for `set`, which a confirm dialog may call from an older render.
  const latestBoard = useRef(onBoard)
  latestBoard.current = onBoard

  const selected = useMemo(() => {
    const ticks = new Set(assigned)
    for (const [id, on] of changes) {
      if (on) ticks.add(id)
      else ticks.delete(id)
    }
    return ticks
  }, [assigned, changes])

  const set = (ids: readonly string[], on: boolean, { confirmed = false } = {}) => {
    const board = latestBoard.current
    setChanges((prev) => {
      const next = new Map(prev)
      for (const id of ids) {
        const undo = !confirmed && next.has(id) && next.get(id) !== on
        if (undo && on === board.has(id)) next.delete(id)
        else next.set(id, on)
      }
      return next
    })
  }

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
