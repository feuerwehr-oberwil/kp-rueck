import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'

import { BoardEdgeChipBar } from '@/components/kanban/board-edge-chips'
import { renderWithIntl } from '@/test-utils/render-with-intl'

/** jsdom measures nothing: an element whose text matches `tooWide` reports that it overflows. */
function overflowWhen(tooWide: RegExp) {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return tooWide.test(this.textContent ?? '') ? 500 : 0
  })
}

const chips = () => {
  renderWithIntl(
    <BoardEdgeChipBar
      left={[]}
      right={['enroute', 'returning']}
      columns={[{ id: 'enroute' }, { id: 'returning' }]}
      operations={[]}
      onShow={vi.fn()}
      onPage={vi.fn()}
    />,
  )
  return screen.getAllByRole('button').map((chip) => chip.textContent)
}

describe('BoardEdgeChipBar', () => {
  afterEach(() => vi.restoreAllMocks())

  it('keeps a short column name when the full chips do not fit', () => {
    overflowWhen(/Anfahrt/)
    expect(chips()).toEqual(['Disponiert0', 'Rückfahrt0'])
  })

  it('drops the names only when the short ones do not fit either', () => {
    overflowWhen(/Disponiert/)
    expect(chips()).toEqual(['0', '0'])
    expect(screen.getByRole('button', { name: /Disponiert \/ Anfahrt/ })).toBeInTheDocument()
  })
})
