/**
 * A key cap shows Enter as its symbol, not the word (Manuel, round 19, 27.11.2026): «Abbrechen
 * Enter» read like two words.
 */
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Kbd } from './kbd'

describe('Kbd', () => {
  it('shows Enter as ↵ and keeps the name for screen readers', () => {
    const { container } = render(<Kbd>Enter</Kbd>)
    const cap = container.querySelector('kbd')
    expect(cap?.querySelector('[aria-hidden]')?.textContent).toBe('↵')
    expect(screen.getByText('Enter').className).toContain('sr-only')
  })

  it('shows any other key as given', () => {
    const { container } = render(<Kbd>S</Kbd>)
    expect(container.querySelector('kbd')?.textContent).toBe('S')
  })
})
