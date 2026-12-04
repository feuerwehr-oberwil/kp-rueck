import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ws = vi.hoisted(() => ({ forceDisconnect: vi.fn() }))
vi.mock('@/lib/websocket-client', () => ({ wsClient: ws }))

import { isTabReleased, reloadWhenSeen } from './tab-release'

const reload = vi.fn()
let visibility: DocumentVisibilityState
const show = (state: DocumentVisibilityState) => {
  visibility = state
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  reload.mockReset()
  ws.forceDisconnect.mockReset()
  vi.stubGlobal('location', { ...window.location, reload })
})

afterEach(() => vi.unstubAllGlobals())

// A release is for the life of the page, and this file is one page: only the second test
// releases, and the first asks nothing about that state – so their order does not matter.
describe('reloadWhenSeen – the demo was reset', () => {
  it('in front: the page loads again at once, and nothing is let go', () => {
    reloadWhenSeen()
    expect(reload).toHaveBeenCalledOnce()
    expect(ws.forceDisconnect).not.toHaveBeenCalled()
  })

  it('hidden: no page loads; the tab lets go, once, and loads the moment it is in front', () => {
    visibility = 'hidden'
    reloadWhenSeen() // the socket's demo_reset
    reloadWhenSeen() // and the banner's countdown, for the same reset
    expect(reload).not.toHaveBeenCalled()
    expect(isTabReleased()).toBe(true)
    expect(ws.forceDisconnect).toHaveBeenCalledOnce()

    show('visible')
    expect(reload).toHaveBeenCalledOnce()
  })
})
