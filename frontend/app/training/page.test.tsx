import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'

import type { Event } from '@/lib/types/incidents'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const live = vi.hoisted(
  (): Event => ({
    id: 'live',
    name: 'Sturm Ost',
    training_flag: false,
    created_at: new Date('2026-12-12T18:00:00Z'),
    updated_at: new Date('2026-12-12T18:00:00Z'),
    archived_at: null,
    archived_by: null,
    last_activity_at: new Date('2026-12-12T18:00:00Z'),
    active_until: new Date('2026-12-13T18:00:00Z'),
    incident_count: 3,
    alarm_count: 0,
    opened_by_alarm: false,
    start_panel_closed: false,
  }),
)
vi.mock('@/components/connection-notice', () => ({ ConnectionNotice: () => null }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/training' }))
vi.mock('@/lib/contexts/event-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contexts/event-context')>()),
  useEvent: () => ({ selectedEvent: live, isEventLoaded: true, setSelectedEvent: vi.fn() }),
}))
vi.mock('@/lib/api-client', () => ({ apiClient: { getEvents: async () => ({ events: [], total: 0 }) } }))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ isViewer: false }) }))
vi.mock('@/components/ui/use-mobile', () => ({ useIsMobile: () => false }))
// Chrome around the page – this test is about what /training shows on a real Ereignis.
vi.mock('@/components/protected-route', () => ({
  ProtectedRoute: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('@/components/page-navigation', () => ({ PageNavigation: () => null }))
vi.mock('@/components/mobile-bottom-navigation', () => ({ MobileBottomNavigation: () => null }))
vi.mock('@/components/mobile/phone-event-pill', () => ({ PhoneEventHead: () => null }))

import TrainingPage from './page'

describe('/training on a real Ereignis', () => {
  it('asks «Welche Übung?» instead of opening the Regie', () => {
    renderWithIntl(<TrainingPage />)
    expect(screen.getByRole('heading', { name: 'Welche Übung?' })).toBeInTheDocument()
    expect(screen.getByText(/«Sturm Ost» ist ein Einsatz/)).toBeInTheDocument()
  })
})
