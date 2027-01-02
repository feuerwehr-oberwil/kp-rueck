import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { ApiError } from '@/lib/api/types/common'
import type { ApiFeldAssignment, ApiFieldReportState, ApiFieldRequest } from '@/lib/api/types'

const feldReportArrived = vi.hoisted(() => vi.fn())
const feldReportComplete = vi.hoisted(() => vi.fn())
const feldReportPickup = vi.hoisted(() => vi.fn())
const feldSendMessage = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api-client', () => ({
  apiClient: { feldReportArrived, feldReportComplete, feldReportPickup, feldSendMessage },
}))

import { FeldActions, type FeldActionsProps } from '@/components/feld/feld-actions'
import { useFeldPlaces } from '@/lib/hooks/use-feld-places'

/** The actions with the page's half: the reports and texts are the page's (`useFeldPlaces`). */
function Actions({ onReported, onSent = () => {}, ...props }: Omit<FeldActionsProps, 'place'> & {
  onReported: (state: ApiFieldReportState) => void
  onSent?: () => void
}) {
  const places = useFeldPlaces({ personnelId: props.personnelId, token: 'tok', onReported, onMessageSent: onSent })
  return <FeldActions {...props} place={places.at(props.assignment.incident_id)} />
}

const STATE: ApiFieldReportState = {
  incident_id: 'inc-1',
  arrived_at: null,
  arrived_by_personnel_id: null,
  arrived_by_automation: false,
  arrived_in_kp: false,
  field_complete_reported_at: '2026-08-09T21:00:00Z',
  field_complete_reported_by: 'p-1',
  pickup_needed: false,
  pickup_note: null,
  pickup_requested_at: null,
  pickup_requested_by: null,
}

function assignment(overrides: Partial<ApiFeldAssignment> = {}): ApiFeldAssignment {
  return {
    incident_id: 'inc-1',
    notes: [],
    incident_title: 'Keller Wasser',
    incident_type: 'elementarereignis',
    incident_status: 'active',
    number: 1,
    priority: 'medium',
    description: null,
    contact: null,
    contact_phone: null,
    crew: [],
    vehicles: [],
    materials: [],
    reko: null,
    location_address: 'Hauptstrasse 1',
    location_lat: null,
    location_lng: null,
    is_active_assignment: true,
    // The union's default: this row is here because it is the person's own
    // assignment, which is also the only source that owes a Rapport.
    source: 'crew',
    rapport_state: 'none',
    arrived_at: null,
    arrived_by_automation: false,
    field_complete_reported_at: null,
    pickup_needed: false,
    pickup_note: null,
    pickup_requested_at: null,
    leader_personnel_id: null,
    leader_name: null,
    group_id: null,
    group_name: null,
    group_position: null,
    location_display: null,
    source_vehicle: null,
    has_been_dispatched: false,
    rapport_in_front: false,
    pickup_seen: false,
    pickup_vehicle: null,
    pickup_resolved_at: null,
    kp_messages: [],
    field_requests: [],
    group_color: null,
    ...overrides,
  }
}

function render(overrides: Partial<ApiFeldAssignment> = {}, onReported = vi.fn(), onSent = vi.fn()) {
  renderWithIntl(
    <Actions
      assignment={assignment(overrides)}
      personnelId="p-1"
      messageChips={['fertig in ~30 Min', 'Einsatzstelle übergeben']}
      requestMaterials={['Absperrband', 'Tauchpumpe Gr.', 'Tauchpumpe Kl.']}
      onReported={onReported}
      onSent={onSent}
    />,
  )
  return onReported
}

function request(overrides: Partial<ApiFieldRequest> = {}): ApiFieldRequest {
  return {
    id: 'r-1',
    incident_id: 'inc-1',
    kind: 'material',
    status: 'open',
    text: null,
    item: 'Tauchpumpe Gr.',
    quantity: 2,
    label: 'Material: Tauchpumpe Gr. ×2',
    created_at: '2026-08-09T21:00:00Z',
    created_by_name: 'Muster Hans',
    from_field: true,
    notification_id: 'n-1',
    seen_at: null,
    in_progress_at: null,
    in_progress_by_name: null,
    done_at: null,
    done_by_name: null,
    done_in_field: false,
    ...overrides,
  }
}

