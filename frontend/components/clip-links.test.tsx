/**
 * The links to the clip site: a «Video: …» line under the help headings that have a clip, and
 * the «Videoanleitungen» row in the user menu. Hard rule (owner, 04.12.2026): with
 * `CLIPS_URL=off` the help page and the menu render exactly as they did without the links.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, screen, within } from '@testing-library/react'

import { renderWithIntl } from '@/test-utils/render-with-intl'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { DEFAULT_CLIPS_URL, setRuntimeClipsUrl } from '@/lib/help-clips'
import { HelpClipLink, VideoGuidesMenuItem } from './clip-links'

vi.mock('@/components/connection-notice', () => ({ ConnectionNotice: () => null }))
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => ({ selectedEvent: null }) }))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ isAuthenticated: false }) }))
vi.mock('@/components/ui/use-mobile', () => ({ useIsMobile: () => false }))
vi.mock('@/components/mobile-bottom-navigation', () => ({ MobileBottomNavigation: () => null }))

import HelpPage from '@/app/help/page'

const HELP_MD = readFileSync(resolve(__dirname, '../public/content/help/index.md'), 'utf8')

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(HELP_MD)))
  // The help page tracks the section in view; jsdom has no IntersectionObserver.
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setRuntimeClipsUrl(null)
})

const clipLinks = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLAnchorElement>('a[href^="https://lernen.kp-front.ch/"]')]

describe('HelpClipLink', () => {
  it('links a heading with a clip to that clip, in a new tab', () => {
    setRuntimeClipsUrl(DEFAULT_CLIPS_URL)
    renderWithIntl(<HelpClipLink headingId="aufträge-mehrere-stopps" />)
    const link = screen.getByRole('link', { name: 'Video: Wozu Aufträge · 1:11' })
    expect(link).toHaveAttribute('href', 'https://lernen.kp-front.ch/?app=rueck&clip=auftrage-ueberblick')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener')
  })

  it('renders nothing for a heading without a clip', () => {
    setRuntimeClipsUrl(DEFAULT_CLIPS_URL)
    const { container } = renderWithIntl(<HelpClipLink headingId="suche" />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('the help page', () => {
  it('puts the line right under its heading', async () => {
    setRuntimeClipsUrl(DEFAULT_CLIPS_URL)
    renderWithIntl(<HelpPage />)
    const heading = await screen.findByRole('heading', { level: 2, name: 'Aufträge (mehrere Stopps)' })
    const line = heading.nextElementSibling as HTMLElement
    expect(within(line).getByRole('link')).toHaveAttribute('href', expect.stringContaining('clip=auftrage-ueberblick'))
  })

  it('with CLIPS_URL=off renders as without the links – nothing else changes', async () => {
    setRuntimeClipsUrl(DEFAULT_CLIPS_URL)
    const on = renderWithIntl(<HelpPage />)
    await screen.findByRole('heading', { level: 2, name: 'Aufträge (mehrere Stopps)' })
    const lines = clipLinks(on.container)
    expect(lines.length).toBeGreaterThan(0)
    for (const a of lines) a.closest('p')?.remove()
    const withoutLines = on.container.innerHTML
    cleanup()

    setRuntimeClipsUrl(null)
    const off = renderWithIntl(<HelpPage />)
    await screen.findByRole('heading', { level: 2, name: 'Aufträge (mehrere Stopps)' })
    expect(clipLinks(off.container)).toEqual([])
    expect(off.container.innerHTML).toBe(withoutLines)
  })
})

describe('VideoGuidesMenuItem', () => {
  const renderMenu = () =>
    renderWithIntl(
      <DropdownMenu open>
        <DropdownMenuTrigger>menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <VideoGuidesMenuItem />
        </DropdownMenuContent>
      </DropdownMenu>,
    )

  it('opens the clip site on KP Rück in a new tab', () => {
    setRuntimeClipsUrl(DEFAULT_CLIPS_URL)
    renderMenu()
    const row = screen.getByRole('menuitem', { name: 'Videoanleitungen' })
    expect(row).toHaveAttribute('href', 'https://lernen.kp-front.ch/?app=rueck')
    expect(row).toHaveAttribute('target', '_blank')
  })

  it('is absent with CLIPS_URL=off', () => {
    setRuntimeClipsUrl(null)
    renderMenu()
    expect(screen.queryByRole('menuitem')).toBeNull()
  })
})
