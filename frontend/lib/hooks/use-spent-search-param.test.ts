import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useSpentSearchParam } from './use-spent-search-param'

describe('useSpentSearchParam', () => {
  afterEach(() => window.history.replaceState(null, '', '/'))

  it('takes the parameter off the URL and keeps the rest and the history entry', () => {
    window.history.replaceState({ kept: true }, '', '/login?lang=fr&from=site#top')
    const entries = window.history.length

    renderHook(() => useSpentSearchParam('lang'))

    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/login?from=site#top')
    expect(window.history.state).toEqual({ kept: true })
    expect(window.history.length).toBe(entries)
  })
})