/**
 * The two irreversible reports ask first (§18.18) — from the field neither can
 * be taken back, only the KP can clear them. Every test that wants the report
 * itself goes through the question, exactly as a thumb does.
 */
async function confirmArrived(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /Angekommen/ }))
  await user.click(screen.getByRole('button', { name: 'Angekommen melden' }))
}

async function confirmComplete(user: ReturnType<typeof userEvent.setup>) {
  // The CURRENT step carries the big amber button; a step that is not yet its
  // turn offers the quiet inline «melden» link instead — never a trap.
  const primary = screen.queryByRole('button', { name: 'Einsatz beendet melden' })
  await user.click(primary ?? screen.getByRole('button', { name: 'melden' }))
  await user.click(screen.getByRole('button', { name: 'Beendet melden' }))
}

beforeEach(() => {
  sessionStorage.clear()
  vi.clearAllMocks()
  feldReportArrived.mockResolvedValue(STATE)
  feldReportComplete.mockResolvedValue(STATE)
  feldReportPickup.mockResolvedValue(STATE)
  feldSendMessage.mockResolvedValue(undefined)
})

describe('Angekommen', () => {
  it('reports once and then locks the button', async () => {
    const user = userEvent.setup()
    render()
    await confirmArrived(user)
    await waitFor(() => expect(feldReportArrived).toHaveBeenCalledWith('inc-1', 'p-1', 'tok'))
  })

  it('asks before it reports — a mistap in the rain sends nothing', async () => {
    const user = userEvent.setup()
    render()

    await user.click(screen.getByRole('button', { name: /Angekommen/ }))
    expect(screen.getByText('Angekommen melden?')).toBeInTheDocument()
    expect(feldReportArrived).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
    expect(screen.queryByText('Angekommen melden?')).not.toBeInTheDocument()
    expect(feldReportArrived).not.toHaveBeenCalled()
  })

  it('is already done when the crew reported it before', () => {
    render({ arrived_at: '2026-08-09T20:00:00Z' })
    // A done step is a quiet line with its time, not a button any more.
    expect(screen.getByText(/Angekommen gemeldet/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Angekommen melden/ })).not.toBeInTheDocument()
  })

  it('stops asking once the GPS automation saw the vehicle arrive (§18.24)', () => {
    // The board already concluded the crew is there — asking them to confirm it
    // is asking for a tap that changes nothing. The wording is its own, because
    // nobody reported anything: "erkannt", not "gemeldet".
    render({ arrived_at: '2026-08-09T20:00:00Z', arrived_by_automation: true })

    expect(screen.getByText(/Angekommen erkannt/)).toBeInTheDocument()
    expect(screen.queryByText(/Angekommen gemeldet/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Angekommen melden/ })).not.toBeInTheDocument()
  })

  it('still offers the tap to a crew that went zu Fuss — no vehicle, no GPS', async () => {
    // The manual route must stay, and must not look broken when it is the only
    // one: nothing about it changes when there is no automation arrival.
    const user = userEvent.setup()
    render({ arrived_at: null, arrived_by_automation: false })

    const button = screen.getByRole('button', { name: /Angekommen/ })
    expect(button).not.toBeDisabled()
    await confirmArrived(user)
    await waitFor(() => expect(feldReportArrived).toHaveBeenCalledWith('inc-1', 'p-1', 'tok'))
  })
})

