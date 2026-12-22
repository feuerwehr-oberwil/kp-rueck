import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import type { Operation } from '@/lib/contexts/operations-context'
import type { Person } from '@/lib/contexts/personnel-context'
import type { ApiIncidentTimelineEvent } from '@/lib/api-client'

const crew: Person = { id: 'p-1', name: 'Muster Hans', role: 'AdF', status: 'assigned', roleSortOrder: 0 }

vi.mock('@/lib/contexts/operations-context', () => ({
  useOperations: () => ({ refreshOperations: vi.fn() }),
}))
vi.mock('@/lib/contexts/personnel-context', () => ({
  usePersonnel: () => ({ personnel: [crew] }),
}))
// Loosely typed: the row does not read the answer, so a test can hold a save open with any promise.
const setIncidentFieldReport = vi.hoisted(() => vi.fn<(incidentId: string, update: object) => Promise<unknown>>())
vi.mock('@/lib/api-client', () => ({ apiClient: { setIncidentFieldReport } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

import { FieldMessageThread, FieldReportsRow } from '@/components/kanban/field-reports-row'
import { makeOperation } from '@/test-utils/operation-fixtures'

function operation(overrides: Partial<Operation> = {}): Operation {
  return makeOperation({
    id: 'incident-1',
    location: 'Hauptstrasse 1',
    dispatchTime: new Date('2026-08-09T20:00:00Z'),
    priority: 'low',
    status: 'active',
    coordinates: [47.1, 7.2],
    ...overrides,
  })
}

function message(timestamp: string, text: string, actor: string | null): ApiIncidentTimelineEvent {
  return {
    event_type: 'field_message',
    timestamp,
    message: text,
    actor_name: actor,
    source: actor ? 'feld' : 'kp',
  } as ApiIncidentTimelineEvent
}

describe('the KP side of the field reports (§18.19)', () => {
  it('offers Abholung as a control — and Angekommen / Einsatz beendet not at all', () => {
    // Status belongs to the columns. A second settable control for the same
    // fact is a second truth to keep in step.
    renderWithIntl(<FieldReportsRow operation={operation()} />)

    expect(screen.getByRole('switch', { name: 'Abholung nötig' })).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Angekommen' })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Einsatz beendet' })).not.toBeInTheDocument()
  })
})

describe('the Meldungen thread', () => {
  const thread = (op: Operation, events: ApiIncidentTimelineEvent[] | null) =>
    renderWithIntl(
      <FieldMessageThread operation={op} events={events} isLoading={false} failed={false} onRetry={vi.fn()} />,
    )

  it('carries the two reports as entries, in time order with the messages', () => {
    thread(
      operation({
        fieldArrivedAt: new Date('2026-08-09T21:14:00Z'),
        fieldArrivedBy: 'p-1',
        fieldCompleteReportedAt: new Date('2026-08-09T21:41:00Z'),
        fieldCompleteReportedBy: 'p-1',
      }),
      [message('2026-08-09T21:30:00Z', 'Keller leer, Pumpe läuft noch', 'Muster Hans')],
    )

    const entries = screen.getAllByRole('listitem')
    expect(entries).toHaveLength(3)
    expect(within(entries[0]).getByText('Angekommen')).toBeInTheDocument()
    expect(within(entries[1]).getByText('Keller leer, Pumpe läuft noch')).toBeInTheDocument()
    expect(within(entries[2]).getByText('Einsatz beendet')).toBeInTheDocument()
    // Attributed, like every other entry: a personnel FK means the crew tapped it.
    expect(within(entries[0]).getByText(/vom Feld, Muster Hans/)).toBeInTheDocument()
  })

  it('says "im KP erfasst" for a report with no crew behind it', () => {
    thread(
      operation({ fieldCompleteReportedAt: new Date('2026-08-09T21:41:00Z'), fieldCompleteReportedBy: null }),
      [],
    )

    const entry = screen.getByRole('listitem')
    expect(within(entry).getByText('Einsatz beendet')).toBeInTheDocument()
    expect(within(entry).getByText(/im KP erfasst/)).toBeInTheDocument()
  })

  it('says "automatisch (GPS)" for an arrival the automation inferred (§18.24)', () => {
    // Neither the crew nor the KP. "im KP erfasst" here would name an operator
    // who did nothing, which is exactly the attribution decision 28 forbids.
    thread(
      operation({
        fieldArrivedAt: new Date('2026-08-09T21:14:00Z'),
        fieldArrivedBy: null,
        fieldArrivedByAutomation: true,
      }),
      [],
    )

    const entry = screen.getByRole('listitem')
    expect(within(entry).getByText('Angekommen')).toBeInTheDocument()
    expect(within(entry).getByText(/automatisch \(GPS\)/)).toBeInTheDocument()
    expect(within(entry).queryByText(/im KP erfasst/)).not.toBeInTheDocument()
  })

  it('is empty only when nothing was reported and nothing was said', () => {
    thread(operation(), [])
    expect(screen.getByText('Noch keine Meldungen.')).toBeInTheDocument()
  })
})

