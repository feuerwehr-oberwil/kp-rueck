import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const getIntakeContext = vi.hoisted(() => vi.fn())
const createIntakeAlarm = vi.hoisted(() => vi.fn())

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('token=tok'),
}))
vi.mock('@/lib/api-client', () => ({ apiClient: { getIntakeContext, createIntakeAlarm } }))
import { ApiError, NetworkError } from '@/lib/api/types/common'
vi.mock('@/lib/env', () => ({ getApiUrl: () => 'http://test-backend' }))
// The geocoder-backed location field is a product of its own; this form only
// needs "an address went in", so it is reduced to the one input it wraps. The
// two pin buttons stand in for the real component's coordinate paths: picking
// a geocoded suggestion sets a pin, and a CHANGED freetext commit clears it —
// the clearing itself is covered in location-input.test.tsx.
vi.mock('@/components/location/location-input', () => ({
  LocationInput: ({
    address,
    onAddressChange,
    onCoordinatesChange,
    onTyping,
  }: {
    address: string | null
    onAddressChange: (v: string) => void
    onCoordinatesChange: (lat: number | null, lng: number | null) => void
    onTyping?: (text: string) => void
  }) => (
    <div>
      <input id="location_address" aria-label="Ort" value={address ?? ''} onChange={e => onAddressChange(e.target.value)} />
      <button type="button" onClick={() => onCoordinatesChange(47.51666, 7.56234)}>Pin setzen</button>
      <button type="button" onClick={() => onCoordinatesChange(null, null)}>Pin löschen</button>
      <button type="button" onClick={() => onTyping?.('Haupts')}>Halb getippt</button>
    </div>
  ),
}))

import AlarmPage from '@/app/alarm/page'

/** The receipt's own two calls (status + correction) go over plain `fetch`. */
const fetchMock = vi.fn()

/** Answer every `/api/intake/alarm/{id}` call with this receipt state. */
function serveReceiptState(state: { status: string; editable: boolean; vehicles: string[] }) {
  fetchMock.mockImplementation(() =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(state) })
  )
}

/** Renders the page and waits out the token check that gates the form. */
async function renderForm() {
  renderWithIntl(<AlarmPage />)
  await screen.findByLabelText(/Meldung/)
}

/** A status read with no answer and no error until the page gives it up. */
const neverAnswers = (_url: string, init?: RequestInit) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
  })

/** Fill in the minimum and send it, leaving the receipt on screen. The minimum
 *  includes an Einsatzort — the form refuses to review without one. */
async function sendAlarm(user: ReturnType<typeof userEvent.setup>, message: string) {
  const ort = screen.getByLabelText<HTMLInputElement>('Ort')
  if (!ort.value) await user.type(ort, 'Hauptstrasse 12')
  await user.type(screen.getByLabelText(/Meldung/), message)
  await user.click(screen.getByRole('button', { name: 'Weiter' }))
  await user.click(screen.getByRole('button', { name: 'Alarm absenden' }))
  await waitFor(() => expect(createIntakeAlarm).toHaveBeenCalled())
}

/** Take the 20 s status poll and the tab's visibility under control. `shouldAdvanceTime` keeps
 *  the form and `waitFor` alive. Returns the switch: it flips the tab as a browser does. */
function controlTab() {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let visibility: DocumentVisibilityState = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  return (next: DocumentVisibilityState) => {
    visibility = next
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
  }
}

