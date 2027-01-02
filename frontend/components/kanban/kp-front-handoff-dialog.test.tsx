import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { makeOperation } from '@/test-utils/operation-fixtures'
import { ApiError } from '@/lib/api/types'
import type { ApiKpFrontHandoff, ApiKpFrontPreview } from '@/lib/api/types'
import type { Operation } from '@/lib/contexts/operations-context'
import { noteFieldEdit, resetFieldSaveForTests } from '@/lib/field-save'
import { intlLocaleFor } from '@/lib/date-locale'
import { formatDateTime, formatTime } from '@/lib/format-time'

type Station = { state: NonNullable<ApiKpFrontHandoff['state']>; training: boolean }

const { api, refresh, station, toast } = vi.hoisted(() => {
  const station: Station = { state: 'ready', training: false }
  return {
    api: { getKpFrontPreview: vi.fn(), handOverToKpFront: vi.fn() },
    refresh: vi.fn(),
    station,
    toast: { warning: vi.fn() },
  }
})

vi.mock('@/lib/api-client', () => ({ apiClient: api }))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/lib/contexts/operations-context', () => ({ useOperations: () => ({ refreshOperations: refresh }) }))
vi.mock('@/lib/contexts/event-context', () => ({
  useEvent: () => ({ selectedEvent: { id: 'event-1', training_flag: station.training } }),
}))
vi.mock('@/lib/hooks/use-integrations', () => ({
  useKpFrontHandoff: () => ({ state: station.state, blocked_reason: null }),
}))

import { KpFrontHandoffDialog, useKpFrontHandoffOffer } from '@/components/kanban/kp-front-handoff-dialog'

const op = makeOperation({
  id: 'op-14',
  number: 14,
  location: 'Langegasse 28, 4104 Oberwil',
  coordinates: [47.51, 7.55],
  notes: 'Rauch aus dem Dachstock',
  incidentType: 'brandbekaempfung',
  priority: 'high',
  contact: 'Bühler Werner',
  contactPhone: '061 111 11 11',
})

/** The server's preview: what would go now, with the reference under the Meldung. */
const preview = (text: string, fingerprint: string): ApiKpFrontPreview => ({
  fingerprint,
  sent: null,
  handed_at: null,
  previous: null,
  correction: false,
  source_priority: 'high',
  alarm_time_known: true,
  meldung: text,
  read_also: [],
  alarm: {
    source: 'kp-rueck',
    source_id: 'op-14',
    title: 'Brand Dachstock',
    text: `${text}\n\nÜbergeben von KP Rück · Einsatz 14`,
    address: 'Langegasse 28, 4104 Oberwil',
    lat: 47.51,
    lng: 7.55,
    type: 'Brandbekämpfung',
    priority: 'HIGH',
    started_at: '2026-07-11T16:40:00Z',
    number: '14',
    upstream_source: null,
    upstream_id: null,
  },
})

/** The footer's button, reduced to what the offer decides: shown or not, and the dialog. */
function Footer({ operation }: { operation: Operation }) {
  const offer = useKpFrontHandoffOffer(operation, true)
  const [open, setOpen] = useState(true)
  if (!offer.shown) return <p>kein Knopf</p>
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>öffnen</button>
      <KpFrontHandoffDialog operation={operation} offReason={offer.offReason} open={open} onOpenChange={setOpen} />
    </>
  )
}

const sendButton = () => screen.getByRole('button', { name: /An KP Front senden/ })

