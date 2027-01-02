import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithIntl } from '@/test-utils/render-with-intl'

const mocks = vi.hoisted(() => ({
  getEvent: vi.fn(),
  updateEvent: vi.fn(),
  download: vi.fn(),
  role: 'editor',
  mirror: false,
  leads: new Map<string, { holder: 'hosted' | 'standby' }>(),
}))

vi.mock('@/lib/api-client', () => ({ apiClient: { getEvent: mocks.getEvent, updateEvent: mocks.updateEvent } }))
// `isEditor` follows the OPEN Ereignis, here one that is led elsewhere: the form must not ask it.
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ user: { role: mocks.role }, isEditor: false }) }))
vi.mock('@/lib/contexts/standby-context', () => ({
  useStandby: () => ({ mirror: mocks.mirror, leads: mocks.leads }),
}))
vi.mock('./event-export', () => ({ downloadEventExport: mocks.download }))

import { changedEnd, changedValues, endDays } from './report-form'
import { useReportExport } from './use-report-export'

const EMPTY = { einsatzleiter: null, rueckmeldung_elz: null, partner: null, kurzbericht: null, einsatzende: null }
/** An archived Ereignis: begun at 08:00 UTC, archived at 20:00 UTC. */
const ARCHIVED = { ...EMPTY, created_at: '2026-06-01T08:00:00Z', archived_at: '2026-06-01T20:00:00Z' }

function Menu() {
  const { requestReport, reportForm } = useReportExport()
  return (
    <>
      <button onClick={() => requestReport({ id: 'ev-1', name: 'Sturm Ost' })}>PDF</button>
      {reportForm}
    </>
  )
}

async function openForm() {
  const user = userEvent.setup()
  renderWithIntl(<Menu />)
  await user.click(screen.getByRole('button', { name: 'PDF' }))
  return user
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.role = 'editor'
  mocks.mirror = false
  mocks.leads = new Map()
  mocks.getEvent.mockResolvedValue(EMPTY)
  mocks.download.mockResolvedValue(undefined)
})

describe('«Einsatztagebuch (PDF)»', () => {
  it('saves what was typed, then asks for the PDF and closes', async () => {
    mocks.updateEvent.mockResolvedValue({ ...EMPTY, einsatzleiter: 'Muster Anna' })
    const user = await openForm()

    await user.type(await screen.findByLabelText('Einsatzleiter'), ' Muster Anna ')
    await user.click(screen.getByRole('button', { name: 'Speichern und PDF erstellen' }))

    await waitFor(() => expect(mocks.download).toHaveBeenCalledWith('ev-1', 'Sturm Ost', 'report'))
    expect(mocks.updateEvent).toHaveBeenCalledWith('ev-1', { einsatzleiter: 'Muster Anna' })
    expect(mocks.updateEvent.mock.invocationCallOrder[0]).toBeLessThan(mocks.download.mock.invocationCallOrder[0])
    await waitFor(() => expect(screen.queryByLabelText('Einsatzleiter')).not.toBeInTheDocument())
  })

  it('makes the PDF at once from a form left as it is, without a save', async () => {
    mocks.getEvent.mockResolvedValue({ ...EMPTY, partner: 'Polizei' })
    const user = await openForm()

    expect(await screen.findByLabelText('Partner')).toHaveValue('Polizei')
    await user.click(screen.getByRole('button', { name: 'PDF erstellen' }))

    await waitFor(() => expect(mocks.download).toHaveBeenCalledOnce())
    expect(mocks.updateEvent).not.toHaveBeenCalled()
  })

  it('keeps the form and what was typed, and makes no PDF, when the save fails', async () => {
    mocks.updateEvent.mockRejectedValue(new Error('Keine Verbindung'))
    const user = await openForm()

    await user.type(await screen.findByLabelText('Rückmeldung ELZ'), 'Lage ruhig')
    await user.click(screen.getByRole('button', { name: 'Speichern und PDF erstellen' }))

    expect(await screen.findByText(/nicht gespeichert – kein PDF erstellt/)).toBeInTheDocument()
    expect(screen.getByLabelText('Rückmeldung ELZ')).toHaveValue('Lage ruhig')
    expect(mocks.download).not.toHaveBeenCalled()
  })

  it('gives somebody who may not edit the Ereignis the PDF without the form', async () => {
    mocks.role = 'viewer'
    await openForm()

    await waitFor(() => expect(mocks.download).toHaveBeenCalledWith('ev-1', 'Sturm Ost', 'report'))
    expect(mocks.getEvent).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('gives the PDF without the form for an Ereignis that the other system leads', async () => {
    mocks.leads = new Map([['ev-1', { holder: 'standby' }]])
    await openForm()

    await waitFor(() => expect(mocks.download).toHaveBeenCalledOnce())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('opens the form on the standby box for an Ereignis that the box leads', async () => {
    mocks.mirror = true
    mocks.leads = new Map([['ev-1', { holder: 'standby' }]])
    await openForm()

    expect(await screen.findByLabelText('Einsatzleiter')).toBeInTheDocument()
    expect(mocks.download).not.toHaveBeenCalled()
  })

  it('stays open through Esc while it saves, so a failed save keeps the text', async () => {
    let fail: (error: Error) => void = () => {}
    mocks.updateEvent.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)))
    const user = await openForm()

    await user.type(await screen.findByLabelText('Kurzbericht'), 'Keller gepumpt')
    await user.click(screen.getByRole('button', { name: 'Speichern und PDF erstellen' }))
    await user.keyboard('{Escape}')
    // A reload during the save asks first: the text is not saved yet.
    const leaving = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leaving)
    expect(leaving.defaultPrevented).toBe(true)
    fail(new Error('Keine Verbindung'))

    expect(await screen.findByText(/nicht gespeichert – kein PDF erstellt/)).toBeInTheDocument()
    expect(screen.getByLabelText('Kurzbericht')).toHaveValue('Keller gepumpt')
  })
})