describe('AlarmPage', () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.clearAllMocks()
    getIntakeContext.mockResolvedValue({ event: { id: 'e-1', name: 'Sturm Oberwil', training_flag: false } })
    createIntakeAlarm.mockResolvedValue({ id: 'inc-1', receipt_token: 'receipt-token' })
    vi.stubGlobal('fetch', fetchMock)
    serveReceiptState({ status: 'incoming', editable: true, vehicles: [] })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('calls a link invalid only when the server refused it; a fault offers another try', async () => {
    const user = userEvent.setup()
    getIntakeContext.mockRejectedValueOnce(new ApiError('Bad Gateway', 502))
    renderWithIntl(<AlarmPage />)
    expect(await screen.findByRole('heading', { name: 'Keine Verbindung' })).toBeInTheDocument()

    getIntakeContext.mockRejectedValueOnce(new ApiError('Der Link ist abgelaufen.', 403))
    await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }))
    expect(await screen.findByRole('heading', { name: 'Link ungültig oder abgelaufen' })).toBeInTheDocument()
    expect(screen.getByText('Beim KP einen neuen Link verlangen.')).toBeInTheDocument()
  })

  it('brings a half-typed alarm back after a reload, and an empty form once it was sent', async () => {
    const user = userEvent.setup()
    const first = renderWithIntl(<AlarmPage />)
    await user.type(await screen.findByLabelText(/Meldung/), 'Keller voll')
    await user.type(screen.getByLabelText('Telefonnummer'), '061 401 00 00')
    await user.click(screen.getByRole('button', { name: 'Halb getippt' }))
    first.unmount()

    const second = renderWithIntl(<AlarmPage />)
    expect(await screen.findByLabelText(/Meldung/)).toHaveValue('Keller voll')
    expect(screen.getByLabelText('Telefonnummer')).toHaveValue('061 401 00 00')
    expect(screen.getByLabelText('Ort')).toHaveValue('Haupts')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    await user.click(screen.getByRole('button', { name: 'Alarm absenden' }))
    await screen.findByRole('button', { name: 'Weiteren Alarm erfassen' })
    second.unmount()

    renderWithIntl(<AlarmPage />)
    expect(await screen.findByLabelText(/Meldung/)).toHaveValue('')
  })

  it('sends nothing until the review step has been read', async () => {
    const user = userEvent.setup()
    await renderForm()

    await user.type(screen.getByLabelText('Ort'), 'Hauptstrasse 12')
    await user.type(screen.getByLabelText(/Meldung/), 'Baum auf der Fahrbahn')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))

    // The step exists to be read, so it shows what was typed — not just a
    // "sicher?" over a form nobody can see any more.
    expect(screen.getByText('Stimmt das so?')).toBeInTheDocument()
    expect(screen.getByText('Baum auf der Fahrbahn')).toBeInTheDocument()
    expect(createIntakeAlarm).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Alarm absenden' }))
    await waitFor(() => expect(createIntakeAlarm).toHaveBeenCalledTimes(1))
    // What follows is a receipt, not a tick: the same rows the review step
    // showed, so "war es 12 oder 21?" is answerable without phoning the KP.
    expect(screen.getByText('Baum auf der Fahrbahn')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Weiteren Alarm erfassen/ })).toBeInTheDocument()
  })

  it('the Meldung grows but stays one line: Shift+Enter goes to the review step, not a new line', async () => {
    const user = userEvent.setup()
    await renderForm()

    await user.type(screen.getByLabelText('Ort'), 'Hauptstrasse 12')
    await user.type(screen.getByLabelText(/Meldung/), 'Baum{Shift>}{Enter}{/Shift}')
    expect(screen.getByText('Stimmt das so?')).toBeInTheDocument()
    expect(screen.getByText('Baum')).toBeInTheDocument()
  })

  it('an Enter that confirms IME text (Safari: keyCode 229) does not send the Meldung', async () => {
    const user = userEvent.setup()
    await renderForm()

    await user.type(screen.getByLabelText('Ort'), 'Hauptstrasse 12')
    const meldung = screen.getByLabelText(/Meldung/)
    await user.type(meldung, 'Baum')
    fireEvent.keyDown(meldung, { key: 'Enter', keyCode: 229 })
    expect(screen.queryByText('Stimmt das so?')).not.toBeInTheDocument()
  })

  // Phone sweep 24.11.2026: the back gesture on «Stimmt das so?» returned nowhere useful – it
  // left /alarm and the typed alarm with it.
  it('the back gesture on the review step returns to the form with everything typed', async () => {
    const user = userEvent.setup()
    await renderForm()
    await user.type(screen.getByLabelText('Ort'), 'Hauptstrasse 12')
    await user.type(screen.getByLabelText(/Meldung/), 'Baum auf der Fahrbahn')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    expect(screen.getByText('Stimmt das so?')).toBeInTheDocument()

    window.history.back()
    expect(await screen.findByLabelText(/Meldung/)).toHaveValue('Baum auf der Fahrbahn')
    expect(screen.getByLabelText('Ort')).toHaveValue('Hauptstrasse 12')
    expect(createIntakeAlarm).not.toHaveBeenCalled()
  })

  // The server may have created the Einsatz before the answer was lost: never «nicht übermittelt».
  it('says an alarm lost on the way is not confirmed and to tell the KP', async () => {
    const user = userEvent.setup()
    createIntakeAlarm.mockRejectedValue(new NetworkError())
    await renderForm()
    await sendAlarm(user, 'Baum auf der Fahrbahn')

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Der Alarm ist nicht bestätigt – die Angaben bleiben im Formular.')
    expect(alert).toHaveTextContent('Bitte per Funk oder Telefon an den KP melden.')
    expect(screen.getByRole('button', { name: 'Alarm absenden' })).toBeEnabled()
  })

  it('a send that fails after the back gesture still says so on the form', async () => {
    const user = userEvent.setup()
    let fail: (err: Error) => void = () => {}
    createIntakeAlarm.mockReturnValue(new Promise((_, reject) => { fail = reject }))
    await renderForm()
    await sendAlarm(user, 'Baum auf der Fahrbahn')

    window.history.back()
    await screen.findByLabelText(/Meldung/)
    fail(new NetworkError())
    expect(await screen.findByRole('alert')).toHaveTextContent('Bitte per Funk oder Telefon an den KP melden.')
  })

  it('keeps the server\'s own reason when it refused the alarm', async () => {
    const user = userEvent.setup()
    createIntakeAlarm.mockRejectedValue(new ApiError('Demo-Modus: Maximale Anzahl Einsätze (50) erreicht.', 403))
    await renderForm()
    await sendAlarm(user, 'Baum auf der Fahrbahn')

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Demo-Modus: Maximale Anzahl Einsätze (50) erreicht.')
    expect(alert).not.toHaveTextContent('per Funk')
  })

  it('puts the Meldung in the Meldung and the Hinweise in the Notizen', async () => {
    const user = userEvent.setup()
    await renderForm()

    await user.type(screen.getByLabelText('Ort'), 'Hauptstrasse 12')
    await user.type(screen.getByLabelText(/Meldung/), 'Wasser im Keller')
    await user.type(screen.getByLabelText('Weitere Hinweise'), 'Anwohner wartet vor dem Haus')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    await user.click(screen.getByRole('button', { name: 'Alarm absenden' }))

    await waitFor(() => expect(createIntakeAlarm).toHaveBeenCalledTimes(1))
    expect(createIntakeAlarm.mock.calls[0][1]).toMatchObject({
      // What the board shows as «Meldung»…
      description: 'Wasser im Keller',
      // …and as «Notizen». Neither one may end up in the other.
      internal_notes: 'Anwohner wartet vor dem Haus',
      // `title` is the address column in all but name — a card reads
      // `location_address || title`, so the Meldung must not be parked there.
      title: 'Hauptstrasse 12',
      location_address: 'Hauptstrasse 12',
    })
  })

  // Owner, 24.11.2026: no «Details ergänzen» fold and no Priorität – Einsatzart and Hinweise
  // are plain fields, and the KP sets the priority on the board.
  it('shows Einsatzart and Hinweise without a fold and asks no Priorität', async () => {
    await renderForm()
    expect(screen.getByLabelText('Weitere Hinweise')).toBeVisible()
    expect(screen.getByText('Einsatzart')).toBeVisible()
    expect(screen.queryByRole('button', { expanded: false, name: /Details/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/Priorität/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Niedrig' })).not.toBeInTheDocument()
  })

  it('files a new alarm as Niedrig, and a correction leaves the KP\'s priority alone', async () => {
    const user = userEvent.setup()
    await renderForm()
    await sendAlarm(user, 'Ölspur')
    expect(createIntakeAlarm.mock.calls[0][1]).toMatchObject({ priority: 'low' })

    await waitFor(() => expect(screen.getAllByRole('button')).toHaveLength(2))
    await user.click(screen.getAllByRole('button')[0])
    await user.click(await screen.findByRole('button', { name: 'Weiter' }))
    expect(screen.queryByText(/Priorität/)).not.toBeInTheDocument()
    await user.click(screen.getAllByRole('button')[0])
    await waitFor(() => expect(fetchMock.mock.calls.some(call => call[1]?.method === 'PUT')).toBe(true))
    const putCall = fetchMock.mock.calls.find(call => call[1]?.method === 'PUT')
    expect(JSON.parse(putCall?.[1]?.body as string)).not.toHaveProperty('priority')
  })

  it('cannot reach the review step without a Meldung — and says so under the field (#120)', async () => {
    const user = userEvent.setup()
    await renderForm()
    // never greyed out: the press is what explains
    const weiter = screen.getByRole('button', { name: 'Weiter' })
    expect(weiter).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    await user.type(screen.getByLabelText('Ort'), 'Hauptstrasse 12')
    await user.click(weiter)
    expect(screen.queryByText('Stimmt das so?')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Ohne Meldung weiss der KP nicht, worum es geht.')
    const meldung = screen.getByRole('textbox', { name: /^Meldung/ })
    expect(meldung).toHaveFocus()
    expect(meldung).toHaveAttribute('aria-invalid', 'true')
  })

  it('cannot reach the review step without an Einsatzort – a pin counts', async () => {
    const user = userEvent.setup()
    await renderForm()

    // A Meldung alone is not enough: a Schadenplatz with no location is the
    // one thing this form must not produce. The press says why AT the field
    // and puts the cursor there.
    await user.type(screen.getByRole('textbox', { name: /^Meldung/ }), 'Baum auf der Fahrbahn')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Ohne Einsatzort kann der KP niemanden schicken.')
    expect(screen.getByLabelText('Ort')).toHaveFocus()

    // Not every meadow has a street: a map pin satisfies the gate too.
    await user.click(screen.getByRole('button', { name: 'Pin setzen' }))
    expect(screen.queryByText('Ohne Einsatzort kann der KP niemanden schicken.')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    expect(await screen.findByText('Stimmt das so?')).toBeInTheDocument()
  })

  it('wears the shared link-page header with the Ereignis as its context line', async () => {
    await renderForm()
    const header = document.querySelector('[data-slot="link-page-header"]')!
    expect(header).toHaveTextContent('Alarm erfassen')
    expect(screen.getByRole('heading', { name: 'Alarm erfassen' })).toBeInTheDocument()
  })

  it('wears the ÜBUNGSMODUS badge in the header row, not in a row of its own (owner, 24.11.2026)', async () => {
    getIntakeContext.mockResolvedValue({ event: { id: 'e-1', name: 'Einsatz Heute', training_flag: true } })
    await renderForm()
    const header = document.querySelector('[data-slot="link-page-header"]')!
    expect(header).toHaveTextContent('Übungsmodus')
    expect(screen.getAllByText('Übungsmodus')).toHaveLength(1)
  })

  it('offers the number pad for the phone number', async () => {
    await renderForm()
    expect(screen.getByLabelText('Telefonnummer')).toHaveAttribute('type', 'tel')
  })

  it('says on the receipt who the KP has sent', async () => {
    const user = userEvent.setup()
    serveReceiptState({ status: 'dispatched', editable: false, vehicles: ['TLF 1'] })
    await renderForm()
    await sendAlarm(user, 'Baum auf der Fahrbahn')

    // The whole point of the status line: «beim KP» is not the same news as
    // «das TLF 1 fährt hin», and the reporter used to learn the difference by
    // radio or not at all.
    await waitFor(() => expect(screen.getByText('Disponiert · TLF 1')).toBeInTheDocument())
    // Once a squad is driving to that address it is not the reporter's to
    // change any more — the correction goes over the radio.
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.getByRole('button', { name: /Weiteren Alarm erfassen/ })).toBeInTheDocument()
  })

  it('lets the reporter fix a typo until the KP disponiert it', async () => {
    const user = userEvent.setup()
    await renderForm()
    await sendAlarm(user, 'Wasser im Keler')

    // The correction link sits in the status row, above «Weiteren Alarm
    // erfassen». Found by position rather than by label: its German string is
    // still in the pending i18n patch, so next-intl renders the key path here.
    await waitFor(() => expect(screen.getAllByRole('button')).toHaveLength(2))
    await user.click(screen.getAllByRole('button')[0])

    // The same form, prefilled — a correction that starts from an empty form is
    // a re-typing exercise, which is how the second typo gets in.
    const message = await screen.findByLabelText(/Meldung/)
    expect(message).toHaveValue('Wasser im Keler')
    await user.clear(message)
    await user.type(message, 'Wasser im Keller')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    // The review step's send button — same reason as above for the position.
    await user.click(screen.getAllByRole('button')[0])

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/intake/alarm/inc-1'),
      expect.objectContaining({ method: 'PUT' }),
    ))
    const putCall = fetchMock.mock.calls.find(call => call[1]?.method === 'PUT')
    expect(putCall?.[0]).toContain('receipt=receipt-token')
    // A connection that hangs ends in the failure text, not in «wird gesendet» for good.
    expect(putCall?.[1]?.signal).toBeInstanceOf(AbortSignal)
    const body = JSON.parse(putCall?.[1]?.body as string) as Record<string, unknown>
    expect(body.description).toBe('Wasser im Keller')
    // `''`, never `null`: the server reads `null` as «unverändert», so a Melder
    // typed in by mistake could otherwise never be taken back out again.
    expect(body.contact).toBe('')
    // «Notizen» is the exception, and it is not sent at all here. The server
    // APPENDS what arrives in that column instead of assigning it, because an
    // operator writes into it too and the receipt may not read it back — so an
    // unchanged hint stays out of the request rather than being posted as a
    // Nachtrag of itself.
    expect(body).not.toHaveProperty('internal_notes')

    // And back on the receipt, now showing what was corrected.
    await waitFor(() => expect(screen.getByText('Wasser im Keller')).toBeInTheDocument())
  })

  it('goes terminal when the receipt poll answers 403 – no correction offer, honest wording', async () => {
    const show = controlTab()
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    // The token has expired or the alarm was archived; the old page swallowed
    // this and kept claiming «noch nicht disponiert» plus a correction button.
    fetchMock.mockImplementation(() =>
      Promise.resolve({ ok: false, status: 403, json: () => Promise.resolve({ detail: 'Beleg abgelaufen' }) })
    )
    await renderForm()
    await sendAlarm(user, 'Baum auf der Fahrbahn')

    await waitFor(() =>
      expect(screen.getByText('Nicht mehr korrigierbar – der Link ist abgelaufen.')).toBeInTheDocument()
    )
    // Only «Weiteren Alarm erfassen» is left — «Meldung korrigieren» is gone.
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.getByRole('button', { name: /Weiteren Alarm erfassen/ })).toBeInTheDocument()

    // And it stays over: no further request on a later tick or on the return to the tab.
    const asked = fetchMock.mock.calls.length
    show('hidden')
    show('visible')
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(fetchMock).toHaveBeenCalledTimes(asked)
  })

  it('does not ask for the status while the tab is hidden, and asks again on the return', async () => {
    const show = controlTab()
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    // Not editable is not the end: the vehicles and «Abgeschlossen» still come, so it keeps asking.
    serveReceiptState({ status: 'dispatched', editable: false, vehicles: [] })
    await renderForm()
    await sendAlarm(user, 'Baum auf der Fahrbahn')
    await screen.findByText('Disponiert')
    const asked = fetchMock.mock.calls.length

    await act(() => vi.advanceTimersByTimeAsync(20_000))
    expect(fetchMock).toHaveBeenCalledTimes(asked + 1)

    show('hidden')
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(fetchMock).toHaveBeenCalledTimes(asked + 1)

    show('visible')
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(asked + 2))
  })

  it('gives up a status read that never answers, and asks again on the next tick', async () => {
    controlTab()
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    // The first read's time limit, in the test's hands.
    const limit = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockImplementationOnce(() => limit.signal)
    // A dead connection.
    fetchMock.mockImplementationOnce(neverAnswers)
    await renderForm()
    await sendAlarm(user, 'Baum auf der Fahrbahn')
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    act(() => limit.abort(new DOMException('timed out', 'TimeoutError')))
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(await screen.findByText('Beim KP – noch nicht disponiert')).toBeInTheDocument()
  })

  it('gives up a read that is out when the tab goes into the background, and asks afresh on the return', async () => {
    const show = controlTab()
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    await renderForm()
    await sendAlarm(user, 'Baum auf der Fahrbahn')
    await screen.findByText('Beim KP – noch nicht disponiert')
    const asked = fetchMock.mock.calls.length

    // The next tick's read is still out when the phone goes into the pocket.
    fetchMock.mockImplementationOnce(neverAnswers)
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    show('hidden')
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(fetchMock).toHaveBeenCalledTimes(asked + 1)

    // Meanwhile the KP has dispatched it. The old read would answer with the status from before.
    serveReceiptState({ status: 'dispatched', editable: false, vehicles: [] })
    show('visible')
    expect(await screen.findByText('Disponiert')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(asked + 2)
  })

  it('asks afresh back on the receipt – a read that was out when the reporter left does not answer', async () => {
    controlTab()
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    await renderForm()
    await sendAlarm(user, 'Baum auf der Fahrbahn')
    await screen.findByText('Beim KP – noch nicht disponiert')

    // A read is out when the reporter opens the correction, and the KP dispatches meanwhile.
    fetchMock.mockImplementationOnce(neverAnswers)
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    await user.click(screen.getByRole('button', { name: 'Meldung korrigieren' }))
    serveReceiptState({ status: 'dispatched', editable: false, vehicles: [] })
    await user.click(await screen.findByRole('button', { name: 'Abbrechen' }))

    // No offer from the answer before: the receipt asks again first.
    expect(await screen.findByText('Disponiert')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Meldung korrigieren' })).not.toBeInTheDocument()
  })

  it('shows a neutral checking state, not the optimistic one, when the first poll fails', async () => {
    const user = userEvent.setup()
    // A phone that lost the network right after sending: the status is simply
    // unknown, and the page must not hard-code «noch korrigierbar».
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('offline')))
    await renderForm()
    await sendAlarm(user, 'Baum auf der Fahrbahn')

    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(screen.getByText('Status wird abgefragt …')).toBeInTheDocument()
    // No correction offer while nothing is known about the alarm's state.
    expect(screen.getAllByRole('button')).toHaveLength(1)
  })

  it('clears the pin explicitly – null, not omitted – when the corrected address became freetext', async () => {
    const user = userEvent.setup()
    await renderForm()
    await user.type(screen.getByLabelText('Ort'), 'Hauptstrasse 12')
    await user.click(screen.getByRole('button', { name: 'Pin setzen' }))
    await sendAlarm(user, 'Wasser im Keller')
    expect(createIntakeAlarm.mock.calls[0][1]).toMatchObject({ location_lat: '47.51666', location_lng: '7.56234' })

    // Into the correction, and the address becomes freetext: the real
    // LocationInput nulls the stale pin on a changed freetext commit — the
    // mock's button stands in for exactly that.
    await waitFor(() => expect(screen.getAllByRole('button')).toHaveLength(2))
    await user.click(screen.getAllByRole('button')[0])
    const ort = await screen.findByLabelText('Ort')
    await user.clear(ort)
    await user.type(ort, 'Hinter dem Schulhaus')
    await user.click(screen.getByRole('button', { name: 'Pin löschen' }))
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    await user.click(screen.getAllByRole('button')[0])

    await waitFor(() => expect(fetchMock.mock.calls.some(call => call[1]?.method === 'PUT')).toBe(true))
    const putCall = fetchMock.mock.calls.find(call => call[1]?.method === 'PUT')
    const body = JSON.parse(putCall?.[1]?.body as string) as Record<string, unknown>
    // The coordinate contract: explicitly present as null ⇒ clear the pin on
    // the server too; omitted would mean «unverändert» and a re-sent value
    // would park the squad on the previous address.
    expect(body).toHaveProperty('location_lat', null)
    expect(body).toHaveProperty('location_lng', null)
    expect(body.location_address).toBe('Hinter dem Schulhaus')
  })

  it('sends the Hinweis along only when the reporter actually changed it', async () => {
    const user = userEvent.setup()
    await renderForm()
    await user.type(screen.getByLabelText('Weitere Hinweise'), 'Zufahrt gesperrt')
    await sendAlarm(user, 'Wasser im Keller')

    await waitFor(() => expect(screen.getAllByRole('button')).toHaveLength(2))
    await user.click(screen.getAllByRole('button')[0])

    const hints = await screen.findByLabelText('Weitere Hinweise')
    await user.clear(hints)
    await user.type(hints, 'Zufahrt doch frei')
    await user.click(screen.getByRole('button', { name: 'Weiter' }))
    await user.click(screen.getAllByRole('button')[0])

    await waitFor(() => expect(fetchMock.mock.calls.some(call => call[1]?.method === 'PUT')).toBe(true))
    const putCall = fetchMock.mock.calls.find(call => call[1]?.method === 'PUT')
    const body = JSON.parse(putCall?.[1]?.body as string) as Record<string, unknown>
    // A changed hint has to reach the KP — dropping the field wholesale would
    // leave the reporter no way to fix their own words. The server appends it,
    // so the operator's «Notizen» survive it either way.
    expect(body.internal_notes).toBe('Zufahrt doch frei')
  })
})