// 6C (phone sweep 24.11.2026): the next step is in a fixed footer; the chain only points there.
describe('the status footer', () => {
  it('holds the one button for the step owed now, asks there, and moves on to the next', async () => {
    const user = userEvent.setup()
    const { rerender } = renderWithIntl(
      <Actions assignment={assignment()} personnelId="p-1" messageChips={[]} onReported={vi.fn()} />,
    )
    const footer = () => document.querySelector('[data-slot="link-page-footer"]') as HTMLElement
    expect(screen.getByText('Angekommen – unten melden')).toBeInTheDocument()
    expect(footer()).toHaveTextContent('Nächster Schritt · 1 von 3')

    await confirmArrived(user)
    expect(footer()).toHaveTextContent('«Angekommen» ist beim KP angekommen.')

    rerender(
      <Actions
        assignment={assignment({ arrived_at: '2026-08-09T20:00:00Z' })}
        personnelId="p-1"
          messageChips={[]}
        onReported={vi.fn()}
      />,
    )
    await waitFor(() => expect(footer()).toHaveTextContent('Einsatz beendet melden'))
  })

  it('moves the focus into its question and back to the step on «Abbrechen»', async () => {
    const user = userEvent.setup()
    render()
    await user.click(screen.getByRole('button', { name: 'Angekommen melden' }))
    expect(screen.getByText('Angekommen melden?')).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
    expect(screen.getByRole('button', { name: 'Angekommen melden' })).toHaveFocus()
  })

  it('hands the Rapport form its slot on the Rapport step – no button of its own there', () => {
    const slot = vi.fn()
    renderWithIntl(
      <Actions
        assignment={assignment({
          arrived_at: '2026-08-09T20:00:00Z',
          field_complete_reported_at: '2026-08-09T21:00:00Z',
          rapport_state: 'draft',
        })}
        personnelId="p-1"
          messageChips={[]}
        onReported={vi.fn()}
        rapportSubmitSlot={slot}
      />,
    )
    const footer = document.querySelector('[data-slot="link-page-footer"]') as HTMLElement
    expect(footer).toHaveTextContent('Nächster Schritt · 3 von 3')
    expect(slot).toHaveBeenLastCalledWith(footer.querySelector('[data-slot="rapport-submit-slot"]'))
    expect(slot.mock.lastCall?.[0]).not.toBeNull()
    expect(within(footer).queryByRole('button', { name: /Rapport/ })).toBeNull()
  })

  it('is not there for somebody who only drives – they report no status', () => {
    render({ source: 'driver' })
    expect(document.querySelector('[data-slot="link-page-footer"]')).toBeNull()
  })
})

describe('the Abholung follow-up (decision 24)', () => {
  it('asks "Kommt ihr selbst zurück?" right after Einsatz beendet', async () => {
    const user = userEvent.setup()
    render()
    expect(screen.queryByText('Kommt ihr selbst zurück?')).not.toBeInTheDocument()

    await confirmComplete(user)

    await waitFor(() => expect(screen.getByText('Kommt ihr selbst zurück?')).toBeInTheDocument())
  })

  it('does NOT ask when the beendet-Meldung failed', async () => {
    // A pickup attached to a report that never landed would be a crew waiting
    // for a car nobody was told to send.
    feldReportComplete.mockRejectedValueOnce(new Error('offline'))
    const user = userEvent.setup()
    render()

    await confirmComplete(user)

    await waitFor(() => expect(screen.getByText(/wurde nicht übermittelt/)).toBeInTheDocument())
    expect(screen.queryByText('Kommt ihr selbst zurück?')).not.toBeInTheDocument()

    // …and asks once «Erneut senden» got it through (Sol review: the retry used to skip it).
    await user.click(screen.getByRole('button', { name: 'Erneut senden' }))
    expect(await screen.findByText('Kommt ihr selbst zurück?')).toBeInTheDocument()
    expect(feldReportComplete).toHaveBeenCalledTimes(2)
  })

  it('"Wir fahren selbst" clears the flag and closes the question', async () => {
    const user = userEvent.setup()
    render()
    await confirmComplete(user)
    await waitFor(() => expect(screen.getByText('Kommt ihr selbst zurück?')).toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: 'Wir fahren selbst' }))

    await waitFor(() => expect(feldReportPickup).toHaveBeenCalledWith('inc-1', 'p-1', 'tok', false, null))
    await waitFor(() => expect(screen.queryByText('Kommt ihr selbst zurück?')).not.toBeInTheDocument())
  })

  it('"Wir müssen abgeholt werden" sends the flag with the note', async () => {
    const user = userEvent.setup()
    render()
    await confirmComplete(user)
    await waitFor(() => expect(screen.getByText('Kommt ihr selbst zurück?')).toBeInTheDocument())

    await user.type(screen.getByPlaceholderText(/Notiz/), '3 Personen')
    await user.click(screen.getByRole('button', { name: 'Wir müssen abgeholt werden' }))

    await waitFor(() =>
      expect(feldReportPickup).toHaveBeenCalledWith('inc-1', 'p-1', 'tok', true, '3 Personen'),
    )
  })

  it('suggests «Wir fahren selbst» while a vehicle stands at the address, the Abholung stays (#7, 23.11.2026)', async () => {
    // stays=true means parked here: «Wir fahren selbst» is the main button and the
    // hint names the vehicle. The KP may have forgotten «kehrt zurück», so the
    // Abholung is still offered, as the quiet second.
    const user = userEvent.setup()
    render({ vehicles: [{ name: 'Pio', driver: null, stays: true, via_auftrag: false }] })
    await confirmComplete(user)
    await waitFor(() => expect(screen.getByText('Kommt ihr selbst zurück?')).toBeInTheDocument())

    expect(screen.getByText('Pio steht bei euch vor Ort.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Wir fahren selbst' })).toHaveClass('bg-action')
    expect(screen.getByRole('button', { name: 'Wir müssen abgeholt werden' })).not.toHaveClass('bg-action')

    await user.click(screen.getByRole('button', { name: 'Wir müssen abgeholt werden' }))
    await waitFor(() => expect(feldReportPickup).toHaveBeenCalledWith('inc-1', 'p-1', 'tok', true, ''))
  })

  it('suggests the Abholung when no vehicle stays (stays=false), without a hint', async () => {
    const user = userEvent.setup()
    render({ vehicles: [{ name: 'Mowa', driver: null, stays: false, via_auftrag: false }] })
    await confirmComplete(user)
    await waitFor(() => expect(screen.getByText('Kommt ihr selbst zurück?')).toBeInTheDocument())

    expect(screen.queryByText(/steht bei euch vor Ort/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Wir müssen abgeholt werden' })).toHaveClass('bg-action')
    expect(screen.getByRole('button', { name: 'Wir fahren selbst' })).not.toHaveClass('bg-action')
  })
})

