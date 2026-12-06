import { describe, expect, it } from 'vitest'
import { revealScrollLeft } from './use-tab-strip-scroll'

// The panel's French strip: 391px wide, «Chronologie» at 320–407 in the 410px content.
describe('revealScrollLeft', () => {
  const view = { scrollLeft: 0, clientWidth: 391 }

  it('scrolls a tab cut at the right edge into view, clear of the fade', () => {
    expect(revealScrollLeft({ left: 320, right: 407 }, view, 24)).toBe(407 + 24 - 391)
  })

  it('scrolls back for a tab cut at the left edge', () => {
    expect(revealScrollLeft({ left: 3, right: 110 }, { scrollLeft: 40, clientWidth: 391 }, 24)).toBe(-21)
  })

  it('leaves the strip alone when the tab is already in view', () => {
    expect(revealScrollLeft({ left: 120, right: 230 }, { scrollLeft: 19, clientWidth: 391 }, 24)).toBe(19)
  })
})
