import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import type { Operation } from '@/lib/contexts/operations-context'

/**
 * The vehicle row of the phone's incident sheet.
 *
 * Two facts the board and the wall have always shown, and the phone did not:
 *
 *  * «Zu Fuss». A crew that walked to the address rendered as «Keine Fahrzeuge
 *    zugewiesen» — not a missing detail but the opposite of the truth, on the
 *    one surface people read when they are not at the board.
 *
 *  * The driver-stay state, per vehicle: «bleibt vor Ort» / «kehrt zurück».
 *    Whether the driver is still with his vehicle decides whether it can be
 *    moved, and it changes without the incident changing. Written out in full
 *    here — this is a read-only surface, so it gets the sentence rather than
 *    the board's short form.
 *
 * The rerender cases exist because of the shape of the bug this file class
 * keeps producing: `mobile-incident-card.tsx` is memoised with a HAND-WRITTEN
 * comparator, and a field drawn but not compared renders stale forever (see
 * `mobile-pickup.test.tsx`, commit e1e561f0). The sheet is unmemoised today, so
 * these three pass trivially — they are here to fail the day somebody wraps it
 * in `memo` with a comparator that forgets `zuFuss` or a vehicle's `driverStay`.
 */

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/lib/api-client', () => ({ apiClient: {} }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/contexts/operations-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contexts/operations-context')>()),
  useOperations: () => ({ refreshOperations: vi.fn(), changeStatusToTop: vi.fn() }),
}))
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => ({ selectedEvent: null }) }))
vi.mock('@/lib/contexts/personnel-context', () => ({ usePersonnel: () => ({ personnel: [] }) }))
vi.mock('@/lib/hooks/use-incident-timeline', () => ({
  useIncidentTimeline: () => ({ events: [], isLoading: false, isFetching: false, failed: false, reload: vi.fn() }),
}))
vi.mock('@/lib/hooks/use-vehicle-drivers', () => ({ useVehicleDrivers: () => new Map() }))
vi.mock('@/lib/contexts/groups-context', () => ({ useGroups: () => ({ groups: [] }) }))
vi.mock('@/components/reko/reko-report-section', () => ({ default: () => null }))

import { MobileIncidentDetailSheet } from '@/components/mobile/mobile-incident-detail-sheet'
import { assignedVehicle, makeOperation } from "@/test-utils/operation-fixtures"

function operation(overrides: Partial<Operation> = {}): Operation {
  return makeOperation({
    id: 'incident-1',
    location: 'Hauptstrasse 1, 4104 Oberwil',
    incidentType: 'brandbekaempfung',
    dispatchTime: new Date('2026-08-09T10:00:00Z'),
    priority: 'low',
    status: 'active',
    coordinates: [47.1, 7.2],
    ...overrides,
  })
}

function sheet(op: Operation) {
  return (
    <MobileIncidentDetailSheet
      operation={op}
      open
      onOpenChange={vi.fn()}
      materials={[]}
      formatLocation={(a) => a}
    />
  )
}

const ON_FOOT = operation({ zuFuss: true })
const WITH_TLF = operation({
  vehicles: [assignedVehicle('TLF 1', { driverStay: false })],
})

describe('«Zu Fuss» in the phone detail sheet', () => {
  it('names the crew on foot instead of claiming no vehicles', () => {
    renderWithIntl(sheet(ON_FOOT))
    expect(screen.getByText('Zu Fuss')).toBeInTheDocument()
    expect(screen.queryByText('Keine Fahrzeuge zugewiesen')).not.toBeInTheDocument()
  })

  it('sits alongside a vehicle when the crew took both routes', () => {
    renderWithIntl(sheet(operation({ ...WITH_TLF, zuFuss: true })))
    expect(screen.getByText('Zu Fuss')).toBeInTheDocument()
    expect(screen.getByText(/TLF 1/)).toBeInTheDocument()
  })

  it('still reports an empty row when there is genuinely nothing', () => {
    renderWithIntl(sheet(operation()))
    expect(screen.getByText('Keine Fahrzeuge zugewiesen')).toBeInTheDocument()
  })

  it('appears when the board marks it on an already-open sheet', () => {
    const { rerender } = renderWithIntl(sheet(operation()))
    rerender(sheet(ON_FOOT))
    expect(screen.getByText('Zu Fuss')).toBeInTheDocument()
    expect(screen.queryByText('Keine Fahrzeuge zugewiesen')).not.toBeInTheDocument()
  })
})

describe('the driver-stay state in the phone detail sheet', () => {
  it('marks a driver who stays with his vehicle', () => {
    renderWithIntl(sheet(operation({ ...WITH_TLF, vehicles: [assignedVehicle('TLF 1', { driverStay: true })] })))
    expect(screen.getByText('bleibt vor Ort')).toBeInTheDocument()
  })

  it('marks a driver who takes the vehicle back', () => {
    renderWithIntl(sheet(WITH_TLF))
    expect(screen.getByText('kehrt zurück')).toBeInTheDocument()
  })

  it('says nothing when the assignment carries no answer', () => {
    renderWithIntl(sheet(operation({ vehicles: [assignedVehicle('TLF 1')] })))
    expect(screen.queryByText('bleibt vor Ort')).not.toBeInTheDocument()
    expect(screen.queryByText('kehrt zurück')).not.toBeInTheDocument()
  })

  it('follows the toggle on an already-open sheet', () => {
    const { rerender } = renderWithIntl(sheet(WITH_TLF))
    rerender(sheet(operation({ ...WITH_TLF, vehicles: [assignedVehicle('TLF 1', { driverStay: true })] })))
    expect(screen.getByText('bleibt vor Ort')).toBeInTheDocument()
    expect(screen.queryByText('kehrt zurück')).not.toBeInTheDocument()
  })

  it('is a state, never the board’s toggle button', () => {
    renderWithIntl(sheet(WITH_TLF))
    expect(screen.queryByRole('button', { name: /zurück|vor Ort/ })).not.toBeInTheDocument()
  })
})