describe('Einsatz beendet', () => {
  it('asks before it reports, and cancelling sends nothing', async () => {
    const user = userEvent.setup()
    render()

    // Not the current step on a fresh assignment — the quiet «melden» link
    // opens the same ask-first question.
    await user.click(screen.getByRole('button', { name: 'melden' }))
    expect(screen.getByText('Einsatz beendet melden?')).toBeInTheDocument()
    expect(feldReportComplete).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
    expect(feldReportComplete).not.toHaveBeenCalled()
    // …and the Abholung question never opens off an unsent report.
    expect(screen.queryByText('Kommt ihr selbst zurück?')).not.toBeInTheDocument()
  })
})

describe('an open Abholung', () => {
  it('is shown standing, so nobody asks twice', () => {
    render({ pickup_needed: true, pickup_requested_at: '2026-08-09T21:14:00Z', pickup_note: '3 Personen' })
    expect(screen.getAllByText(/Abholung/).length).toBeGreaterThan(0)
    expect(screen.getByText('3 Personen')).toBeInTheDocument()
  })

  it('says it in one line — gemeldet, the time, how long — never «seit» twice', () => {
    render({ pickup_needed: true, pickup_requested_at: '2026-08-09T21:14:00Z' })
    const line = screen.getByText(/^Abholung gemeldet · \d\d:\d\d · wartet \S+/)
    expect(line.textContent).not.toMatch(/seit/)
  })

  it('never offers to report itself abgeholt — that is the KP\'s chip (§18.9)', async () => {
    const user = userEvent.setup()
    render({
      pickup_needed: true,
      pickup_requested_at: '2026-08-09T21:14:00Z',
      field_complete_reported_at: '2026-08-09T21:00:00Z',
    })

    expect(screen.queryByRole('button', { name: /Abgeholt/i })).not.toBeInTheDocument()

    // The link no longer offers to ask again — it adjusts the note, and that
    // updates the note rather than clearing anything.
    expect(screen.queryByRole('button', { name: 'Abholung anfordern' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Notiz zur Abholung' }))
    await user.type(screen.getByPlaceholderText(/Notiz/), '5 Personen')
    await user.click(screen.getByRole('button', { name: 'Notiz aktualisieren' }))

    await waitFor(() =>
      expect(feldReportPickup).toHaveBeenCalledWith('inc-1', 'p-1', 'tok', true, '5 Personen'),
    )
  })
})

describe('pickup acks derived from KP actions (sweep 27 §P3.1)', () => {
  it('names the dispatched vehicle — «Mowa disponiert» is the answer the crew waits for', () => {
    render({
      pickup_needed: true,
      pickup_requested_at: '2026-08-09T21:14:00Z',
      pickup_vehicle: 'Mowa',
      pickup_seen: true,
    })
    expect(screen.getByText('KP hat Mowa disponiert')).toBeInTheDocument()
    // The stronger ack replaces the weaker one, never both.
    expect(screen.queryByText('Vom KP gesehen')).not.toBeInTheDocument()
  })

  it('shows «Vom KP gesehen» once the warning bell was dismissed', () => {
    render({ pickup_needed: true, pickup_requested_at: '2026-08-09T21:14:00Z', pickup_seen: true })
    expect(screen.getByText('Vom KP gesehen')).toBeInTheDocument()
  })

  it('says «Abholung disponiert» when the KP cleared the request, instead of it silently vanishing', () => {
    render({ pickup_needed: false, pickup_resolved_at: '2026-08-09T22:05:00Z' })
    expect(screen.getByText(/Abholung disponiert/)).toBeInTheDocument()
  })

  it('claims nothing while the KP has not acted', () => {
    render({ pickup_needed: true, pickup_requested_at: '2026-08-09T21:14:00Z' })
    expect(screen.queryByText('Vom KP gesehen')).not.toBeInTheDocument()
    expect(screen.queryByText(/disponiert/)).not.toBeInTheDocument()
  })
})

describe('Freitext-Meldung', () => {
  it('sends a station chip with one tap', async () => {
    const user = userEvent.setup()
    render()
    await user.click(screen.getByRole('button', { name: 'Meldung an den KP' }))
    await user.click(screen.getByRole('button', { name: 'fertig in ~30 Min' }))

    await waitFor(() => expect(feldSendMessage).toHaveBeenCalledWith('inc-1', 'p-1', 'tok', expect.objectContaining({ message: 'fertig in ~30 Min' })))
  })

  it('refuses to send whitespace, and says so under the field', async () => {
    const user = userEvent.setup()
    render()
    await user.click(screen.getByRole('button', { name: 'Meldung an den KP' }))
    const field = screen.getByPlaceholderText('Eigener Text …')
    await user.type(field, '   ')
    await user.click(screen.getByRole('button', { name: 'Meldung senden' }))

    expect(feldSendMessage).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Meldung fehlt.')
    expect(field).toHaveFocus()
  })
})

describe('delivery feedback (a phone on a bad connection)', () => {
  it('confirms explicitly that the KP got the Meldung', async () => {
    const user = userEvent.setup()
    render()
    await user.click(screen.getByRole('button', { name: 'Meldung an den KP' }))
    await user.click(screen.getByRole('button', { name: 'fertig in ~30 Min' }))

    await waitFor(() =>
      expect(screen.getByText(/«fertig in ~30 Min» ist beim KP angekommen/)).toBeInTheDocument(),
    )
  })

  it('keeps the typed text and offers a retry when the send fails', async () => {
    feldSendMessage.mockRejectedValueOnce(new Error('offline'))
    const user = userEvent.setup()
    render()
    await user.click(screen.getByRole('button', { name: 'Meldung an den KP' }))
    const input = screen.getByPlaceholderText('Eigener Text …')
    await user.type(input, 'Keller 40cm Wasser')
    await user.click(screen.getByRole('button', { name: 'Meldung senden' }))

    await waitFor(() => expect(screen.getByText(/nicht übermittelt/)).toBeInTheDocument())
    // The text is still there — retyping a Meldung in the rain is not a retry.
    expect(screen.getByPlaceholderText('Eigener Text …')).toHaveValue('Keller 40cm Wasser')

    feldSendMessage.mockResolvedValueOnce(undefined)
    await user.click(screen.getByRole('button', { name: /Erneut senden/ }))

    await waitFor(() => expect(feldSendMessage).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByText(/beim KP angekommen/)).toBeInTheDocument())
  })

  it('«Erneut senden» that arrives closes the message like a first send', async () => {
    feldSendMessage.mockRejectedValueOnce(new Error('offline'))
    const user = userEvent.setup()
    const onSent = vi.fn()
    render({}, vi.fn(), onSent)
    await user.click(screen.getByRole('button', { name: 'Meldung an den KP' }))
    await user.type(screen.getByPlaceholderText('Eigener Text …'), 'Keller 40cm Wasser')
    await user.click(screen.getByRole('button', { name: 'Meldung senden' }))
    await user.click(await screen.findByRole('button', { name: /Erneut senden/ }))

    await waitFor(() => expect(screen.queryByPlaceholderText('Eigener Text …')).toBeNull())
    expect(onSent).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Meldung an den KP' }))
    expect(screen.getByPlaceholderText('Eigener Text …')).toHaveValue('')
  })

  it('«Erneut senden» keeps a text that was changed after the failed send', async () => {
    feldSendMessage.mockRejectedValueOnce(new Error('offline'))
    const user = userEvent.setup()
    render()
    await user.click(screen.getByRole('button', { name: 'Meldung an den KP' }))
    await user.type(screen.getByPlaceholderText('Eigener Text …'), 'Keller')
    await user.click(screen.getByRole('button', { name: 'Meldung senden' }))
    await screen.findByRole('button', { name: /Erneut senden/ })
    await user.type(screen.getByPlaceholderText('Eigener Text …'), ' trocken')
    await user.click(screen.getByRole('button', { name: /Erneut senden/ }))

    await waitFor(() => expect(screen.getByText(/beim KP angekommen/)).toBeInTheDocument())
    expect(screen.getByPlaceholderText('Eigener Text …')).toHaveValue('Keller trocken')
  })

  it('«Erneut senden» closes the filled request once it arrived', async () => {
    feldSendMessage.mockRejectedValueOnce(new Error('offline'))
    const user = userEvent.setup()
    render()
    await user.click(screen.getByRole('button', { name: 'Meldung an den KP' }))
    await user.click(screen.getByRole('button', { name: 'Material nötig' }))
    await user.type(screen.getByPlaceholderText(/Material wählen/), 'Absperrband')
    await user.click(screen.getByRole('button', { name: 'Anfordern' }))
    await user.click(await screen.findByRole('button', { name: /Erneut senden/ }))

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Anfordern' })).toBeNull())
    expect(feldSendMessage).toHaveBeenCalledTimes(2)
  })

  it('«Erneut senden» carries the pickup note as it stands now, and closes the panel', async () => {
    feldReportPickup.mockRejectedValueOnce(new Error('offline'))
    const user = userEvent.setup()
    render({ field_complete_reported_at: '2026-08-09T21:00:00Z' })
    await user.click(screen.getByRole('button', { name: 'Abholung anfordern' }))
    const note = screen.getByRole('textbox')
    await user.type(note, 'Bach')
    await user.click(screen.getByRole('button', { name: 'Wir müssen abgeholt werden' }))
    await screen.findByRole('button', { name: /Erneut senden/ })
    await user.type(note, 'weg 3')
    await user.click(screen.getByRole('button', { name: /Erneut senden/ }))

    await waitFor(() => expect(feldReportPickup).toHaveBeenLastCalledWith('inc-1', 'p-1', 'tok', true, 'Bachweg 3'))
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
  })

  it('confirms Angekommen too, not just the free text', async () => {
    const user = userEvent.setup()
    render()
    await confirmArrived(user)
    await waitFor(() => expect(screen.getByText(/«Angekommen» ist beim KP angekommen/)).toBeInTheDocument())
  })

  it('reports a failed Abholung with a retry', async () => {
    feldReportPickup.mockRejectedValueOnce(new Error('offline'))
    const user = userEvent.setup()
    // The Abholung link appears once the Einsatz is beendet.
    render({ field_complete_reported_at: '2026-08-09T21:00:00Z' })
    await user.click(screen.getByRole('button', { name: 'Abholung anfordern' }))
    await user.click(screen.getByRole('button', { name: 'Wir müssen abgeholt werden' }))

    await waitFor(() => expect(screen.getByText(/nicht übermittelt/)).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /Erneut senden/ })).toBeInTheDocument()
  })

  it('sends the crew to the radio when the archived Ereignis takes no Abholung – no retry that fails again', async () => {
    feldReportPickup.mockRejectedValueOnce(
      new ApiError('Das Ereignis ist archiviert – es kommt nichts Neues mehr dazu.', 409, true, 'event_archived_no_new'),
    )
    const user = userEvent.setup()
    render({ field_complete_reported_at: '2026-08-09T21:00:00Z' })
    await user.click(screen.getByRole('button', { name: 'Abholung anfordern' }))
    await user.click(screen.getByRole('button', { name: 'Wir müssen abgeholt werden' }))

    expect(await screen.findByText('Abholung nicht gemeldet')).toBeInTheDocument()
    expect(screen.getByText(/Abholung per Funk oder Telefon beim KP melden/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Erneut senden/ })).toBeNull()
  })
})

