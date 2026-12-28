import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import type { VehicleDrivers } from '@/lib/hooks/use-vehicle-drivers'

const api = vi.hoisted(() => ({
  getVehicles: vi.fn(),
  getEventSpecialFunctions: vi.fn(),
  getEventCheckInList: vi.fn(),
}))
vi.mock('@/lib/api-client', () => ({ apiClient: api }))
vi.mock('@/lib/contexts/operations-context', () => ({
  useOperations: () => ({ operations: [], personnel: [], materialOnSite: [] }),
}))
vi.mock('@/lib/contexts/materials-context', () => ({ useMaterials: () => ({ materials: [] }) }))
vi.mock('@/lib/contexts/groups-context', () => ({ useGroups: () => ({ groups: [] }) }))
const event = vi.hoisted(() => ({ selectedEvent: { id: 'e-1', name: 'Unwetter' } }))
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => event }))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ isEditor: true }) }))
const printed = vi.hoisted(() => ({ drivers: undefined as VehicleDrivers | undefined }))
vi.mock('./print-view', () => ({
  PrintView: (props: { vehicleDrivers?: VehicleDrivers }) => {
    printed.drivers = props.vehicleDrivers
    return null
  },
}))

import { PrintHubSheet } from './print-hub-sheet'

const open = () =>
  renderWithIntl(
    <PrintHubSheet open onOpenChange={vi.fn()} onThermoPrint={vi.fn()} isThermoPrinting={false} printerEnabled={false} />,
  )

/** The sheet prints «ohne Fahrer» for a vehicle that a KNOWN driver list does not name. */
describe('the drivers on the printed board', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.getVehicles.mockResolvedValue([{ id: 'v-1', name: 'TLF 1' }])
    api.getEventSpecialFunctions.mockResolvedValue([])
    api.getEventCheckInList.mockResolvedValue({ personnel: [] })
  })

  it('are unknown, not none, when the list did not load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    api.getEventSpecialFunctions.mockRejectedValue(new Error('offline'))
    open()

    await waitFor(() => expect(console.error).toHaveBeenCalled())
    expect(screen.getByText('Wähle, wie die Lage auf Papier kommt.')).toBeInTheDocument()
    expect(printed.drivers).toBeUndefined()
  })

  it('stay unknown when the answer of an earlier opening lands after a failed one', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let answer: (rows: never[]) => void = () => {}
    api.getEventSpecialFunctions
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockRejectedValue(new Error('offline'))
    const sheet = (isOpen: boolean) => (
      <PrintHubSheet open={isOpen} onOpenChange={vi.fn()} onThermoPrint={vi.fn()} isThermoPrinting={false} printerEnabled={false} />
    )
    const { rerender } = renderWithIntl(sheet(true))
    rerender(sheet(false))
    rerender(sheet(true))
    await waitFor(() => expect(console.error).toHaveBeenCalled())

    await act(async () => answer([]))
    expect(printed.drivers).toBeUndefined()
  })

  it('are none when the list loaded and names nobody', async () => {
    open()
    await waitFor(() => expect(printed.drivers).toEqual(new Map()))
  })
})
