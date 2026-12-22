import { describe, expect, it, vi } from 'vitest'

import { scrollCardInColumn } from './use-board-selection'

/** A card of `height` px in a column body showing `view` px (jsdom lays nothing out). */
function cardIn(view: number, height: number) {
  const body = document.createElement('div')
  body.setAttribute('data-board-scroll', '')
  Object.defineProperty(body, 'clientHeight', { value: view })
  const card = document.createElement('div')
  Object.defineProperty(card, 'offsetHeight', { value: height })
  card.scrollIntoView = vi.fn()
  body.append(card)
  return card
}

describe('scrollCardInColumn', () => {
  it('centres a card that fits the column', () => {
    const card = cardIn(600, 160)
    scrollCardInColumn(card)
    expect(card.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'center' }))
  })

  it('lines a card taller than the column up at the top, so its title shows', () => {
    const card = cardIn(200, 400)
    scrollCardInColumn(card)
    expect(card.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }))
  })
})