describe('the Einsatzende in the form', () => {
  const two = (value: number) => String(value).padStart(2, '0')
  /** The clock of `iso` on this device, as the field shows it («22:00») and as it is typed («2200»). */
  const clock = (iso: string, colon = ':') => `${two(new Date(iso).getHours())}${colon}${two(new Date(iso).getMinutes())}`
  const field = (time: string) => screen.findByRole('button', { name: new RegExp(`^Einsatzende – Sturm Ost: .*${time}$`) })
  async function type(user: ReturnType<typeof userEvent.setup>, iso: string) {
    const typed = await screen.findByTestId('wheel-typed')
    await user.clear(typed)
    await user.type(typed, clock(iso, ''))
    await user.click(screen.getByTestId('wheel-ok'))
  }

  it('starts with the archive time and saves nothing while it is left so', async () => {
    mocks.getEvent.mockResolvedValue(ARCHIVED)
    const user = await openForm()

    await field(clock(ARCHIVED.archived_at))
    await user.click(screen.getByRole('button', { name: 'PDF erstellen' }))

    await waitFor(() => expect(mocks.download).toHaveBeenCalledOnce())
    expect(mocks.updateEvent).not.toHaveBeenCalled()
  })

  it('shows the stored one and saves a later time that was typed', async () => {
    mocks.getEvent.mockResolvedValue({ ...ARCHIVED, einsatzende: '2026-06-01T21:00:00Z' })
    mocks.updateEvent.mockResolvedValue({ ...ARCHIVED, einsatzende: '2026-06-01T21:30:00Z' })
    const user = await openForm()

    await user.click(await field(clock('2026-06-01T21:00:00Z')))
    await type(user, '2026-06-01T21:30:00Z')
    await user.click(screen.getByRole('button', { name: 'Speichern und PDF erstellen' }))

    await waitFor(() => expect(mocks.download).toHaveBeenCalledOnce())
    expect(mocks.updateEvent).toHaveBeenCalledWith('ev-1', { einsatzende: '2026-06-01T21:30:00.000Z' })
  })

  it('takes a stored one away with «wie archiviert»: the archive time stands again', async () => {
    mocks.getEvent.mockResolvedValue({ ...ARCHIVED, einsatzende: '2026-06-01T21:00:00Z' })
    mocks.updateEvent.mockResolvedValue(ARCHIVED)
    const user = await openForm()

    await user.click(await field(clock('2026-06-01T21:00:00Z')))
    await user.click(await screen.findByRole('button', { name: /wie archiviert/ }))
    await field(clock(ARCHIVED.archived_at))
    await user.click(screen.getByRole('button', { name: 'Speichern und PDF erstellen' }))

    await waitFor(() => expect(mocks.download).toHaveBeenCalledOnce())
    expect(mocks.updateEvent).toHaveBeenCalledWith('ev-1', { einsatzende: null })
  })

  it('does not take a time before the Ereignis began, and says why', async () => {
    mocks.getEvent.mockResolvedValue(ARCHIVED)
    const user = await openForm()

    await user.click(await field(clock(ARCHIVED.archived_at)))
    await type(user, '2026-06-01T07:59:00Z')

    expect(await screen.findByRole('alert')).toHaveTextContent('Das Einsatzende liegt vor dem Beginn des Ereignisses')
    // The wheel stays open and the form has nothing to save.
    expect(screen.getByTestId('wheel-ok')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'PDF erstellen', hidden: true })).toBeInTheDocument()
  })
})

it('changedEnd compares moments; taking the Einsatzende away saves null only when one is stored', () => {
  const archived = '2026-06-01T20:00:00Z'
  expect(changedEnd(null, archived, undefined)).toBeNull()
  // The archive time picked again prints anyway: nothing to save.
  expect(changedEnd(null, '2026-06-01T20:00:00+00:00', '2026-06-01T20:00:00.000Z')).toBeNull()
  expect(changedEnd(null, archived, '2026-06-01T22:00:00.000Z')).toEqual({ einsatzende: '2026-06-01T22:00:00.000Z' })
  expect(changedEnd('2026-06-01T22:00:00Z', archived, null)).toEqual({ einsatzende: null })
  expect(changedEnd(null, archived, null)).toBeNull()
})

it('endDays offers the day after the archive day of an Ereignis archived long ago', () => {
  const days = endDays('2026-03-01T08:00:00Z', '2026-03-01T20:00:00Z', Date.parse('2026-09-01T12:00:00Z'))
  const shown = days.map((day) => `${day.getMonth() + 1}-${day.getDate()}`)
  expect(shown[0]).toBe('3-1')
  expect(shown).toContain('3-2')
  expect(shown).not.toContain('9-1')
})

it('changedValues names only what differs, trimmed, and an emptied value as empty', () => {
  const saved = { einsatzleiter: 'Muster Anna', rueckmeldung_elz: '', partner: 'Polizei', kurzbericht: '' }
  expect(changedValues(saved, { ...saved, einsatzleiter: 'Muster Anna ' })).toBeNull()
  // Line breaks in a one-line value are one space on the server.
  expect(changedValues(saved, { ...saved, einsatzleiter: 'Muster\n  Anna' })).toBeNull()
  // A zero byte from a paste is not a change: the server drops it.
  expect(changedValues(saved, { ...saved, partner: 'Poli\0zei' })).toBeNull()
  expect(changedValues(saved, { ...saved, partner: '', kurzbericht: ' Keller gepumpt ' })).toEqual({
    partner: '',
    kurzbericht: 'Keller gepumpt',
  })
})
