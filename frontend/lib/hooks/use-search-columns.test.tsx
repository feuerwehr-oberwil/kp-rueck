import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { useState } from 'react'

import { useSearchColumns } from './use-search-columns'
import { columns } from '@/lib/kanban-utils'
import { makeOperation } from '@/test-utils/operation-fixtures'

const done = makeOperation({ id: 'done', status: 'complete' })
const active = makeOperation({ id: 'active', status: 'active' })
const isFolded = (id: string) => id === 'complete'

/** Every column is 300px wide and the board's view holds the first five of the seven. */
function Board({ query, hits }: { query: string; hits: (typeof done)[] }) {
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  const search = useSearchColumns({ searchQuery: query, hits, isFolded, scroller })
  return (
    <div ref={setScroller} data-width={1500}>
      {columns.map((column, i) => (
        <div
          key={column.id}
          data-column={column.id}
          data-left={i * 300}
          data-state={search.isCollapsed(column.id) ? 'folded' : 'open'}
          data-held={search.heldOpen(column.id)}
        />
      ))}
    </div>
  )
}

describe('useSearchColumns', () => {
  const scrollIntoView = vi.fn<(this: Element) => void>()
  beforeEach(() => {
    scrollIntoView.mockClear()
    Element.prototype.scrollIntoView = function () { scrollIntoView.call(this) }
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return new DOMRect(Number(this.getAttribute('data-left') ?? 0), 0, Number(this.getAttribute('data-width') ?? 300), 600)
    })
  })
  const column = (id: string) => document.querySelector<HTMLElement>(`[data-column="${id}"]`)

  it('opens the folded column with the hit, brings it into view, and folds it again after the search', () => {
    const { rerender } = render(<Board query="" hits={[done, active]} />)
    expect(column('complete')?.dataset.state).toBe('folded')
    expect(scrollIntoView).not.toHaveBeenCalled()

    rerender(<Board query="keller" hits={[done]} />)
    expect(column('complete')?.dataset).toMatchObject({ state: 'open', held: 'true' })
    expect(scrollIntoView.mock.contexts).toEqual([column('complete')])

    rerender(<Board query="" hits={[done, active]} />)
    expect(column('complete')?.dataset.state).toBe('folded')
  })

  it('does not move the board while a hit is already in view', () => {
    render(<Board query="weg" hits={[active, done]} />)
    expect(column('complete')?.dataset.state).toBe('open')
    expect(scrollIntoView).not.toHaveBeenCalled()
  })
})
