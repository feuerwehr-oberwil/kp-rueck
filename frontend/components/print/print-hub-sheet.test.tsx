import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import type { VehicleDrivers } from '@/lib/hooks/use-vehicle-drivers'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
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
const printed = vi.hoisted(() => ({
  drivers: undefined as VehicleDrivers | undefined,
  attendance: undefined as unknown[] | undefined,
  functions: undefined as Map<string, string> | undefined,
  vehicles: undefined as unknown[] | undefined,
}))
vi.mock('./print-view', () => ({
  PrintView: (props: { vehicles?: unknown[]; vehicleDrivers?: VehicleDrivers; attendance?: unknown[]; eventFunctions?: Map<string, string> }) => {
    printed.drivers = props.vehicleDrivers
    printed.attendance = props.attendance
    printed.functions = props.eventFunctions
    printed.vehicles = props.vehicles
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

  it('go with the people of the other Ereignis when the next load fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    api.getEventSpecialFunctions.mockResolvedValueOnce([
      { personnel_id: 'p-1', function_type: 'driver', vehicle_id: 'v-1', vehicle_name: 'TLF 1' },
    ])
    api.getEventCheckInList.mockResolvedValueOnce({ personnel: [{ id: 'p-1' }] })
    const sheet = () => (
      <PrintHubSheet open onOpenChange={vi.fn()} onThermoPrint={vi.fn()} isThermoPrinting={false} printerEnabled={false} />
    )
    const { rerender } = renderWithIntl(sheet())
    await waitFor(() => expect(printed.functions?.size).toBe(1))
    expect(printed.attendance).toHaveLength(1)

    api.getEventSpecialFunctions.mockRejectedValue(new Error('offline'))
    event.selectedEvent = { id: 'e-2', name: 'Übung' }
    rerender(sheet())
    await waitFor(() => expect(console.error).toHaveBeenCalled())
    expect(printed.functions?.size).toBe(0)
    expect(printed.attendance).toEqual([])
  })

  it('are none when the list loaded and names nobody', async () => {
    open()
    await waitFor(() => expect(printed.drivers).toEqual(new Map()))
  })
})

/** The A4 print still goes out with a list missing, so the sheet says which one. */
describe('the line about lists that did not load', () => {
  const sheet = (isOpen: boolean) => (
    <PrintHubSheet open={isOpen} onOpenChange={vi.fn()} onThermoPrint={vi.fn()} isThermoPrinting={false} printerEnabled={false} />
  )

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    api.getVehicles.mockResolvedValue([{ id: 'v-1', name: 'TLF 1' }])
    api.getEventSpecialFunctions.mockResolvedValue([])
    api.getEventCheckInList.mockResolvedValue({ personnel: [{ id: 'p-1' }] })
  })

  it('names vehicles and drivers, keeps the roll-call and goes with the next good load', async () => {
    api.getEventSpecialFunctions.mockRejectedValueOnce(new Error('offline'))
    const { rerender } = renderWithIntl(sheet(true))
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Fahrzeuge und Fahrer nicht geladen$/)
    expect(printed.attendance).toHaveLength(1)

    rerender(sheet(false))
    rerender(sheet(true))
    await waitFor(() => expect(printed.drivers).toEqual(new Map()))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('names the roll-call alone when only that is missing', async () => {
    api.getEventCheckInList.mockRejectedValue(new Error('offline'))
    renderWithIntl(sheet(true))
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Anwesenheit nicht geladen$/)
    expect(printed.drivers).toEqual(new Map())
  })

  it('prints no vehicle of an earlier opening when the next load fails', async () => {
    const { rerender } = renderWithIntl(sheet(true))
    await waitFor(() => expect(printed.vehicles).toHaveLength(1))
    rerender(sheet(false))
    api.getVehicles.mockRejectedValue(new Error('offline'))
    rerender(sheet(true))
    await screen.findByRole('alert')
    expect(printed.vehicles).toEqual([])
  })

  it('does not wait for a roll-call that hangs once the vehicles failed', async () => {
    let answer: (list: { personnel: { id: string }[] }) => void = () => {}
    api.getVehicles.mockRejectedValue(new Error('offline'))
    api.getEventCheckInList.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    renderWithIntl(sheet(true))
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Fahrzeuge, Fahrer und Anwesenheit nicht geladen$/)

    await act(async () => answer({ personnel: [{ id: 'p-1' }] }))
    expect(screen.getByRole('alert')).toHaveTextContent(/^Fahrzeuge und Fahrer nicht geladen$/)
    expect(printed.attendance).toHaveLength(1)
  })

  it('names all of them when nothing loaded', async () => {
    api.getVehicles.mockRejectedValue(new Error('offline'))
    api.getEventCheckInList.mockRejectedValue(new Error('offline'))
    renderWithIntl(sheet(true))
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Fahrzeuge, Fahrer und Anwesenheit nicht geladen$/)
  })
})
