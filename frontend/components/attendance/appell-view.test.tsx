import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ApiCheckInResponse, ApiPersonnelListItem } from '@/lib/api-client'
import { ApiError } from '@/lib/api/types'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const START = '2027-01-01T17:26:00.000Z'
const NOW = '2027-01-01T20:00:00.000Z'

const api = vi.hoisted(() => ({
  getEventCheckInList: vi.fn(),
  checkInPersonnelForEvent: vi.fn(),
  checkOutPersonnelForEvent: vi.fn(),
  correctAttendanceTimes: vi.fn(),
  correctAttendanceTimesOfMany: vi.fn(),
  setAttendancePlan: vi.fn(),
  checkOutAllPersonnel: vi.fn(),
  createPersonnel: vi.fn(),
  getEventDiveraResponses: vi.fn(),
}))
vi.mock('@/lib/api-client', async () => ({ ApiError: (await import('@/lib/api/types')).ApiError, apiClient: api }))
vi.mock('@/lib/websocket-client', () => ({
  wsClient: { on: () => () => {}, getStatus: () => 'connected', onStatusChange: () => () => {} },
}))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn() }))
vi.mock('sonner', () => ({ toast }))
// The board: person 3 is crew of Einsatz 12.
vi.mock('@/lib/contexts/operations-context', () => ({
  useOperations: () => board,
}))
const board = vi.hoisted(() => ({
  personnel: [],
  refreshOperations: async () => true,
  operations: [
    {
      id: 'op-12', number: 12, location: 'Ringstrasse 4', locationDisplay: null, status: 'active', groupId: null,
      crew: [{ personnelId: 'p-03' }], vehicles: [], assignedReko: null,
    },
  ],
}))
const auftraege = vi.hoisted(() => ({ groups: [], getGroupResources: () => ({ personnel: [] }) }))
vi.mock('@/lib/contexts/groups-context', () => ({ useGroups: () => auftraege }))
// Every render of a row renders its name: the count per person is the row's render count.
const renders = vi.hoisted(() => new Map<string, number>())
vi.mock('@/components/person-name', () => ({
  PersonName: ({ personnelId, display }: { personnelId: string; display: string }) => {
    renders.set(personnelId, (renders.get(personnelId) ?? 0) + 1)
    return <span>{display}</span>
  },
}))

import { AppellView } from './appell-view'

function person(index: number, overrides: Partial<ApiPersonnelListItem> = {}): ApiPersonnelListItem {
  const number = String(index).padStart(2, '0')
  return {
    id: `p-${number}`,
    name: `Person ${number}`,
    role: 'AdF',
    status: 'available',
    checked_in: false,
    checked_in_at: null,
    checked_out_at: null,
    is_assigned: false,
    kennung: null,
    tags: null,
    planned_from: null,
    planned_until: null,
    earlier_stints: [],
    ...overrides,
  }
}
const ADD = 'Neue Person hinzufügen'
const NAME = 'Name eingeben …'
const here = { checked_in: true, checked_in_at: START }
/** The whole record the operator saw: the guard of every write. */
const seen = (stints: { checked_in_at: string; checked_out_at: string | null }[]) => ({ stints, planned_from: null, planned_until: null })
const answer = (row: ApiPersonnelListItem, patch: Partial<ApiPersonnelListItem>): ApiCheckInResponse => ({ ...row, ...patch, changed: true })

/** Each test is its own Ereignis, with its own roster read. */
let events = 0
async function openAppell(people: ApiPersonnelListItem[]) {
  api.getEventCheckInList.mockResolvedValue({ personnel: people })
  renderWithIntl(<AppellView eventId={`ev-${++events}`} eventStart={START} eventEnd={null} />)
  await screen.findByTestId('appell-list')
}
const rowOf = (id: string) => {
  const row = document.querySelector<HTMLElement>(`[data-person="${id}"]`)
  if (!row) throw new Error(`no row ${id}`)
  return row
}
const tick = (id: string) => fireEvent.click(within(rowOf(id)).getAllByRole('button')[0])

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  Object.values(api).forEach((call) => call.mockReset())
  toast.error.mockReset()
  api.getEventDiveraResponses.mockResolvedValue({ available: false, reason: 'not_configured', counts: { coming: 0, not_coming: 0 } })
  renders.clear()
})
afterEach(() => vi.useRealTimers())

