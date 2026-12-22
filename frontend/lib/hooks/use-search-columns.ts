import { useEffect } from 'react'
import { columns } from '@/lib/kanban-utils'
import type { Operation } from '@/lib/contexts/operations-context'

interface UseSearchColumnsInput {
  searchQuery: string
  /** The cards the search and the Abschnitt filter leave on the board. */
  hits: Operation[]
  /** The operator's saved folds. */
  isFolded: (columnId: string) => boolean
  /** The board's sideways scroller. */
  scroller: HTMLElement | null
}

/**
 * A search shows what it found: while it runs, a folded column with a hit stands open, and the
 * board scrolls to the first hit when none is in view. Derived only – the saved folds stay, so
 * the board is as before once the field is empty. A column the search holds open offers no fold.
 */
export function useSearchColumns({ searchQuery, hits, isFolded, scroller }: UseSearchColumnsInput) {
  const searching = searchQuery.trim() !== ''
  const hasHit = (columnId: string) => searching && hits.some((op) => op.status === columnId)
  const heldOpen = (columnId: string) => isFolded(columnId) && hasHit(columnId)

  const hitKey = columns.map((column) => column.id).filter(hasHit).join(' ')
  useEffect(() => {
    if (!scroller || hitKey === '') return
    const view = scroller.getBoundingClientRect()
    const found = hitKey.split(' ').flatMap((id) => scroller.querySelector(`[data-column="${id}"]`) ?? [])
    const inView = found.some((el) => {
      const box = el.getBoundingClientRect()
      return box.left < view.right - box.width / 2 && box.right > view.left + box.width / 2
    })
    if (!inView) found[0]?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' })
  }, [scroller, hitKey])

  return { isCollapsed: (columnId: string) => isFolded(columnId) && !heldOpen(columnId), heldOpen }
}
