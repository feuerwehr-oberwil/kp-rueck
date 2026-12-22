import { act, fireEvent, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAlertAudio } from './use-alert-audio'

/** The hook with a stand-in `<audio>` whose first play() stays under way until `starts()`. */
function setup() {
  const { result } = renderHook(() => useAlertAudio())
  let starts = () => {}
  const audio = {
    volume: 1,
    currentTime: 0,
    pause: vi.fn(),
    play: vi.fn(() => Promise.resolve()).mockReturnValueOnce(new Promise<void>((resolve) => { starts = resolve })),
  }
  result.current.alertAudioRef.current = audio as unknown as HTMLAudioElement
  return { audio, starts: () => act(async () => starts()), ring: () => act(() => { result.current.ringAlert(); vi.runAllTimers() }) }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('useAlertAudio', () => {
  it('the first gesture unlocks the sound without letting it ring', async () => {
    const { audio, starts } = setup()
    fireEvent.pointerDown(window)
    await starts()
    expect(audio.pause).toHaveBeenCalledOnce()
  })

  it('an alert that comes while the first gesture still loads the file rings through', async () => {
    const { audio, starts, ring } = setup()
    fireEvent.pointerDown(window)
    ring()
    await starts()
    expect(audio.play).toHaveBeenCalledTimes(2)
    expect(audio.pause).not.toHaveBeenCalled()
  })

  it('an alert the browser refused rings with the first gesture', async () => {
    const { audio, starts, ring } = setup()
    audio.play.mockReset().mockRejectedValueOnce(new Error('NotAllowedError')).mockResolvedValue(undefined)
    ring()
    await starts() // the refusal is in, the next try waits
    fireEvent.pointerDown(window)
    await starts()
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(audio.play).toHaveBeenCalledTimes(2) // refused once, rung once
    expect(audio.pause).not.toHaveBeenCalled()
  })

  it('a second alert still rings with the first gesture after the first one has given up', async () => {
    const { audio, starts, ring } = setup()
    audio.play.mockReset().mockRejectedValue(new Error('NotAllowedError'))
    ring()
    await act(() => vi.advanceTimersByTimeAsync(4_900)) // the first one's last try is at 5 s
    ring()
    await act(() => vi.advanceTimersByTimeAsync(300))
    audio.play.mockResolvedValue(undefined)
    fireEvent.pointerDown(window)
    await starts()
    expect(audio.pause).not.toHaveBeenCalled()
  })
})