describe('the Appell page', () => {
  it('a tap ticks the row before the server answers, and renders that one row only', async () => {
    const people = Array.from({ length: 40 }, (_, i) => person(i + 1, i % 2 ? here : {}))
    await openAppell(people)
    let land: (value: ApiCheckInResponse) => void = () => {}
    api.checkInPersonnelForEvent.mockReturnValue(new Promise<ApiCheckInResponse>((resolve) => (land = resolve)))
    renders.clear()

    tick('p-07')
    // No answer yet: the row is ticked, and the header counts it.
    expect(rowOf('p-07').dataset.state).toBe('present')
    expect(screen.getByText(/21 anwesend/)).toBeInTheDocument()
    expect(api.checkInPersonnelForEvent).toHaveBeenCalledWith('p-07', 'ev-1', { fromStart: true, expected: seen([]), origin: expect.any(String) })
    expect([...renders.keys()]).toEqual(['p-07'])
    // One write per person at a time, and it shows: the row says so and takes no tap.
    expect(within(rowOf('p-07')).getByText('speichert …')).toBeInTheDocument()
    within(rowOf('p-07')).getAllByRole('button').forEach((button) => expect(button).toBeDisabled())
    tick('p-07')
    expect(api.checkOutPersonnelForEvent).not.toHaveBeenCalled()

    land(answer(people[6], here))
    await waitFor(() => expect(within(rowOf('p-07')).queryByText('speichert …')).toBeNull())
    expect(within(rowOf('p-07')).getByText(/seit/)).toBeInTheDocument()
    // The answer renders the same row again and no other; the list is not read again.
    expect([...renders.keys()]).toEqual(['p-07'])
    expect(api.getEventCheckInList).toHaveBeenCalledTimes(1)
  })

  it('after a tap on a search hit the search is empty and has the keys again', async () => {
    await openAppell([person(1), person(2), person(3)])
    api.checkInPersonnelForEvent.mockReturnValue(new Promise(() => {}))
    const search = screen.getByPlaceholderText('Suchen …')
    fireEvent.change(search, { target: { value: 'Person 02' } })
    expect(document.querySelectorAll('[data-person]')).toHaveLength(1)

    tick('p-02')
    expect(search).toHaveValue('')
    expect(search).toHaveFocus()
    expect(document.querySelectorAll('[data-person]')).toHaveLength(3)
  })

  it('asks before it sends home somebody who is still assigned, and only then writes', async () => {
    await openAppell([person(3, here)])
    api.checkOutPersonnelForEvent.mockReturnValue(new Promise(() => {}))
    tick('p-03')
    expect(await screen.findByText(/ist noch «12 · Ringstrasse 4» zugewiesen/)).toBeInTheDocument()
    expect(api.checkOutPersonnelForEvent).not.toHaveBeenCalled()
    expect(rowOf('p-03').dataset.state).toBe('present')

    fireEvent.click(screen.getByRole('button', { name: 'Trotzdem auschecken' }))
    await waitFor(() => expect(rowOf('p-03').dataset.state).toBe('left'))
    expect(api.checkOutPersonnelForEvent).toHaveBeenCalledWith('p-03', expect.any(String), {
      onlyIfFree: false,
      expected: seen([{ checked_in_at: START, checked_out_at: null }]),
      origin: expect.any(String),
    })
  })

  it('the question about an assigned person waits while that person’s other write is on its way', async () => {
    const people = [person(3)]
    await openAppell(people)
    api.checkInPersonnelForEvent.mockResolvedValue(answer(people[0], here))
    api.correctAttendanceTimesOfMany.mockReturnValue(new Promise(() => {}))
    tick('p-03')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeEnabled())
    // Past the double-tap window: this tap is a check-out, and it asks.
    vi.setSystemTime(new Date(new Date(NOW).getTime() + 1000))
    await new Promise((resolve) => setTimeout(resolve, 350))
    tick('p-03')
    const confirm = await screen.findByRole('button', { name: 'Trotzdem auschecken' })

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(confirm).toBeDisabled())
    expect(api.checkOutPersonnelForEvent).not.toHaveBeenCalled()
  })

  it('the clock opens the stretches; «Bis» on the running one ends it at once, with no save button', async () => {
    const user = userEvent.setup()
    const people = [person(1, here)]
    await openAppell(people)
    let land: (value: ApiCheckInResponse) => void = () => {}
    api.correctAttendanceTimes.mockReturnValue(new Promise<ApiCheckInResponse>((resolve) => (land = resolve)))
    api.correctAttendanceTimesOfMany.mockReturnValue(new Promise(() => {}))

    await user.click(screen.getByRole('button', { name: 'Zeiten von Person 01' }))
    const sheet = await screen.findByRole('dialog')
    // A tick by the KP starts at the Ereignisbeginn, and the open end says so.
    expect(within(sheet).getByRole('button', { name: /^Von .*ab Beginn/ })).toBeInTheDocument()
    expect(within(sheet).queryByRole('button', { name: /Speichern|Übernehmen/ })).toBeNull()

    await user.click(within(sheet).getByRole('button', { name: /^Bis .*noch da/ }))
    const typed = await screen.findByTestId('wheel-typed')
    const clock = new Date(START)
    clock.setMinutes(clock.getMinutes() + 44)
    const two = (value: number) => String(value).padStart(2, '0')
    await user.clear(typed)
    await user.type(typed, `${two(clock.getHours())}${two(clock.getMinutes())}`)
    await user.click(screen.getByTestId('wheel-ok'))

    expect(rowOf('p-01').dataset.state).toBe('left')
    expect(api.correctAttendanceTimes).toHaveBeenCalledWith(
      'p-01',
      expect.any(String),
      { ...seen([{ checked_in_at: START, checked_out_at: clock.toISOString() }]), expected: seen([{ checked_in_at: START, checked_out_at: null }]) },
      { origin: expect.any(String) },
    )

    // Nothing to take back before the server has answered; then ↶ puts the person back in, at
    // once, as one write guarded by the record the server answered.
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeDisabled()
    const left = { checked_in: false, checked_in_at: START, checked_out_at: clock.toISOString() }
    land(answer(people[0], left))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Rückgängig' }))
    expect(rowOf('p-01').dataset.state).toBe('present')
    expect(api.correctAttendanceTimesOfMany).toHaveBeenCalledWith(
      expect.any(String),
      [
        {
          personnel_id: 'p-01',
          ...seen([{ checked_in_at: START, checked_out_at: null }]),
          expected: seen([{ checked_in_at: START, checked_out_at: clock.toISOString() }]),
        },
      ],
      { origin: expect.any(String) },
    )
  })

  it('no answer: the row shows the server’s record and says «nicht gespeichert»; nothing is sent again', async () => {
    await openAppell([person(1), person(2)])
    api.checkInPersonnelForEvent.mockRejectedValueOnce(new TypeError('Failed to fetch'))

    tick('p-01')
    expect(rowOf('p-01').dataset.state).toBe('present')
    await waitFor(() => expect(rowOf('p-01').dataset.state).not.toBe('present'))
    expect(within(rowOf('p-01')).getByText('nicht gespeichert')).toBeInTheDocument()
    expect(toast.error).toHaveBeenCalledWith('Nicht gespeichert: Person 01')
    // No draft is kept: the list is read, and the operator makes the edit again.
    await waitFor(() => expect(api.getEventCheckInList).toHaveBeenCalledTimes(2))
    expect(api.checkInPersonnelForEvent).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Nochmals speichern' })).toBeNull()
  })

  it('a wheel stays open when its time was not taken: the person’s other write is still on its way', async () => {
    const user = userEvent.setup()
    await openAppell([person(1, here)])
    api.checkOutPersonnelForEvent.mockReturnValue(new Promise(() => {}))
    await user.click(screen.getByRole('button', { name: 'Zeiten von Person 01' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Bis / }))
    const typed = await screen.findByTestId('wheel-typed')
    await user.clear(typed)
    await user.type(typed, '1900')

    // The row is behind the sheet; its tick stands for a write that started elsewhere.
    fireEvent.click(rowOf('p-01').querySelector('button')!)
    expect(api.checkOutPersonnelForEvent).toHaveBeenCalledTimes(1)
    await user.click(screen.getByTestId('wheel-ok'))
    expect(screen.getByTestId('wheel-ok')).toBeInTheDocument()
    expect(api.correctAttendanceTimes).not.toHaveBeenCalled()
  })

  it('a guest is one request that adds and checks in; a failure says so and adds no row', async () => {
    const user = userEvent.setup()
    await openAppell([person(1)])
    api.createPersonnel.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await user.click(screen.getByRole('button', { name: ADD }))
    await user.type(screen.getByPlaceholderText(NAME), 'Gast Muster{Enter}')
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Nicht gespeichert', { description: 'Bitte nochmals versuchen.' }))
    expect(document.querySelectorAll('[data-person]')).toHaveLength(1)
    expect(screen.getByPlaceholderText(NAME)).toHaveValue('Gast Muster')

    const guest = person(99, { ...here, name: 'Gast Muster', checked_in_at: NOW })
    api.createPersonnel.mockResolvedValue(guest)
    // The form takes no second press for a moment after a submit.
    await new Promise((resolve) => setTimeout(resolve, 450))
    await user.type(screen.getByPlaceholderText(NAME), '{Enter}')
    await waitFor(() => expect(rowOf('p-99').dataset.state).toBe('present'))
    expect(api.createPersonnel).toHaveBeenLastCalledWith(
      { name: 'Gast Muster', status: 'available', guest_event_id: expect.any(String) },
      { checkIn: true, origin: expect.any(String) },
    )
    expect(api.checkInPersonnelForEvent).not.toHaveBeenCalled()
  })

  it('somebody else changed the person meanwhile: nothing is written, the row shows their record and says so', async () => {
    await openAppell([person(1, here)])
    api.checkOutPersonnelForEvent.mockRejectedValue(new ApiError('changed', 409, true, 'attendance_changed'))
    const theirs = person(1, { checked_in: false, checked_in_at: START, checked_out_at: '2027-01-01T19:30:00.000Z' })
    api.getEventCheckInList.mockResolvedValue({ personnel: [theirs] })

    tick('p-01')
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Inzwischen von jemand anderem geändert – nichts gespeichert: Person 01'))
    await waitFor(() => expect(api.getEventCheckInList).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(rowOf('p-01').dataset.state).toBe('left'))
    expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeDisabled()
  })

  it('removing the only open stretch of somebody still assigned asks like a check-out', async () => {
    const user = userEvent.setup()
    await openAppell([person(3, here)])
    await user.click(screen.getByRole('button', { name: 'Zeiten von Person 03' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Aufenthalt .* löschen$/ }))
    expect(await screen.findByText(/ist noch «12 · Ringstrasse 4» zugewiesen/)).toBeInTheDocument()
    expect(api.correctAttendanceTimes).not.toHaveBeenCalled()
  })

  it('«Jetzt» after the Ereignisende is refused in words, like «OK»', async () => {
    const user = userEvent.setup()
    api.getEventCheckInList.mockResolvedValue({ personnel: [person(1, here)] })
    renderWithIntl(<AppellView eventId={`ev-${++events}`} eventStart={START} eventEnd="2027-01-01T19:00:00.000Z" />)
    await screen.findByTestId('appell-list')
    await user.click(screen.getByRole('button', { name: 'Zeiten von Person 01' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Bis / }))
    await user.click(await screen.findByRole('button', { name: 'Jetzt' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Die Zeit liegt nach dem Ereignisende.')
    expect(api.correctAttendanceTimes).not.toHaveBeenCalled()
  })

  it('a time in the future is said in the wheel and never sent', async () => {
    const user = userEvent.setup()
    await openAppell([person(1, here)])
    await user.click(screen.getByRole('button', { name: 'Zeiten von Person 01' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Bis / }))
    const typed = await screen.findByTestId('wheel-typed')
    const later = new Date(new Date(NOW).getTime() + 30 * 60_000)
    await user.clear(typed)
    await user.type(typed, `${String(later.getHours()).padStart(2, '0')}${String(later.getMinutes()).padStart(2, '0')}`)
    await user.click(screen.getByTestId('wheel-ok'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Die Zeit liegt in der Zukunft.')
    expect(api.correctAttendanceTimes).not.toHaveBeenCalled()
  })

  describe('«Mehrere»', () => {
    const earlier = { checked_in_at: '2027-01-01T14:20:00.000Z', checked_out_at: '2027-01-01T15:30:00.000Z' }
    const crew = () => [
      person(1, here),
      person(2, here),
      person(3, { ...here, earlier_stints: [earlier] }),
      person(4, { checked_in: true, checked_in_at: '2027-01-01T18:10:00.000Z' }),
      person(5),
    ]
    const ticks = () => [...document.querySelectorAll<HTMLElement>('[data-person]')].filter((row) => row.querySelector('[data-ticked]')).map((row) => row.dataset.person)
    const clock = (isoTime: string) => new Date(isoTime).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' })

    it('a tap ticks and checks nobody in; the ticks outlive the search and «Nur Anwesende»; leaving clears them', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      await openAppell(crew())
      expect(screen.queryByTestId('several-bar')).toBeNull()
      await user.click(screen.getByRole('button', { name: 'Mehrere' }))

      tick('p-05')
      tick('p-01')
      expect(api.checkInPersonnelForEvent).not.toHaveBeenCalled()
      expect(api.checkOutPersonnelForEvent).not.toHaveBeenCalled()
      expect(ticks()).toEqual(['p-01', 'p-05'])

      // A search and the filter hide rows, not ticks; the counts are of everybody ticked.
      const search = screen.getByPlaceholderText('Suchen …')
      await user.type(search, 'Person 02')
      tick('p-02')
      expect(search).toHaveValue('Person 02')
      await user.clear(search)
      await user.click(screen.getByRole('button', { name: 'Nur Anwesende' }))
      expect(ticks()).toEqual(['p-01', 'p-02'])
      expect(screen.getByText('3 von 5 ausgewählt')).toBeInTheDocument()
      expect(within(screen.getByTestId('several-bar')).getByText('3 ausgewählt')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Mehrere' }))
      expect(screen.queryByTestId('several-bar')).toBeNull()
      await user.click(screen.getByRole('button', { name: 'Mehrere' }))
      expect(ticks()).toEqual([])
    })

    it('«Seit Beginn» ticks who stands at the Ereignisbeginn, and is not offered when nobody does', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      await openAppell(crew())
      await user.click(screen.getByRole('button', { name: 'Mehrere' }))
      tick('p-05')
      await user.click(screen.getByRole('button', { name: `Seit Beginn ${clock(START)}` }))
      expect(ticks()).toEqual(['p-01', 'p-02', 'p-03', 'p-05'])
      await user.click(screen.getByRole('button', { name: 'Keine' }))
      await user.click(screen.getByRole('button', { name: 'Alle Anwesenden' }))
      expect(ticks()).toEqual(['p-01', 'p-02', 'p-03', 'p-04'])
    })

    it('no «Seit Beginn» when nobody stands at the Ereignisbeginn', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      await openAppell([person(4, { checked_in: true, checked_in_at: '2027-01-01T18:10:00.000Z' }), person(5)])
      await user.click(screen.getByRole('button', { name: 'Mehrere' }))
      expect(screen.queryByRole('button', { name: /Seit Beginn/ })).toBeNull()
    })

    it('«Von setzen» says who gets the time and who is left out, and is one request on the records it showed', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const people = crew()
      await openAppell(people)
      await user.click(screen.getByRole('button', { name: 'Mehrere' }))
      await user.click(screen.getByRole('button', { name: `Seit Beginn ${clock(START)}` }))
      tick('p-05')
      await user.click(screen.getByRole('button', { name: 'Von setzen' }))

      // 15:00 on this device: before the Ereignisbeginn, inside the earlier stay of person 3.
      const from = new Date(2027, 0, 1, 15, 0)
      const typed = await screen.findByTestId('wheel-typed')
      await user.clear(typed)
      await user.type(typed, '1500')
      const preview = screen.getByTestId('several-preview')
      expect(preview).toHaveTextContent('2 Personen erhalten Von 15:00.')
      expect(preview).toHaveTextContent(`Ausgelassen: Person 03 – war ${clock(earlier.checked_in_at)}–${clock(earlier.checked_out_at)} schon da.`)
      expect(preview).toHaveTextContent('Ausgelassen: Person 05 – nicht eingecheckt.')

      api.correctAttendanceTimesOfMany.mockResolvedValue({
        written: [answer(people[0], { checked_in_at: from.toISOString() })],
        skipped: ['p-02'],
      })
      await user.click(screen.getByTestId('wheel-ok'))
      const early = { stints: [{ checked_in_at: from.toISOString(), checked_out_at: null }], planned_from: null, planned_until: null }
      const open = seen([{ checked_in_at: START, checked_out_at: null }])
      expect(api.correctAttendanceTimesOfMany).toHaveBeenCalledWith(
        expect.any(String),
        [
          { personnel_id: 'p-01', ...early, expected: open },
          { personnel_id: 'p-02', ...early, expected: open },
        ],
        { origin: expect.any(String) },
      )
      // The job is done: the mode is off, and the person somebody else changed is named.
      await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining('Person 02')))
      expect(screen.queryByTestId('several-bar')).toBeNull()
      // Somebody was left alone: the list is read again.
      await waitFor(() => expect(api.getEventCheckInList).toHaveBeenCalledTimes(2))
    })

    it('«Jetzt» only puts the clock into the field: the line says who gets it, and «OK» writes', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const people = crew()
      await openAppell(people)
      await user.click(screen.getByRole('button', { name: 'Mehrere' }))
      tick('p-04')
      tick('p-05')
      await user.click(screen.getByRole('button', { name: 'Bis setzen' }))
      const typed = await screen.findByTestId('wheel-typed')
      await user.clear(typed)
      await user.type(typed, '0000')
      await user.click(screen.getByRole('button', { name: 'Jetzt' }))

      expect(api.correctAttendanceTimesOfMany).not.toHaveBeenCalled()
      expect(typed).toHaveValue(clock(NOW))
      expect(screen.getByTestId('several-preview')).toHaveTextContent(`1 Person erhält Bis ${clock(NOW)}.`)
      expect(screen.getByTestId('several-preview')).toHaveTextContent('Ausgelassen: Person 05 – nicht eingecheckt.')
      api.correctAttendanceTimesOfMany.mockReturnValue(new Promise(() => {}))
      await user.click(screen.getByTestId('wheel-ok'))
      expect(api.correctAttendanceTimesOfMany).toHaveBeenCalledTimes(1)
    })

    it('the minute of the Ereignisbeginn, confirmed, is the Ereignisbeginn with its seconds; the count is the one the field opened with', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const start = '2027-01-01T17:26:37.000Z'
      const late = '2027-01-01T18:10:00.000Z'
      api.getEventCheckInList.mockResolvedValue({
        personnel: [person(1, { checked_in: true, checked_in_at: start }), person(4, { checked_in: true, checked_in_at: late })],
      })
      renderWithIntl(<AppellView eventId={`ev-${++events}`} eventStart={start} eventEnd={null} />)
      await screen.findByTestId('appell-list')
      await user.click(screen.getByRole('button', { name: 'Mehrere' }))
      await user.click(screen.getByRole('button', { name: 'Alle Anwesenden' }))
      await user.click(screen.getByRole('button', { name: 'Von setzen' }))
      await screen.findByTestId('wheel-typed')
      expect(screen.getByText('Von für 2 Personen')).toBeInTheDocument()

      api.correctAttendanceTimesOfMany.mockReturnValue(new Promise(() => {}))
      await user.click(screen.getByTestId('wheel-ok'))
      // Person 1 stands there already and is not written; person 4 gets the exact instant.
      expect(api.correctAttendanceTimesOfMany).toHaveBeenCalledWith(
        expect.any(String),
        [{ personnel_id: 'p-04', ...seen([{ checked_in_at: start, checked_out_at: null }]), expected: seen([{ checked_in_at: late, checked_out_at: null }]) }],
        { origin: expect.any(String) },
      )
    })

    it('«OK» takes what the line said: a time that was still to come is refused, also once the clock has passed it', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      await openAppell(crew())
      await user.click(screen.getByRole('button', { name: 'Mehrere' }))
      tick('p-01')
      await user.click(screen.getByRole('button', { name: 'Bis setzen' }))
      const typed = await screen.findByTestId('wheel-typed')
      // One minute after now.
      const soon = new Date(new Date(NOW).getTime() + 60_000)
      await user.clear(typed)
      await user.type(typed, clock(soon.toISOString()).replace(':', ''))
      expect(screen.getByTestId('several-preview')).toHaveTextContent('0 Personen erhalten')

      // The clock passes the minute; nothing renders.
      vi.setSystemTime(new Date(soon.getTime() + 30_000))
      fireEvent.click(screen.getByTestId('wheel-ok'))
      expect(api.correctAttendanceTimesOfMany).not.toHaveBeenCalled()
      expect(screen.getByRole('alert')).toHaveTextContent('Keine der ausgewählten Personen kann diese Zeit erhalten.')
    })
  })
})
