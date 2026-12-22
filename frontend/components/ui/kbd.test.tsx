/**
 * A key cap shows Enter as ↵, never the word (Manuel, round 19, 27.11.2026: «Abbrechen Enter»
 * read like two words), and every ↵ is drawn larger than the cap's letters (owner, round 20).
 */
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Kbd } from './kbd'

describe('Kbd', () => {
  it('shows Enter as the large ↵ and keeps the name for screen readers', () => {
    const { container } = render(<Kbd>Enter</Kbd>)
    const glyph = container.querySelector('kbd [aria-hidden]')
    expect(glyph?.textContent).toBe('↵')
    expect(glyph?.className).toContain('text-[1.4em]')
    expect(screen.getByText('Enter').className).toContain('sr-only')
  })

  it('draws the ↵ of a chord the same way', () => {
    const { container } = render(<Kbd>Ctrl ↵</Kbd>)
    expect(container.querySelector('kbd')?.textContent).toBe('Ctrl ↵Enter')
    expect(container.querySelector('kbd [aria-hidden]')?.className).toContain('text-[1.4em]')
  })

  it('shows any other key as given', () => {
    const { container } = render(<Kbd>S</Kbd>)
    expect(container.querySelector('kbd')?.textContent).toBe('S')
  })
})
