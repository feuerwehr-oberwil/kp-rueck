import { describe, expect, it } from 'vitest'

import { TITLE_ROW_PX, hiddenOutside, nextHidden } from './column-hidden-high'

const view = { top: 100, bottom: 700 }

describe('hiddenOutside', () => {
  it('counts a card as seen while its title row shows', () => {
    const cards = [
      { id: 'cut-at-top', top: 99 },
      { id: 'first', top: 100 },
      { id: 'title-just-in', top: 700 - TITLE_ROW_PX },
      { id: 'title-cut', top: 701 - TITLE_ROW_PX },
      { id: 'far-below', top: 1200 },
    ]
    expect(hiddenOutside(cards, view)).toEqual({ above: ['cut-at-top'], below: ['title-cut', 'far-below'] })
  })
})

describe('nextHidden', () => {
  it('goes to the next card down, else the nearest card up', () => {
    expect(nextHidden({ above: ['a1', 'a2'], below: ['b1', 'b2'] })).toBe('b1')
    expect(nextHidden({ above: ['a1', 'a2'], below: [] })).toBe('a2')
    expect(nextHidden({ above: [], below: [] })).toBeUndefined()
  })
})
