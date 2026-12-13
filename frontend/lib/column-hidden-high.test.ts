import { describe, expect, it } from 'vitest'

import { hiddenOutside, nextHidden } from './column-hidden-high'

const view = { top: 100, bottom: 700 }

describe('hiddenOutside', () => {
  it('counts a card as seen while its title row shows whole', () => {
    const titles = [
      { id: 'cut-at-top', top: 99, bottom: 123 },
      { id: 'first', top: 100, bottom: 124 },
      { id: 'just-in', top: 676, bottom: 700 },
      { id: 'cut-at-bottom', top: 677, bottom: 701 },
      { id: 'far-below', top: 1200, bottom: 1224 },
    ]
    expect(hiddenOutside(titles, view)).toEqual({ above: ['cut-at-top'], below: ['cut-at-bottom', 'far-below'] })
  })

  it('counts a title taller than the view once, as above', () => {
    expect(hiddenOutside([{ id: 'tall', top: 90, bottom: 710 }], view)).toEqual({ above: ['tall'], below: [] })
  })
})

describe('nextHidden', () => {
  const both = { above: ['a1', 'a2'], below: ['b1', 'b2'] }

  it('goes down first, to the nearest card below', () => {
    expect(nextHidden(both)).toEqual({ id: 'b1', direction: 'down' })
  })

  it('keeps going up once a jump went up', () => {
    expect(nextHidden(both, 'up')).toEqual({ id: 'a2', direction: 'up' })
  })

  it('passes over the cards jumps are still scrolling to', () => {
    expect(nextHidden(both, 'down', new Set(['b1']))).toEqual({ id: 'b2', direction: 'down' })
    expect(nextHidden(both, 'up', new Set(['a2']))).toEqual({ id: 'a1', direction: 'up' })
    expect(nextHidden({ above: [], below: ['b1', 'b2'] }, 'down', new Set(['b1', 'b2']))).toBeUndefined()
  })

  it('turns round when nothing is left that way', () => {
    expect(nextHidden({ above: ['a1', 'a2'], below: [] }, 'down')).toEqual({ id: 'a2', direction: 'up' })
    expect(nextHidden({ above: [], below: ['b1'] }, 'up')).toEqual({ id: 'b1', direction: 'down' })
    expect(nextHidden({ above: [], below: [] })).toBeUndefined()
  })
})