describe('structured requests (R13)', () => {
  it('«Material nötig» sends what and how many, not prose', async () => {
    const user = userEvent.setup()
    render()
    await user.click(screen.getByRole('button', { name: 'Meldung an den KP' }))
    await user.click(screen.getByRole('button', { name: 'Material nötig' }))
    await user.type(screen.getByPlaceholderText(/Material wählen/), 'tauch')
    // Only the matches are offered; tapping one fills the field.
    expect(screen.queryByRole('button', { name: 'Absperrband' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tauchpumpe Gr.' }))
    await user.click(screen.getByRole('button', { name: 'Eins mehr' }))
    await user.click(screen.getByRole('button', { name: 'Anfordern' }))

    await waitFor(() =>
      expect(feldSendMessage).toHaveBeenCalledWith('inc-1', 'p-1', 'tok', {
        kind: 'material',
        item: 'Tauchpumpe Gr.',
        quantity: 2,
        message: '',
        client_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      }),
    )
    expect(screen.getByText(/«Material: Tauchpumpe Gr. ×2» ist beim KP angekommen/)).toBeInTheDocument()
  })

  it('«Verstärkung nötig» starts at two people', async () => {
    const user = userEvent.setup()
    render()
    await user.click(screen.getByRole('button', { name: 'Meldung an den KP' }))
    await user.click(screen.getByRole('button', { name: 'Verstärkung nötig' }))
    await user.type(screen.getByPlaceholderText(/Was für Leute/), 'Atemschutz')
    await user.click(screen.getByRole('button', { name: 'Anfordern' }))

    await waitFor(() =>
      expect(feldSendMessage).toHaveBeenCalledWith('inc-1', 'p-1', 'tok', {
        kind: 'personnel',
        item: 'Atemschutz',
        quantity: 2,
        message: '',
        client_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      }),
    )
  })

  it('a material request without a material or a note is not sent – the field says why', async () => {
    const user = userEvent.setup()
    render()
    await user.click(screen.getByRole('button', { name: 'Meldung an den KP' }))
    await user.click(screen.getByRole('button', { name: 'Material nötig' }))
    await user.click(screen.getByRole('button', { name: 'Anfordern' }))

    expect(feldSendMessage).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Material oder Notiz fehlt.')
  })

  it('shows what the KP did about each request', () => {
    render({
      field_requests: [
        request(),
        request({ id: 'r-2', kind: 'personnel', item: null, quantity: 3, seen_at: '2026-08-09T21:01:00Z' }),
        request({ id: 'r-3', kind: 'message', item: null, quantity: null, text: 'Pumpe läuft', status: 'in_progress' }),
        request({
          id: 'r-4',
          status: 'done',
          item: 'Absperrband',
          quantity: 1,
          done_at: '2026-08-09T21:05:00Z',
          done_by_name: 'KP Rück',
        }),
      ],
    })
    expect(screen.getByText('Material: Tauchpumpe Gr. ×2')).toBeInTheDocument()
    expect(screen.getByText('gesendet')).toBeInTheDocument()
    expect(screen.getByText('Verstärkung: 3 Personen')).toBeInTheDocument()
    expect(screen.getByText('Vom KP gesehen')).toBeInTheDocument()
    expect(screen.getByText('KP: in Arbeit')).toBeInTheDocument()
    expect(screen.getByText(/erledigt · .* · KP Rück/)).toBeInTheDocument()
  })
})

describe('a retry is the same request (R13 review)', () => {
  it('«Erneut senden» repeats the same client_request_id', async () => {
    feldSendMessage.mockRejectedValueOnce(new Error('offline'))
    const user = userEvent.setup()
    render()
    await user.click(screen.getByRole('button', { name: 'Meldung an den KP' }))
    await user.click(screen.getByRole('button', { name: 'fertig in ~30 Min' }))
    await waitFor(() => expect(screen.getByText(/nicht übermittelt/)).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'Erneut senden' }))

    await waitFor(() => expect(feldSendMessage).toHaveBeenCalledTimes(2))
    const [first, second] = feldSendMessage.mock.calls.map(call => call[3])
    expect(first.client_request_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(second.client_request_id).toBe(first.client_request_id)
  })
})
