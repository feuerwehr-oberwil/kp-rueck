import { vi } from 'vitest'

/**
 * Renders the next components at `width` px: `innerWidth` and every width query of `matchMedia`
 * answer for it. jsdom's own viewport is fixed at 1024 px. Undone before the next test
 * (`restoreMocks`).
 */
export function setViewportWidth(width: number) {
  const matchMedia = window.matchMedia.bind(window)
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(width)
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
    const limit = /^\((max|min)-width: (\d+)px\)$/.exec(query)
    if (!limit) return matchMedia(query)
    const matches = limit[1] === 'max' ? width <= Number(limit[2]) : width >= Number(limit[2])
    return Object.defineProperty(matchMedia(query), 'matches', { value: matches })
  })
}
