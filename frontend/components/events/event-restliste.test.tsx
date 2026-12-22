import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithIntl } from '@/test-utils/render-with-intl'
import type { ApiEventRestliste } from '@/lib/api/types/feld'

const getEventRestliste = vi.hoisted(() => vi.fn<(eventId: string) => Promise<ApiEventRestliste>>())
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  apiClient: { getEventRestliste },
}))
vi.mock('@/lib/hooks/use-print-job-toast', () => ({ usePrintJobToast: () => vi.fn() }))

import { EventRestliste } from '@/components/events/event-restliste'

const UNIT: ApiEventRestliste['material_on_site'][number] = {
  assignment_id: 'a-1',
  material_id: 'm-1',
  incident_id: 'i-1',
  incident_title: 'Wasser im Keller',
  number: 4,
  location_address: 'Hauptstrasse 8',
  location_display: null,
  name: 'Tauchpumpe 1',
  location: null,
  since: null,
  tracked: true,
}
const answer = (material: ApiEventRestliste['material_on_site']): ApiEventRestliste => ({
  event_id: 'evt-1',
  missing_rapport: [],
  material_on_site: material,
  open_pickups: [],
  open_incidents: [],
  attendees_present: 0,
  incident_total: 3,
  open_pendenzen: [],
  revision: 'r-0',
})
const show = (eventId = 'evt-1') => renderWithIntl(<EventRestliste eventId={eventId} onOpenIncident={vi.fn()} />)

beforeEach(() => localStorage.clear())

describe('EventRestliste – the room of the open points', () => {
  it('keeps the lines of the last visit open while they are read again', async () => {
    getEventRestliste.mockResolvedValue(answer([UNIT]))
    const first = show()
    await screen.findByText('1 Gerät noch vor Ort')
    first.unmount()

    getEventRestliste.mockReturnValue(new Promise(() => {}))
    const again = show()
    expect(screen.getByTestId('restliste-room').children).toHaveLength(1)
    again.unmount()

    // Another Ereignis has its own count, and nobody knows it yet.
    show('evt-2')
    expect(screen.queryByTestId('restliste-room')).toBeNull()
  })

  it('keeps the room when the read fails, and offers it again there', async () => {
    getEventRestliste.mockResolvedValue(answer([UNIT]))
    const first = show()
    await screen.findByText('1 Gerät noch vor Ort')
    first.unmount()

    getEventRestliste.mockRejectedValueOnce(new Error('500'))
    show()
    expect(await screen.findByRole('status')).toHaveTextContent('Restliste konnte nicht geladen werden')
    await userEvent.click(screen.getByRole('button', { name: 'Erneut laden' }))
    await screen.findByText('1 Gerät noch vor Ort')
  })

  it('keeps no room once nothing was open', async () => {
    getEventRestliste.mockResolvedValue(answer([UNIT]))
    const first = show()
    await screen.findByText('1 Gerät noch vor Ort')
    first.unmount()

    getEventRestliste.mockResolvedValue(answer([]))
    const cleared = show()
    await vi.waitFor(() => expect(screen.queryByTestId('restliste-room')).toBeNull())
    cleared.unmount()

    getEventRestliste.mockReturnValue(new Promise(() => {}))
    show()
    expect(screen.queryByTestId('restliste-room')).toBeNull()
  })
})
