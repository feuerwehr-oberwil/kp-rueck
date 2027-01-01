import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithIntl } from '@/test-utils/render-with-intl'

const mocks = vi.hoisted(() => ({
  getEvent: vi.fn(),
  updateEvent: vi.fn(),
  download: vi.fn(),
  isEditor: true,
}))

vi.mock('@/lib/api-client', () => ({ apiClient: { getEvent: mocks.getEvent, updateEvent: mocks.updateEvent } }))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ isEditor: mocks.isEditor }) }))
vi.mock('./event-export', () => ({ downloadEventExport: mocks.download }))

import { changedValues, useReportExport } from './report-form'

const EMPTY = { einsatzleiter: null, rueckmeldung_elz: null, partner: null, kurzbericht: null }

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
  mocks.isEditor = true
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
    mocks.isEditor = false
    await openForm()

    await waitFor(() => expect(mocks.download).toHaveBeenCalledWith('ev-1', 'Sturm Ost', 'report'))
    expect(mocks.getEvent).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

it('changedValues names only what differs, trimmed, and an emptied value as empty', () => {
  const saved = { einsatzleiter: 'Muster Anna', rueckmeldung_elz: '', partner: 'Polizei', kurzbericht: '' }
  expect(changedValues(saved, { ...saved, einsatzleiter: 'Muster Anna ' })).toBeNull()
  expect(changedValues(saved, { ...saved, partner: '', kurzbericht: ' Keller gepumpt ' })).toEqual({
    partner: '',
    kurzbericht: 'Keller gepumpt',
  })
})
