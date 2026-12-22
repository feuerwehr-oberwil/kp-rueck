import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useHeldHeight } from './use-held-height'

function Box({ loading }: { loading: boolean }) {
  const held = useHeldHeight<HTMLDivElement>('kp-test-height', loading)
  return <div data-testid="box" ref={held.ref} style={held.style} />
}

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(420)
})
afterEach(() => vi.restoreAllMocks())

describe('useHeldHeight', () => {
  it('opens the box at the height it was last filled to, and lets go once it is filled', () => {
    const first = render(<Box loading />)
    expect(screen.getByTestId('box').style.height).toBe('')
    first.rerender(<Box loading={false} />)
    first.unmount()

    const next = render(<Box loading />)
    expect(screen.getByTestId('box').style.height).toBe('420px')
    next.rerender(<Box loading={false} />)
    expect(screen.getByTestId('box').style.height).toBe('')
  })
})
