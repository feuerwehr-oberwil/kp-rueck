import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const createFeldIncident = vi.hoisted(() => vi.fn())
const updateFeldReport = vi.hoisted(() => vi.fn())

vi.mock('@/components/connection-notice', () => ({ ConnectionNotice: () => null }))
vi.mock('@/lib/api-client', () => ({ apiClient: { createFeldIncident, updateFeldReport } }))
// The sheet this mounts in asks the viewport; matchMedia is unimplemented in jsdom.
// `/feld` is a phone surface, so the mobile answer is the one worth testing against.
vi.mock('@/components/ui/use-mobile', () => ({ useIsMobile: () => true }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
// The geocoder-backed location field is a product of its own; this sheet only
// needs "an address went in", so it is reduced to the one input it wraps.
vi.mock('@/components/location/location-input', () => ({
  LocationInput: ({ address, onAddressChange }: { address: string | null; onAddressChange: (v: string) => void }) => (
    <input id="location_address" aria-label="Ort" value={address ?? ''} onChange={e => onAddressChange(e.target.value)} />
  ),
}))

import { FeldMeldenSheet } from '@/components/feld/feld-melden-sheet'
import { ApiError } from '@/lib/api/types'
import { toast } from 'sonner'

/** Create mode only — the edit variant is a different member of the props union
 *  and gets its own render below. */
function render(props: { isPhoneDesk?: boolean; canTakeOver?: boolean } = {}) {
  const onReported = vi.fn()
  renderWithIntl(
    <FeldMeldenSheet
      open
      onOpenChange={vi.fn()}
      personnelId="p-1"
      token="tok"
      onReported={onReported}
      {...props}
    />,
  )
  return { onReported }
}

/** The Meldung a correction starts from. */
const CORRECTION = {
  incident_id: 'inc-3',
  title: 'Hauptstrasse 12',
  type: 'oelwehr',
  priority: 'medium',
  description: 'Ölspur',
  internal_notes: null,
  location_address: 'Hauptstrasse 12',
  location_display: 'Hauptstrasse 12',
  location_lat: null,
  location_lng: null,
  contact: null,
  contact_phone: null,
  status: 'incoming',
  created_at: '2026-08-17T19:14:00Z',
  editable: true,
  vehicles: [],
  merged_into_id: null,
  merged_into_label: null,
}

describe('FeldMeldenSheet', () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.clearAllMocks()
    createFeldIncident.mockResolvedValue({ incident_id: 'inc-9', takeover: 'none' })
  })

  it('brings a Meldung back after the sheet was taken down, and an empty form once it was sent', async () => {
    const user = userEvent.setup()
    const sheet = <FeldMeldenSheet open onOpenChange={vi.fn()} personnelId="p-1" token="tok" onReported={vi.fn()} />
    const first = renderWithIntl(sheet)
    await user.type(screen.getByLabelText('Ort'), 'Baumgasse 7')
    await user.type(screen.getByLabelText('Weitere Hinweise'), 'Schlüssel beim Abwart')
    first.unmount()

    const second = renderWithIntl(sheet)
    expect(screen.getByLabelText('Ort')).toHaveValue('Baumgasse 7')
    expect(screen.getByLabelText('Weitere Hinweise')).toHaveValue('Schlüssel beim Abwart')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    await user.click(screen.getByRole('button', { name: 'Meldung absetzen' }))
    await waitFor(() => expect(createFeldIncident).toHaveBeenCalledOnce())
    second.unmount()

    renderWithIntl(sheet)
    expect(screen.getByLabelText('Ort')).toHaveValue('')
  })

  it('does not bring a sent Meldung back when the sheet was taken down before the answer', async () => {
    const user = userEvent.setup()
    let answer: (created: object) => void = () => {}
    createFeldIncident.mockReturnValue(new Promise(resolve => { answer = resolve }))
    const sheet = <FeldMeldenSheet open onOpenChange={vi.fn()} personnelId="p-1" token="tok" onReported={vi.fn()} />
    const first = renderWithIntl(sheet)
    await user.type(screen.getByLabelText('Ort'), 'Baumgasse 7')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    await user.click(screen.getByRole('button', { name: 'Meldung absetzen' }))
    first.unmount()
    answer({ incident_id: 'inc-9', takeover: 'none' })
    await waitFor(() => expect(toast.success).toHaveBeenCalled())

    renderWithIntl(sheet)
    expect(screen.getByLabelText('Ort')).toHaveValue('')
  })

  it('keeps what was typed after the send when the answer of the first Meldung lands', async () => {
    const user = userEvent.setup()
    let answer: (created: object) => void = () => {}
    createFeldIncident.mockReturnValue(new Promise(resolve => { answer = resolve }))
    render()
    await user.type(screen.getByLabelText('Ort'), 'Baumgasse 7')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    await user.click(screen.getByRole('button', { name: 'Meldung absetzen' }))
    // Swiped away and opened again: the sheet is back at the form.
    await user.keyboard('{Escape}')
    await user.type(screen.getByLabelText('Weitere Hinweise'), 'noch ein Keller')
    answer({ incident_id: 'inc-9', takeover: 'none' })
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    expect(screen.getByLabelText('Weitere Hinweise')).toHaveValue('noch ein Keller')
  })

  it('sends the same Meldung again under the same id after a lost answer, a changed one under a new id', async () => {
    const user = userEvent.setup()
    createFeldIncident.mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new Error('timeout'))
    render()
    const idOf = (call: number) => (createFeldIncident.mock.calls[call][2] as { client_request_id: string }).client_request_id
    await user.type(screen.getByLabelText('Ort'), 'Lindenweg 3')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    await user.click(screen.getByRole('button', { name: 'Meldung absetzen' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Keine Antwort. Nochmals senden – es entsteht keine zweite Meldung.'))
    await user.click(screen.getByRole('button', { name: 'Meldung absetzen' }))
    await waitFor(() => expect(createFeldIncident).toHaveBeenCalledTimes(2))
    expect(idOf(0)).toMatch(/^[0-9a-f-]{36}$/)
    expect(idOf(1)).toBe(idOf(0))

    await user.keyboard('{Escape}')
    await user.type(screen.getByLabelText('Weitere Hinweise'), 'Keller')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    await user.click(screen.getByRole('button', { name: 'Meldung absetzen' }))
    await waitFor(() => expect(createFeldIncident).toHaveBeenCalledTimes(3))
    expect(idOf(2)).not.toBe(idOf(0))
  })

  it('shows the next person on this phone nothing of the last one\'s Meldung', async () => {
    const user = userEvent.setup()
    const first = renderWithIntl(<FeldMeldenSheet open onOpenChange={vi.fn()} personnelId="p-1" token="tok" onReported={vi.fn()} />)
    await user.type(screen.getByLabelText('Ort'), 'Baumgasse 7')
    first.unmount()
    renderWithIntl(<FeldMeldenSheet open onOpenChange={vi.fn()} personnelId="p-2" token="tok" onReported={vi.fn()} />)
    expect(screen.getByLabelText('Ort')).toHaveValue('')
  })

  it('sends nothing until the review step has been read', async () => {
    const user = userEvent.setup()
    render()

    await user.type(screen.getByLabelText('Ort'), 'Hauptstrasse 12')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))

    // The step exists to be read, so it has to show what was typed — not just
    // ask "sicher?" over a form nobody can see any more.
    expect(screen.getByText('Stimmt das so?')).toBeInTheDocument()
    expect(screen.getByText('Hauptstrasse 12')).toBeInTheDocument()
    expect(screen.getByText('Elementarereignis')).toBeInTheDocument()
    expect(createFeldIncident).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Meldung absetzen' }))
    await waitFor(() => expect(createFeldIncident).toHaveBeenCalledTimes(1))
    expect(createFeldIncident.mock.calls[0][2]).toMatchObject({ location_address: 'Hauptstrasse 12' })
  })

  // Sol review (Astra kp-rueck-12): a phone left open while the KP archived the Ereignis. A retry
  // fails the same way, so the crew hears why, not «failed».
  it('says the Ereignis is archived when the server refuses the Meldung for it', async () => {
    createFeldIncident.mockRejectedValue(
      new ApiError('Das Ereignis ist archiviert – es kommt nichts Neues mehr dazu.', 409, true, 'event_archived_no_new'),
    )
    const user = userEvent.setup()
    render()

    await user.type(screen.getByLabelText('Ort'), 'Hauptstrasse 12')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    await user.click(screen.getByRole('button', { name: 'Meldung absetzen' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Das Ereignis ist archiviert – es kommt nichts Neues mehr dazu.'),
    )
  })

  it('carries a crew reporter\'s notes and Melder — they are not the phone desk\'s alone', async () => {
    const user = userEvent.setup()
    render()

    await user.type(screen.getByLabelText('Ort'), 'Hauptstrasse 12')
    await user.type(screen.getByLabelText('Beschreibung'), 'Baum quer über der Fahrbahn')
    await user.type(screen.getByLabelText('Weitere Hinweise'), 'Zufahrt über den Hinterhof')
    await user.type(screen.getByLabelText('Melder'), 'A. Bürgin')
    await user.type(screen.getByLabelText('Telefon'), '079 000 00 00')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    await user.click(screen.getByRole('button', { name: 'Meldung absetzen' }))

    await waitFor(() => expect(createFeldIncident).toHaveBeenCalledTimes(1))
    // The Meldung stays the Meldung; the notes are Notizen, not a second
    // sentence overwriting it.
    expect(createFeldIncident.mock.calls[0][2]).toMatchObject({
      description: 'Baum quer über der Fahrbahn',
      internal_notes: 'Zufahrt über den Hinterhof',
      contact: 'A. Bürgin',
      contact_phone: '079 000 00 00',
    })
  })

  it('goes back to the form with the entries intact', async () => {
    const user = userEvent.setup()
    render()

    await user.type(screen.getByLabelText('Ort'), 'Rebgasse 18')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    await user.click(screen.getByRole('button', { name: 'Zurück zum Formular' }))

    expect(screen.getByLabelText('Ort')).toHaveValue('Rebgasse 18')
    expect(createFeldIncident).not.toHaveBeenCalled()
  })

  it('cannot reach the review step without a location — and says why AT the field', async () => {
    const user = userEvent.setup()
    render()
    // never greyed out (#120): the press is what explains
    const weiter = screen.getByRole('button', { name: 'Weiter' })
    expect(weiter).toBeEnabled()
    // nothing red before anybody tried
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    await user.click(weiter)
    expect(screen.queryByText('Stimmt das so?')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Ohne Einsatzort kann der KP niemanden schicken.')
    expect(screen.getByLabelText('Ort')).toHaveFocus()

    // the action sits in the sheet's footer, outside the scrolling body
    const footer = document.querySelector('[data-slot="sheet-footer"]')!
    expect(footer).toContainElement(weiter)
    expect(document.querySelector('[data-slot="sheet-body"]')).toContainElement(screen.getByLabelText('Ort'))
  })

  it('asks the phone desk for the Meldung under its own field', async () => {
    const user = userEvent.setup()
    render({ isPhoneDesk: true })
    await user.type(screen.getByLabelText('Ort'), 'Hauptstrasse 12')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Ohne Meldung weiss der KP nicht, worum es geht.')
    expect(screen.getByRole('textbox', { name: /^Meldung/ })).toHaveFocus()
    expect(screen.getByRole('textbox', { name: /^Meldung/ })).toHaveAttribute('aria-invalid', 'true')
  })

  it('offers the takeover as a plain switch row — no red box', () => {
    render()
    const row = screen.getByRole('switch').closest('label')!
    expect(row.className).not.toMatch(/primary|destructive|bg-|border/)
  })

  it('starts the phone desk at Niedrig and offers the number pad', async () => {
    const user = userEvent.setup()
    render({ isPhoneDesk: true })

    // The number pad is `type`, not `inputMode` alone — this form is filled in
    // on a phone, and it was a text field there.
    expect(screen.getByLabelText('Telefon')).toHaveAttribute('type', 'tel')

    await user.type(screen.getByLabelText('Ort'), 'Hauptstrasse 12')
    await user.type(screen.getByRole('textbox', { name: /^Meldung/ }), 'Wasser im Keller')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))

    // Most Meldungen are ordinary; «Mittel» on every new card says nothing.
    expect(screen.getByText('Niedrig')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Meldung absetzen' }))
    await waitFor(() => expect(createFeldIncident).toHaveBeenCalledTimes(1))
    expect(createFeldIncident.mock.calls[0][2]).toMatchObject({ priority: 'low' })
  })

  it('corrects a Meldung it was handed, prefilled and without the takeover switch', async () => {
    const user = userEvent.setup()
    const onReported = vi.fn()
    updateFeldReport.mockResolvedValue({ ...CORRECTION, location_address: 'Hauptstrasse 21' })

    renderWithIntl(
      <FeldMeldenSheet
        open
        onOpenChange={vi.fn()}
        personnelId="p-1"
        token="tok"
        editing={CORRECTION}
        onReported={onReported}
      />,
    )

    // Prefilled, and «wir übernehmen das gleich» is gone: taking a Schadenplatz
    // on happens once, at the moment of reporting.
    expect(screen.getByLabelText('Ort')).toHaveValue('Hauptstrasse 12')
    expect(screen.queryByText('Wir übernehmen das gleich')).not.toBeInTheDocument()

    await user.clear(screen.getByLabelText('Ort'))
    await user.type(screen.getByLabelText('Ort'), 'Hauptstrasse 21')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    await user.click(screen.getByRole('button', { name: 'Korrektur senden' }))

    await waitFor(() => expect(updateFeldReport).toHaveBeenCalledTimes(1))
    expect(updateFeldReport.mock.calls[0][0]).toBe('inc-3')
    expect(updateFeldReport.mock.calls[0][3]).toMatchObject({ location_address: 'Hauptstrasse 21' })
    expect(createFeldIncident).not.toHaveBeenCalled()
    expect(onReported).toHaveBeenCalledOnce()
  })

  it('asks before a swipe throws a changed correction away; an unchanged one just closes', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    renderWithIntl(
      <FeldMeldenSheet open onOpenChange={onOpenChange} personnelId="p-1" token="tok" editing={CORRECTION} onReported={vi.fn()} />,
    )
    await user.type(screen.getByLabelText('Ort'), 'a')
    await user.keyboard('{Escape}')
    expect(onOpenChange).not.toHaveBeenCalled()
    await user.click(await screen.findByRole('button', { name: 'Verwerfen' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('says «too late, use the radio» when the KP took the Meldung over meanwhile (409 / feld_report_taken_over)', async () => {
    const user = userEvent.setup()
    // The message is whatever the client localized it to — the sheet must not depend on it.
    updateFeldReport.mockRejectedValue(
      new ApiError('Le PC a déjà repris cette annonce.', 409, true, 'feld_report_taken_over'),
    )
    renderWithIntl(
      <FeldMeldenSheet open onOpenChange={vi.fn()} personnelId="p-1" token="tok" editing={CORRECTION} onReported={vi.fn()} />,
    )

    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    await user.click(screen.getByRole('button', { name: 'Korrektur senden' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Der KP hat die Meldung bereits übernommen – bitte per Funk melden.'),
    )
  })
})
