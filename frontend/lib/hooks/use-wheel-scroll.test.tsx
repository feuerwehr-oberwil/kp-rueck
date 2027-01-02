import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { useWheelScroll } from './use-wheel-scroll'

const ROW = 44
/** A looping minute wheel: 60 values, seven copies, the middle one from row 180. */
function Minutes({ index, onIndex }: { index: number; onIndex: (index: number) => void }) {
  const { ref, onScroll } = useWheelScroll({ index, count: 60, rowHeight: ROW, loop: true, onIndex })
  return <div ref={ref} data-testid="wheel" onScroll={onScroll} />
}

describe('useWheelScroll', () => {
  it('opens a looping wheel in the middle copy, also at 00: there is runway backwards', () => {
    const { getByTestId } = render(<Minutes index={0} onIndex={() => {}} />)
    expect(getByTestId('wheel').scrollTop).toBe(180 * ROW)
  })

  it('reports the row under the band with every scroll, before the strip rests', () => {
    const onIndex = vi.fn()
    const { getByTestId } = render(<Minutes index={0} onIndex={onIndex} />)
    const wheel = getByTestId('wheel')
    wheel.scrollTop = 185 * ROW
    fireEvent.scroll(wheel)
    expect(onIndex).toHaveBeenCalledWith(5)
  })

  it('rests in the middle copy after a wrap: 59 → 00 lands on the selected row', async () => {
    const onIndex = vi.fn()
    const { getByTestId } = render(<Minutes index={59} onIndex={onIndex} />)
    const wheel = getByTestId('wheel')
    wheel.scrollTop = 240 * ROW
    fireEvent.scroll(wheel)
    expect(onIndex).toHaveBeenCalledWith(0)
    await vi.waitFor(() => expect(wheel.scrollTop).toBe(180 * ROW))
  })
})
