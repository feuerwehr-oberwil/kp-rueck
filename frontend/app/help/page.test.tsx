import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const viewport = vi.hoisted(() => ({ mobile: true }))
vi.mock('@/components/ui/use-mobile', () => ({ useIsMobile: () => viewport.mobile }))
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => ({ selectedEvent: null }) }))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ isAuthenticated: false }) }))
vi.mock('@/components/mobile-bottom-navigation', () => ({ MobileBottomNavigation: () => null }))
vi.mock('@/components/connection-notice', () => ({ ConnectionNotice: () => null }))
vi.mock('@/components/version-label', () => ({ VersionLabel: () => null }))
vi.mock('@/components/clip-links', () => ({ HelpClipLink: () => null }))

import HelpPage from './page'

const TEXT = '# Hilfe\n\n## Suche\n\nMit Lupe.\n\n## Drucken\n\nDas Papier.\n'

describe('the help on a phone', () => {
  const scrolled = vi.fn()
  beforeEach(() => {
    viewport.mobile = true
    vi.stubGlobal('fetch', vi.fn(async () => new Response(TEXT)))
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    Element.prototype.scrollIntoView = scrolled
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    scrolled.mockClear()
  })

  it('keeps the chapters folded over the text, and goes to the picked one', async () => {
    renderWithIntl(<HelpPage />)
    const contents = await screen.findByRole('button', { name: 'Inhalt 2 Kapitel' })
    expect(screen.getByRole('heading', { name: 'Drucken' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Drucken' })).toBeNull()

    await userEvent.click(contents)
    await userEvent.click(screen.getByRole('button', { name: 'Drucken' }))
    expect(scrolled.mock.contexts[0]).toBe(screen.getByRole('heading', { name: 'Drucken' }))
    expect(screen.queryByRole('button', { name: 'Drucken' })).toBeNull()
  })

  it('shows the chapters a search finds, by their text too', async () => {
    renderWithIntl(<HelpPage />)
    await screen.findByRole('button', { name: 'Inhalt 2 Kapitel' })
    await userEvent.type(screen.getByRole('textbox', { name: 'Hilfe suchen …' }), 'papier')
    expect(screen.getByRole('button', { name: 'Drucken' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Suche' })).toBeNull()
  })
})