describe('KpFrontHandoffDialog', () => {
  beforeEach(() => {
    api.handOverToKpFront.mockReset()
    toast.warning.mockReset()
    api.getKpFrontPreview.mockReset()
    api.getKpFrontPreview.mockResolvedValue(preview('Rauch aus dem Dachstock', 'fp-1'))
    refresh.mockReset()
    station.state = 'ready'
    station.training = false
    resetFieldSaveForTests()
  })

  it('lists what KP Front gets, keeps the caller here, and closes once KP Front confirmed', async () => {
    api.handOverToKpFront.mockResolvedValue({ created: true, incident: {} })
    renderWithIntl(<Footer operation={op} />)

    expect(await screen.findByText(/Rauch aus dem Dachstock\s+Übergeben von KP Rück · Einsatz 14/)).toBeInTheDocument()
    expect(screen.getByText('Brand Dachstock')).toBeInTheDocument()
    // The pair and the full receipt time (Sol r6): two pins at one address differ only here.
    expect(screen.getByText('· 47.51000, 7.55000')).toBeInTheDocument()
    // In the process's time zone, like the board (CI runs in UTC, a station in Zurich).
    expect(screen.getByText(formatDateTime('2026-07-11T16:40:00Z', intlLocaleFor('de')))).toBeInTheDocument()
    expect(screen.getByText('Hoch')).toBeInTheDocument()
    expect(screen.queryByText('061 111 11 11')).not.toBeInTheDocument()

    await waitFor(() => expect(sendButton()).toBeEnabled())
    await userEvent.click(sendButton())
    expect(api.handOverToKpFront).toHaveBeenCalledWith('op-14', 'fp-1')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('offers nothing while the live link connects the card, and again after it was released', () => {
    const connected = { front_id: 'f1', status: 'linked' } as NonNullable<Operation['kpFrontLink']>
    const { unmount } = renderWithIntl(<Footer operation={{ ...op, kpFrontLink: connected }} />)
    expect(screen.getByText('kein Knopf')).toBeInTheDocument()
    unmount()
    renderWithIntl(<Footer operation={{ ...op, kpFrontLink: { ...connected, status: 'released' } }} />)
    expect(screen.getByText('öffnen')).toBeInTheDocument()
  })

  // Fable hunt 11.12.2026 (kp-rueck-X1): a Divera alarm reaches both apps – the confirm names it
  // and does not promise a new Einsatz.
  it('names the alarm the Einsatz came from, and that KP Front may keep its own Einsatz', async () => {
    const fromDivera = preview('Rauch aus dem Dachstock', 'fp-1')
    api.getKpFrontPreview.mockResolvedValue({ ...fromDivera, alarm: { ...fromDivera.alarm, upstream_source: 'divera', upstream_id: '36591264' } })
    renderWithIntl(<Footer operation={op} />)

    expect(await screen.findByText('Divera 36591264')).toBeInTheDocument()
    expect(screen.getByText(/Hat KP Front diesen Alarm schon, bleibt es bei seinem Einsatz/)).toBeInTheDocument()
    expect(screen.queryByText(/KP Front legt daraus einen Einsatz an/)).not.toBeInTheDocument()
  })

  it('says when KP Front had the Einsatz already and keeps its earlier version', async () => {
    api.handOverToKpFront.mockResolvedValue({ created: false, incident: {} })
    renderWithIntl(<Footer operation={op} />)
    await waitFor(() => expect(sendButton()).toBeEnabled())
    await userEvent.click(sendButton())
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining('behält jene Fassung')))
  })

  it('says when another desk handed it over first, so this version did not go', async () => {
    api.handOverToKpFront.mockResolvedValue({ created: null, incident: { kp_front_handoff_at: '2026-07-11T16:52:00Z' } })
    renderWithIntl(<Footer operation={op} />)
    await waitFor(() => expect(sendButton()).toBeEnabled())
    await userEvent.click(sendButton())
    const at = formatTime('2026-07-11T16:52:00Z', intlLocaleFor('de'))
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining(`schon um ${at} an KP Front`)))
    expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining('diese Fassung ging nicht mit'))
  })

  it('still says this version did not go when the earlier send has no time', async () => {
    api.handOverToKpFront.mockResolvedValue({ created: null, incident: { kp_front_handoff_at: null } })
    renderWithIntl(<Footer operation={op} />)
    await waitFor(() => expect(sendButton()).toBeEnabled())
    await userEvent.click(sendButton())
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith('Dieser Einsatz ging schon an KP Front – diese Fassung ging nicht mit. Adresse und Meldung per Funk abgleichen.'),
    )
  })

  it('offers no send with the refused list when reading it again fails', async () => {
    api.handOverToKpFront.mockRejectedValueOnce(new ApiError('Der Einsatz wurde inzwischen geändert', 409))
    renderWithIntl(<Footer operation={op} />)
    await waitFor(() => expect(sendButton()).toBeEnabled())

    api.getKpFrontPreview.mockRejectedValue(new ApiError('Netzwerkfehler', 503))
    await userEvent.click(sendButton())
    expect(await screen.findByRole('button', { name: 'Erneut versuchen' })).toBeInTheDocument()
    expect(sendButton()).toBeDisabled()

    api.getKpFrontPreview.mockResolvedValue(preview('Rauch aus dem Dachstock', 'fp-3'))
    await userEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }))
    await waitFor(() => expect(sendButton()).toBeEnabled())
  })

  it('says a refusal under the list and keeps the question for a second try', async () => {
    api.handOverToKpFront.mockRejectedValue(new ApiError('KP Front antwortet nicht. Nichts übergeben – nochmals senden', 502))
    renderWithIntl(<Footer operation={op} />)

    await waitFor(() => expect(sendButton()).toBeEnabled())
    await userEvent.click(sendButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('KP Front antwortet nicht')
    await waitFor(() => expect(sendButton()).toBeEnabled())
  })

  it('shows the new version when the Einsatz changed since, and sends that one', async () => {
    api.handOverToKpFront.mockRejectedValueOnce(new ApiError('Der Einsatz wurde inzwischen geändert', 409))
    renderWithIntl(<Footer operation={op} />)
    await waitFor(() => expect(sendButton()).toBeEnabled())

    api.getKpFrontPreview.mockResolvedValue(preview('Rauch aus dem Dachstock, Melderin 079 555 55 55', 'fp-2'))
    await userEvent.click(sendButton())
    expect(await screen.findByText(/Melderin 079 555 55 55/)).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('inzwischen geändert')

    api.handOverToKpFront.mockResolvedValue({ created: true, incident: {} })
    await waitFor(() => expect(sendButton()).toBeEnabled())
    await userEvent.click(sendButton())
    expect(api.handOverToKpFront).toHaveBeenLastCalledWith('op-14', 'fp-2')
  })

  // Astra hunt 2026-12-12 (kp-rueck-X7): the Übung says how to rehearse the hand-over by radio.
  it('in an Übung shows what would go and how to rehearse it, but does not send', async () => {
    station.training = true
    renderWithIntl(<Footer operation={op} />)

    expect(
      screen.getByText('Nur Übung · In KP Front ‹Übung› wählen. Ort und Meldung vorlesen. Ankunft und Rückfahrt per Funk abgleichen.'),
    ).toBeInTheDocument()
    // Still off once the list is in – not only while it loads.
    expect(await screen.findByText('Brand Dachstock')).toBeInTheDocument()
    expect(sendButton()).toBeDisabled()
  })

  // kp-rueck-X8: KP Front knows only Hoch and Normal – the confirm says where «Mittel» goes.
  it('says that a «Mittel» card arrives as «Normal» in KP Front', async () => {
    const low = preview('Rauch', 'fp-1')
    api.getKpFrontPreview.mockResolvedValue({ ...low, source_priority: 'medium', alarm: { ...low.alarm, priority: 'LOW' } })
    // The local card is stale («Niedrig»): the label follows the server's card, read with the list.
    renderWithIntl(<Footer operation={{ ...op, priority: 'low' }} />)

    expect(await screen.findByText('Mittel → Normal in KP Front')).toBeInTheDocument()
    // The row is the alarm time now, not the card's arrival (kp-rueck-X3).
    expect(screen.getByText('Alarmierung')).toBeInTheDocument()
  })

  it('labels the card\'s creation «Erfasst» when no alarm time came', async () => {
    api.getKpFrontPreview.mockResolvedValue({ ...preview('Rauch', 'fp-1'), alarm_time_known: false })
    renderWithIntl(<Footer operation={op} />)

    expect(await screen.findByText('Erfasst')).toBeInTheDocument()
    expect(screen.queryByText('Alarmierung')).not.toBeInTheDocument()
  })

  it('offers no send with the older list when it cannot be read again on reopening', async () => {
    renderWithIntl(<Footer operation={op} />)
    await waitFor(() => expect(sendButton()).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: 'Abbrechen' }))

    api.getKpFrontPreview.mockRejectedValue(new ApiError('Netzwerkfehler', 503))
    await userEvent.click(screen.getByRole('button', { name: 'öffnen' }))
    expect(await screen.findByRole('button', { name: 'Erneut versuchen' })).toBeInTheDocument()
    expect(sendButton()).toBeDisabled()
  })

  it('waits while a Meldung edit is still on its way – the server sends what it has stored', () => {
    noteFieldEdit('op-14', 'notes', 'Rauch aus dem Dachstock, Flammen sichtbar', 'Rauch aus dem Dachstock')
    renderWithIntl(<Footer operation={op} />)

    expect(sendButton()).toBeDisabled()
    // The list reads the stored Meldung once the edit landed, not before.
    expect(api.getKpFrontPreview).not.toHaveBeenCalled()
  })

  // Mock pick 19 B: every Übung offers the rehearsal, also on a training laptop without KP Front.
  it('in an Übung on a system without KP Front shows the list, says so, and does not send', async () => {
    station.state = 'off'
    station.training = true
    renderWithIntl(<Footer operation={op} />)

    expect(await screen.findByText('Brand Dachstock')).toBeInTheDocument()
    expect(screen.getByText('KP Front ist auf diesem System nicht eingerichtet – die Liste zeigt, was ginge.')).toBeInTheDocument()
    expect(screen.getByText(/^Nur Übung · /)).toBeInTheDocument()
    expect(sendButton()).toBeDisabled()
  })

  it('in an Übung in the demo says the rehearsal, not «Im Demo aus»', async () => {
    station.state = 'demo'
    station.training = true
    renderWithIntl(<Footer operation={op} />)

    expect(await screen.findByText('Brand Dachstock')).toBeInTheDocument()
    expect(screen.getByText(/^Nur Übung · /)).toBeInTheDocument()
    expect(screen.queryByText(/Im Demo aus/)).not.toBeInTheDocument()
    expect(screen.queryByText(/nicht eingerichtet/)).not.toBeInTheDocument()
  })

  // Mock pick 23 A (kp-front #995): a moved address goes as a correction, old next to new.
  // The board's card may still predate another desk's hand-over (Sol r2): the preview decides.
  it('offers a moved address as a correction, with the old place and pin next to the new ones', async () => {
    const now = preview('Rauch aus dem Dachstock', 'fp-2')
    api.getKpFrontPreview.mockResolvedValue({
      ...now,
      sent: 'changed',
      handed_at: '2026-07-11T00:30:00Z',
      correction: true,
      alarm: { ...now.alarm, address: 'Hauptstrasse 12', lat: 47.51231, lng: 7.55871 },
      previous: { ...now.alarm, address: 'Hauptstrasse 10', lat: 47.51203, lng: 7.55842 },
    })
    api.handOverToKpFront.mockResolvedValue({ created: false, corrected: true, incident: {} })
    renderWithIntl(<Footer operation={op} />)

    expect(await screen.findByText('Hauptstrasse 10 → Hauptstrasse 12')).toBeInTheDocument()
    expect(screen.getByText('47.51203, 7.55842 → 47.51231, 7.55871')).toBeInTheDocument()
    expect(screen.getByText('Korrektur an KP Front senden?')).toBeInTheDocument()
    expect(screen.getByText(/KP Front bestätigt das nicht – die Adresse auch per Funk durchgeben\.$/)).toBeInTheDocument()
    // KP Front offers only address and pin; the whole card counts when it has to open it anew.
    expect(screen.getByText(/^KP Front bietet der Mannschaft nur Adresse und Koordinaten an .* legt es ihn mit diesem Stand neu an\.$/)).toBeInTheDocument()
    expect(screen.queryByText(/was in der Meldung steht, geht mit/)).not.toBeInTheDocument()

    const correct = screen.getByRole('button', { name: /Korrektur senden/ })
    await waitFor(() => expect(correct).toBeEnabled())
    await userEvent.click(correct)
    expect(api.handOverToKpFront).toHaveBeenCalledWith('op-14', 'fp-2')
    // No success: KP Front answers the same on a closed Einsatz, where it offers nothing.
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
        'Korrektur gesendet, nicht bestätigt. Die neue Adresse per Funk an KP Front durchgeben.',
      ),
    )
  })

  it.each([
    ['unconfirmed', /^Gesendet, nicht bestätigt – KP Front hatte den Einsatz schon\./],
    ['correction_unconfirmed', /Korrektur gesendet, nicht bestätigt – Adresse und andere Änderungen per Funk/],
  ] as const)('says «%s» and sends nothing more', async (sent, words) => {
    api.getKpFrontPreview.mockResolvedValue({ ...preview('Rauch aus dem Dachstock', 'fp-2'), sent, handed_at: '2026-07-11T00:30:00Z' })
    renderWithIntl(<Footer operation={op} />)

    expect(await screen.findByText(words)).toBeInTheDocument()
    expect(sendButton()).toBeDisabled()
  })

  it('once handed over sends nothing more when the address stayed – the rest goes by radio', async () => {
    api.getKpFrontPreview.mockResolvedValue({ ...preview('Rauch, Flammen sichtbar', 'fp-2'), sent: 'changed', handed_at: '2026-07-11T00:30:00Z' })
    renderWithIntl(<Footer operation={op} />)

    // No time: the last send may be a correction later than the hand-over the card names.
    expect(await screen.findByText('Seit dem letzten Senden geändert. Adresse und Meldung per Funk abgleichen.')).toBeInTheDocument()
    expect(screen.getByText('An KP Front übergeben?')).toBeInTheDocument()
    expect(sendButton()).toBeDisabled()
  })

  it('offers nothing where KP Front is not configured', () => {
    station.state = 'off'
    renderWithIntl(<Footer operation={op} />)
    expect(screen.getByText('kein Knopf')).toBeInTheDocument()
  })
})