describe('the whole labelled row toggles (§P2.9)', () => {
  it('turns the pickup on from a click on its label, not only on the switch', async () => {
    const { apiClient } = await import('@/lib/api-client')
    renderWithIntl(<FieldReportsRow operation={operation()} only={['pickup']} />)

    fireEvent.click(screen.getByRole('button', { name: /Abholung nötig/ }))
    expect(apiClient.setIncidentFieldReport).toHaveBeenCalledWith('incident-1', {
      pickup_needed: true,
      pickup_note: null,
    })
  })

  it('names a vehicle on site next to the pickup switch, and still lets the KP turn it on', async () => {
    const { apiClient } = await import('@/lib/api-client')
    vi.mocked(apiClient.setIncidentFieldReport).mockClear()
    const vehicles = [{ vehicleId: 'v-1', assignmentId: 'a-1', name: 'TLF 1', callsign: null, driverStay: true }]
    renderWithIntl(<FieldReportsRow operation={operation({ vehicles })} only={['pickup']} />)

    expect(screen.getByText('TLF 1 steht vor Ort')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('switch', { name: 'Abholung nötig' }))
    expect(apiClient.setIncidentFieldReport).toHaveBeenCalledWith('incident-1', {
      pickup_needed: true,
      pickup_note: null,
    })
  })

  it('flags an open pickup while the pill says a vehicle stays on site', () => {
    const vehicles = [{ vehicleId: 'v-1', assignmentId: 'a-1', name: 'TLF 1', callsign: null, driverStay: true }]
    renderWithIntl(
      <FieldReportsRow
        operation={operation({ vehicles, pickupNeeded: true, pickupRequestedAt: new Date('2026-11-23T20:00:00Z') })}
        only={['pickup']}
      />,
    )

    expect(screen.getByText(/trotz TLF 1 vor Ort – prüfen/)).toBeInTheDocument()
  })

  it('does nothing for a viewer', async () => {
    const { apiClient } = await import('@/lib/api-client')
    vi.mocked(apiClient.setIncidentFieldReport).mockClear()
    renderWithIntl(<FieldReportsRow operation={operation()} canEdit={false} only={['pickup']} />)

    fireEvent.click(screen.getByRole('button', { name: /Abholung nötig/ }))
    expect(apiClient.setIncidentFieldReport).not.toHaveBeenCalled()
  })
})

describe('the time of a Funkmeldung', () => {
  it('keeps typed digits in a draft and saves once, on Enter or blur', async () => {
    const { apiClient } = await import('@/lib/api-client')
    vi.mocked(apiClient.setIncidentFieldReport).mockClear()
    renderWithIntl(
      <FieldReportsRow
        operation={operation({ pickupNeeded: true, pickupRequestedAt: new Date(2026, 7, 9, 8, 13) })}
        only={['pickup']}
      />,
    )
    const time = screen.getByLabelText('Zeit für «Abholung nötig»')

    // «0915» as the browser reports it: a change per digit, the first one a wrong time.
    for (const value of ['00:13', '09:13', '09:01', '09:15']) fireEvent.change(time, { target: { value } })
    expect(apiClient.setIncidentFieldReport).not.toHaveBeenCalled()
    expect(time).toHaveValue('09:15')

    fireEvent.keyDown(time, { key: 'Enter' })
    fireEvent.blur(time)
    // Still usable while the save runs: a disabled field would hand the keys to the detail.
    expect(time).toBeEnabled()
    await act(async () => {})
    expect(apiClient.setIncidentFieldReport).toHaveBeenCalledTimes(1)
    // The time alone – not the note, which is this mount's copy.
    expect(apiClient.setIncidentFieldReport).toHaveBeenCalledWith('incident-1', {
      pickup_requested_at: new Date(2026, 7, 9, 9, 15).toISOString(),
    })
  })

  it('sends a correction typed during a save after it, read against the time that save wrote', async () => {
    const first = Promise.withResolvers<void>()
    setIncidentFieldReport.mockClear()
    setIncidentFieldReport.mockReturnValueOnce(first.promise)
    renderWithIntl(
      <FieldReportsRow
        operation={operation({ pickupNeeded: true, pickupRequestedAt: new Date(2026, 7, 9, 17, 0) })}
        only={['pickup']}
      />,
    )
    const time = screen.getByLabelText('Zeit für «Abholung nötig»')
    const enter = (value: string) => {
      fireEvent.change(time, { target: { value } })
      fireEvent.keyDown(time, { key: 'Enter' })
    }

    // 17:00 → 04:00 is the next morning. The row still says 17:00 while that save runs.
    enter('04:00')
    enter('06:00')
    await act(async () => {})
    expect(setIncidentFieldReport.mock.calls).toEqual([
      ['incident-1', { pickup_requested_at: new Date(2026, 7, 10, 4, 0).toISOString() }],
    ])

    first.resolve()
    // 06:00 of that morning – read against the row's 17:00 it would be the morning before.
    await waitFor(() =>
      expect(setIncidentFieldReport).toHaveBeenLastCalledWith('incident-1', {
        pickup_requested_at: new Date(2026, 7, 10, 6, 0).toISOString(),
      }),
    )
    expect(setIncidentFieldReport).toHaveBeenCalledTimes(2)
  })
})
