/**
 * Archivieren und Löschen sind Einweg-Aktionen (X5).
 *
 * Löschen nimmt jeden Einsatz unter dem Ereignis mit und hat kein Undo — ein
 * zweiter Klick, solange der erste noch unterwegs ist, ist deshalb kein
 * kosmetisches Problem, sondern ein zweiter DELETE auf denselben Datensatz.
 * Gemessen vor dem Fix: ein Doppelklick auf den Bestätigen-Button feuerte
 * zwei Requests, weil der Dialog offen und der Button klickbar blieb.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'

import { renderWithIntl } from '@/test-utils/render-with-intl'
import type { Event } from '@/lib/types/incidents'
import type { ApiEventRestliste } from '@/lib/api/types/feld'
import { ApiError } from '@/lib/api/types/common'

const archiveEvent = vi.hoisted(() => vi.fn())
const deleteEvent = vi.hoisted(() => vi.fn())
const createEvent = vi.hoisted(() => vi.fn())
const updateEvent = vi.hoisted(() => vi.fn())
const role = vi.hoisted(() => ({ isAdmin: true }))
/** What the server says it has; null = exactly the listed ones. */
const serverTotal = vi.hoisted(() => ({ current: null as number | null }))
/** The first read of the list: still out, failed, or answered with nothing. */
const list = vi.hoisted(() => ({ empty: false, loading: false, restoring: false, error: null as string | null, refresh: vi.fn() }))
const EMPTY_RESTLISTE = vi.hoisted((): ApiEventRestliste => ({
  event_id: 'evt-active',
  missing_rapport: [],
  material_on_site: [],
  open_pickups: [],
  open_incidents: [],
  attendees_present: 0,
  incident_total: 0,
  open_pendenzen: [],
  revision: 'r-0',
}))

const nav = vi.hoisted(() => ({ query: '', push: vi.fn(), select: vi.fn() }))
vi.mock('@/components/connection-notice', () => ({ ConnectionNotice: () => null }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(nav.query),
  // the page mounts useGlobalNavigation, which reads the path to know which
  // g-prefix key means «already here»
  usePathname: () => '/events',
}))

vi.mock('@/lib/contexts/event-context', () => ({
  useEvent: () => ({
    events: list.empty ? [] : EVENTS,
    isLoading: list.loading,
    isEventLoaded: !list.restoring,
    error: list.error,
    refreshEvents: list.refresh,
    eventsTotal: serverTotal.current ?? EVENTS.length,
    selectedEvent: null,
    setSelectedEvent: nav.select,
    createEvent,
    updateEvent,
    archiveEvent,
    unarchiveEvent: vi.fn(),
    deleteEvent,
  }),
}))

vi.mock('@/lib/contexts/auth-context', () => ({
  useAuth: () => ({ isAdmin: role.isAdmin, isEditor: true }),
}))

/** Who leads which Ereignis, with a standby box in play. */
const standby = vi.hoisted(() => ({ mirror: false, leads: new Map<string, { holder: string }>() }))
vi.mock('@/lib/contexts/standby-context', () => ({ useStandby: () => ({ ...standby, canTakeOver: true }) }))

vi.mock('@/lib/api-client', () => ({
  apiClient: {
    getPrinterStatus: vi.fn().mockResolvedValue({ enabled: false }),
    // The row chips ask every active row the same question; empty answer here —
    // the chips are not what this test is about.
    getEventRestliste: vi.fn().mockResolvedValue(EMPTY_RESTLISTE),
    getTakeableAlarms: vi.fn().mockResolvedValue([]),
  },
}))

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() } }))

// Chrome around the cards — this test is about the two confirmation dialogs.
vi.mock('@/components/protected-route', () => ({
  ProtectedRoute: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
// The list is not drawn; its naming helper is the real one (the archive dialog names with it).
vi.mock('@/components/events/event-restliste', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/events/event-restliste')>()),
  EventRestliste: () => null,
}))
// Desktop layout by default (jsdom has no matchMedia); the phone block flips it.
const phone = vi.hoisted(() => ({ current: false }))
vi.mock('@/components/ui/use-mobile', () => ({ useIsMobile: () => phone.current }))
vi.mock('@/components/page-navigation', () => ({ PageNavigation: () => null }))
vi.mock('@/components/mobile-bottom-navigation', () => ({ MobileBottomNavigation: () => null }))

import EventsPage from '@/app/events/page'
import { apiClient } from '@/lib/api-client'
import { showFailedRead } from '@/lib/api/http'

function event(overrides: Partial<Event> = {}): Event {
  return {
    id: 'evt-active',
    name: 'Sturm Ost',
    training_flag: false,
    created_at: new Date('2026-08-01T08:00:00Z'),
    updated_at: new Date('2026-08-01T08:00:00Z'),
    archived_at: null,
    archived_by: null,
    last_activity_at: new Date('2026-08-01T09:00:00Z'),
    active_until: new Date('2026-08-02T09:00:00Z'),
    incident_count: 7,
    alarm_count: 0,
    opened_by_alarm: false,
    start_panel_closed: false,
    ...overrides,
  }
}

/** An open Pendenz without an Einsatz, as the Restliste lists it. */
const PENDENZ: ApiEventRestliste['open_pendenzen'][number] = {
  id: 'j-1',
  seq: 4,
  event_id: 'evt-active',
  incident_id: null,
  incident_title: null,
  incident_deleted: false,
  kind: 'manual',
  category: 'manual',
  text: 'Melderin zurückrufen',
  data: null,
  occurred_at: '2026-12-11T20:00:00Z',
  created_at: '2026-12-11T20:00:00Z',
  author_name: 'Huber',
  corrects_id: null,
  due_at: '2026-12-11T21:00:00Z',
  resolves_id: null,
}

const EVENTS: Event[] = [
  event(),
  event({
    id: 'evt-archived',
    name: 'Hochwasser Alt',
    archived_at: new Date('2026-08-02T08:00:00Z'),
  }),
]

/** A call that never settles: the window in which the second click happens. */
function pending() {
  return new Promise<void>(() => {})
}

async function openDialog(name: 'Archivieren' | 'Löschen') {
  const user = userEvent.setup()
  renderWithIntl(<EventsPage />)
  // Löschen lives on archived rows, which sit behind the collapsed Archiv
  // disclosure; Archivieren on the active row. Both hide in the row's ⋯ menu.
  if (name === 'Löschen') {
    await user.click(screen.getByRole('button', { name: 'Archiv (1)' }))
  }
  const rowName = name === 'Löschen' ? 'Hochwasser Alt' : 'Sturm Ost'
  const card = screen
    .getAllByTestId('event-card')
    .find((c) => within(c).queryByText(rowName)) as HTMLElement
  await user.click(within(card).getByRole('button', { name: 'Aktionen' }))
  await user.click(await screen.findByRole('menuitem', { name }))
  return { user, dialog: await screen.findByRole('alertdialog') }
}

beforeEach(() => {
  role.isAdmin = true
  phone.current = false
  serverTotal.current = null
})

describe('Ereignisse — while the list is still read', () => {
  afterEach(() => {
    list.empty = false
    list.loading = false
    list.error = null
    list.restoring = false
  })

  it('draws no row until it knows which one is open', () => {
    list.restoring = true
    renderWithIntl(<EventsPage />)
    expect(screen.getByRole('status')).toHaveTextContent('Ereignisse werden geladen …')
    expect(screen.queryByTestId('event-card')).toBeNull()
  })

  it('says that the read failed, with a retry, not that there are none', async () => {
    list.empty = true
    list.error = 'HTTP 500'
    renderWithIntl(<EventsPage />)
    expect(screen.queryByText(/Keine Ereignisse vorhanden/)).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('Ereignisse nicht geladen')
    // the panel says it: no toast beside it
    expect(showFailedRead('API Fehler')).toBe(false)
    expect(toast.error).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Erneut laden' }))
    expect(list.refresh).toHaveBeenCalledOnce()
  })

  it('does not say that there are none, until the answer says so', () => {
    list.empty = true
    list.loading = true
    const { unmount } = renderWithIntl(<EventsPage />)
    expect(screen.getByRole('status')).toHaveTextContent('Ereignisse werden geladen …')
    expect(screen.queryByText(/Keine Ereignisse vorhanden/)).toBeNull()
    unmount()

    list.loading = false
    renderWithIntl(<EventsPage />)
    expect(screen.getByText(/Keine Ereignisse vorhanden/)).toBeInTheDocument()
  })
})

describe('Ereignisse — a capped list says so', () => {
  afterEach(() => cleanup())

  it('names how many it shows of how many there are, and says nothing when it shows all', async () => {
    serverTotal.current = 640
    renderWithIntl(<EventsPage />)
    expect(await screen.findByTestId('events-capped')).toHaveTextContent(
      'Liste und Suche umfassen die 2 zuletzt aktiven von 640 Ereignissen.',
    )
    cleanup()
    serverTotal.current = null
    renderWithIntl(<EventsPage />)
    await screen.findAllByTestId('event-card')
    expect(screen.queryByTestId('events-capped')).toBeNull()
  })
})

describe('Ereignisse — auf dem Telefon nur wechseln', () => {
  afterEach(() => cleanup())

  it('offers no «Neues Ereignis», no Archivieren, Wiederherstellen or Löschen – the exports stay', async () => {
    phone.current = true
    vi.mocked(apiClient.getEventRestliste).mockClear()
    const user = userEvent.setup()
    renderWithIntl(<EventsPage />)
    expect(screen.queryByRole('button', { name: 'Neues Ereignis' })).toBeNull()
    // The Restliste chips are desk-only, and each row's chips are a request of their own.
    expect(apiClient.getEventRestliste).not.toHaveBeenCalled()

    const active = screen.getAllByTestId('event-card').find((c) => within(c).queryByText('Sturm Ost')) as HTMLElement
    expect(within(active).getByRole('button', { name: 'Auswählen' })).toBeInTheDocument()
    await user.click(within(active).getByRole('button', { name: 'Aktionen' }))
    expect(await screen.findByRole('menuitem', { name: 'Einsatztagebuch (PDF)' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Archivieren' })).toBeNull()
    await user.keyboard('{Escape}')

    await user.click(screen.getByRole('button', { name: 'Archiv (1)' }))
    const archived = screen.getAllByTestId('event-card').find((c) => within(c).queryByText('Hochwasser Alt')) as HTMLElement
    expect(within(archived).queryByRole('button', { name: 'Wiederherstellen' })).toBeNull()
    await user.click(within(archived).getByRole('button', { name: 'Aktionen' }))
    expect(await screen.findByRole('menuitem', { name: 'Einsatztagebuch (PDF)' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Löschen' })).toBeNull()
  })
})

describe('Ereignisse — Archivieren/Löschen bestätigen', () => {
  beforeEach(() => {
    archiveEvent.mockReset()
    deleteEvent.mockReset()
  })

  // Jeder Test endet mit einem offenen Dialog — das ist der Punkt: der Vorgang
  // läuft noch. Radix' FocusScope stellt den Fokus aber erst in einem
  // `setTimeout` nach dem Unmount wieder her. Läuft der erst, wenn Vitest die
  // jsdom-Umgebung schon abgebaut hat, wirft das Dispatchen einen unhandled
  // error — der laut Vitest andere Tests verfälschen kann. Also hier bewusst
  // abhängen und dem Timer eine Runde geben, solange das DOM noch lebt.
  afterEach(async () => {
    cleanup()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  it('löscht einmal, auch bei einem Doppelklick auf «Endgültig löschen»', async () => {
    deleteEvent.mockReturnValue(pending())
    const { user, dialog } = await openDialog('Löschen')

    await user.dblClick(within(dialog).getByRole('button', { name: 'Endgültig löschen' }))

    expect(deleteEvent).toHaveBeenCalledTimes(1)
    expect(deleteEvent).toHaveBeenCalledWith('evt-archived')
  })

  it('archiviert einmal, auch bei einem Doppelklick auf «Archivieren»', async () => {
    archiveEvent.mockReturnValue(pending())
    const { user, dialog } = await openDialog('Archivieren')
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Archivieren' })).toBeEnabled())

    await user.dblClick(within(dialog).getByRole('button', { name: 'Archivieren' }))

    await waitFor(() => expect(archiveEvent).toHaveBeenCalledTimes(1))
    // No open attendance in the mocked Restliste, so the sweep stays off.
    expect(archiveEvent).toHaveBeenCalledWith('evt-active', { checkoutAttendees: false, revision: 'r-0' })
  })

  it('sperrt beide Wege aus dem Löschdialog, solange der Request läuft', async () => {
    deleteEvent.mockReturnValue(pending())
    const { user, dialog } = await openDialog('Löschen')

    const confirm = within(dialog).getByRole('button', { name: 'Endgültig löschen' })
    await user.click(confirm)

    expect(confirm).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Abbrechen' })).toBeDisabled()
    // Esc darf den laufenden Vorgang nicht aus dem Blickfeld nehmen.
    await user.keyboard('{Escape}')
    expect(screen.getByRole('alertdialog')).toBeVisible()
  })

  it('bietet einem Editor auf einem archivierten Ereignis kein Löschen an (nur Admin)', async () => {
    role.isAdmin = false
    const user = userEvent.setup()
    renderWithIntl(<EventsPage />)
    await user.click(screen.getByRole('button', { name: 'Archiv (1)' }))
    const card = screen
      .getAllByTestId('event-card')
      .find((c) => within(c).queryByText('Hochwasser Alt')) as HTMLElement
    await user.click(within(card).getByRole('button', { name: 'Aktionen' }))
    expect(await screen.findByRole('menuitem', { name: 'Einsatztagebuch (PDF)' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Löschen' })).not.toBeInTheDocument()
  })
})

/**
 * Ein Fehlschlag, der nur in der Konsole landet, sieht am KP wie Erfolg aus –
 * der Dialog bleibt zwar offen, aber niemand erfährt warum. Die vier
 * Mutationen der Seite melden sich deshalb wie die Exporte: deutscher Titel
 * («X fehlgeschlagen»), technisches Detail als description.
 */
describe('Ereignisse — Fehlschläge sind sichtbar', () => {
  beforeEach(() => {
    createEvent.mockReset()
    deleteEvent.mockReset()
    vi.mocked(toast.error).mockReset()
  })

  // Gleiche Radix-FocusScope-Begründung wie oben: die Dialoge bleiben offen.
  afterEach(async () => {
    cleanup()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  it('zeigt «Ereignis erstellen fehlgeschlagen» und lässt den Dialog offen', async () => {
    createEvent.mockRejectedValue(new Error('backend down'))
    const user = userEvent.setup()
    renderWithIntl(<EventsPage />)

    await user.click(screen.getAllByRole('button', { name: 'Neues Ereignis' })[0])
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByRole('textbox'), 'Sturm West')
    await user.click(within(dialog).getByRole('button', { name: 'Erstellen' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Ereignis erstellen fehlgeschlagen', {
        description: 'backend down',
      })
    )
    // Offen bleiben heisst: der eingetippte Name ist nicht weg.
    expect(screen.getByRole('dialog')).toBeVisible()
    expect(within(dialog).getByRole('textbox')).toHaveValue('Sturm West')
  })

  it('«Neue Übung starten» from /training: the dialog has «Übung» set, and the new Übung opens /training', async () => {
    nav.query = 'action=create-training'
    createEvent.mockResolvedValue(event({ id: 'evt-new', name: 'Übung Dez', training_flag: true }))
    const user = userEvent.setup()
    try {
      renderWithIntl(<EventsPage />)
      const dialog = await screen.findByRole('dialog')
      expect(within(dialog).getByRole('button', { name: 'Übung' })).toHaveAttribute('aria-pressed', 'true')
      await user.type(within(dialog).getByRole('textbox'), 'Übung Dez')
      await user.click(within(dialog).getByRole('button', { name: 'Erstellen' }))
      await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/training'))
      expect(createEvent).toHaveBeenCalledWith('Übung Dez', true, false, [])
      // Selected before /training opens: else it asks «Welche Übung?» for the old Ereignis.
      expect(nav.select).toHaveBeenCalledWith(expect.objectContaining({ id: 'evt-new' }))
      expect(nav.select.mock.invocationCallOrder[0]).toBeLessThan(nav.push.mock.invocationCallOrder.at(-1)!)
    } finally {
      nav.query = ''
    }
  })

  it('takes the fresh alarms of another Ereignis along, except an unticked one', async () => {
    const offer = (id: string, event_name: string, address: string) => ({
      event_id: id, event_name, alarms: [{ alarm_id: `alarm-${id}`, title: 'Elementarereignis', address }],
    })
    vi.mocked(apiClient.getTakeableAlarms).mockResolvedValueOnce([offer('a', 'Alte Lage', 'Musterweg 3'), offer('b', 'Zweite Lage', 'Testgasse 1')])
    createEvent.mockResolvedValue(event({ id: 'evt-new', alarm_count: 0 }))
    const user = userEvent.setup()
    renderWithIntl(<EventsPage />)
    await user.click(screen.getAllByRole('button', { name: 'Neues Ereignis' })[0])
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByRole('checkbox', { name: /1 Einsatz von «Alte Lage» übernehmen.*Musterweg 3/ })).toBeChecked()
    await user.click(within(dialog).getByRole('checkbox', { name: /Zweite Lage/ }))
    await user.type(within(dialog).getByRole('textbox'), 'Sturm West')
    await user.click(within(dialog).getByRole('button', { name: 'Erstellen' }))

    await waitFor(() => expect(createEvent).toHaveBeenCalledWith('Sturm West', false, true, [{ event_id: 'a', alarm_ids: ['alarm-a'] }]))
    // Somebody started on it meanwhile: the new board is empty, and the page says why.
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('nicht übernommen')))
  })

  describe('the alarms of other Ereignisse, before they are read', () => {
    const offers = [{ event_id: 'a', event_name: 'Alte Lage', alarms: [{ alarm_id: 'alarm-a', title: 'Brand', address: null }] }]
    const openNew = async () => {
      createEvent.mockReset().mockResolvedValue(event({ id: 'evt-new', alarm_count: 1 }))
      const user = userEvent.setup()
      renderWithIntl(<EventsPage />)
      await user.click(screen.getAllByRole('button', { name: 'Neues Ereignis' })[0])
      const dialog = await screen.findByRole('dialog')
      await user.type(within(dialog).getByRole('textbox'), 'Sturm West')
      return { user, dialog }
    }

    it('«Erstellen» waits for them and takes them along', async () => {
      let answer = (_: typeof offers) => {}
      vi.mocked(apiClient.getTakeableAlarms).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      const { user, dialog } = await openNew()
      await user.click(within(dialog).getByRole('button', { name: 'Erstellen' }))
      expect(createEvent).not.toHaveBeenCalled()
      await act(async () => answer(offers))
      await waitFor(() => expect(createEvent).toHaveBeenCalledWith('Sturm West', false, true, [{ event_id: 'a', alarm_ids: ['alarm-a'] }]))
    })

    it('says that they failed, and offers a retry or to create without', async () => {
      vi.mocked(apiClient.getTakeableAlarms).mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'))
      const { user, dialog } = await openNew()
      expect(await within(dialog).findByText('Die Alarme anderer Ereignisse sind nicht geladen')).toBeInTheDocument()
      await user.click(within(dialog).getByRole('button', { name: 'Erneut versuchen' }))
      await user.click(await within(dialog).findByRole('button', { name: 'Ohne Alarme erstellen' }))
      await waitFor(() => expect(createEvent).toHaveBeenCalledWith('Sturm West', false, true, []))
    })
  })

  it('zeigt «Löschen fehlgeschlagen» und lässt den Dialog offen', async () => {
    deleteEvent.mockRejectedValue(new Error('nicht erreichbar'))
    const { user, dialog } = await openDialog('Löschen')

    await user.click(within(dialog).getByRole('button', { name: 'Endgültig löschen' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Löschen fehlgeschlagen', {
        description: 'nicht erreichbar',
      })
    )
    expect(screen.getByRole('alertdialog')).toBeVisible()
  })
})

/**
 * Archivieren wartet auf die Restliste (hunt 2026-11-24): ein schneller Klick
 * archivierte, bevor die Warnungen da waren – und ohne das Auschecken.
 */
describe('Ereignisse — Archivieren wartet auf die Prüfung', () => {
  beforeEach(() => {
    archiveEvent.mockReset()
  })
  afterEach(async () => {
    cleanup()
    await new Promise((resolve) => setTimeout(resolve, 0))
    vi.mocked(apiClient.getEventRestliste).mockResolvedValue(EMPTY_RESTLISTE)
  })

  it('lässt nicht archivieren, solange offene Einsätze und Anwesenheit geprüft werden', async () => {
    vi.mocked(apiClient.getEventRestliste).mockReturnValue(new Promise(() => {}))
    const { dialog } = await openDialog('Archivieren')

    expect(within(dialog).getByText('Offene Einsätze, Abholungen und Anwesenheit werden geprüft …')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Archivieren' })).toBeDisabled()
  })

  it('with open Einsätze: the focus is on «Abbrechen», Enter does not archive, and the rows name them as the board does', async () => {
    vi.mocked(apiClient.getEventRestliste).mockResolvedValue({
      ...EMPTY_RESTLISTE,
      incident_total: 1,
      attendees_present: 3,
      open_incidents: [
        {
          incident_id: 'i-7',
          title: 'Überflutete Unterführung',
          number: 7,
          location_address: 'Bahnhofstrasse 22, 4104 Oberwil',
          location_display: 'Bahnhofstrasse 22',
          status: 'reko',
          rapport_state: 'none',
          pickup_note: null,
          since: null,
        },
      ],
    })
    const { user, dialog } = await openDialog('Archivieren')

    const confirm = await within(dialog).findByRole('button', { name: 'Trotzdem archivieren' })
    await waitFor(() => expect(confirm).toBeEnabled())
    expect(within(dialog).getByText('7 · Bahnhofstrasse 22')).toBeInTheDocument()
    expect(within(dialog).getByText('«Wiederherstellen» macht das Auschecken nicht rückgängig.')).toBeInTheDocument()
    // The check-out tick keeps its default.
    expect(within(dialog).getByRole('checkbox')).toBeChecked()
    expect(within(dialog).getByRole('button', { name: 'Abbrechen' })).toHaveFocus()

    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(archiveEvent).not.toHaveBeenCalled()
  })

  // Fable hunt 11.12.2026 (kp-rueck-2): an archived Ereignis never rings for a due Pendenz.
  it('names the open Pendenzen with the way to the Verlauf, and archives only «trotzdem»', async () => {
    vi.mocked(apiClient.getEventRestliste).mockResolvedValue({ ...EMPTY_RESTLISTE, open_pendenzen: [PENDENZ] })
    const { user, dialog } = await openDialog('Archivieren')

    expect(await within(dialog).findByText('1 Pendenz offen')).toBeInTheDocument()
    expect(within(dialog).getByText('Melderin zurückrufen')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Im Verlauf zeigen' })).toBeInTheDocument()
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Trotzdem archivieren' })).toBeEnabled())
    // Pendenzen alone are open work too: Enter does not archive.
    expect(within(dialog).getByRole('button', { name: 'Abbrechen' })).toHaveFocus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(archiveEvent).not.toHaveBeenCalled()
  })

  // Astra hunt 2026-12-12 (kp-rueck-13): the check is from when the dialog opened – another desk
  // may add work. The server compares the check's revision; a changed one archives nothing.
  it('sends the revision it showed; a changed check is shown again before anything is archived', async () => {
    let deskBAdded = false
    vi.mocked(apiClient.getEventRestliste).mockImplementation(async () =>
      deskBAdded ? { ...EMPTY_RESTLISTE, open_pendenzen: [PENDENZ], revision: 'r-1' } : EMPTY_RESTLISTE,
    )
    archiveEvent.mockRejectedValueOnce(
      new ApiError('Seit der Prüfung geändert', 409, true, 'event_archive_check_changed'),
    )
    archiveEvent.mockResolvedValue(undefined)
    const { user, dialog } = await openDialog('Archivieren')
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Archivieren' })).toBeEnabled())

    deskBAdded = true
    await user.click(within(dialog).getByRole('button', { name: 'Archivieren' }))
    expect(await within(dialog).findByText('1 Pendenz offen')).toBeInTheDocument()
    expect(archiveEvent).toHaveBeenLastCalledWith('evt-active', { checkoutAttendees: false, revision: 'r-0' })
    expect(toast.warning).toHaveBeenCalledWith('Seit der Prüfung geändert – bitte erneut prüfen.')
    expect(toast.error).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Trotzdem archivieren' }))
    await waitFor(() => expect(archiveEvent).toHaveBeenCalledTimes(2))
    expect(archiveEvent).toHaveBeenLastCalledWith('evt-active', { checkoutAttendees: false, revision: 'r-1' })
  })

  // Astra hunt 2026-12-12 (kp-rueck-14): a draft rapport is easy to forget at the last step.
  it('names the open Rapporte of closed cards, with the drafts and the way to them', async () => {
    const card = (id: string, number: number, status: string, rapport_state: 'none' | 'draft') => ({
      incident_id: id,
      title: `Karte ${number}`,
      number,
      location_address: null,
      location_display: `Weg ${number}`,
      status,
      rapport_state,
      pickup_note: null,
      since: null,
    })
    vi.mocked(apiClient.getEventRestliste).mockResolvedValue({
      ...EMPTY_RESTLISTE,
      missing_rapport: [card('i-1', 1, 'complete', 'draft'), card('i-2', 2, 'complete', 'none'), card('i-3', 3, 'reko', 'none')],
    })
    const { user, dialog } = await openDialog('Archivieren')

    expect(await within(dialog).findByText('2 Rapporte offen · 1 Entwurf')).toBeInTheDocument()
    expect(within(dialog).getByText('1 · Weg 1, 2 · Weg 2')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Rapporte prüfen' })).toBeInTheDocument()
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Trotzdem archivieren' })).toBeEnabled())
    // Open Rapporte alone are open work too (Sol review): Enter does not archive.
    expect(within(dialog).getByRole('button', { name: 'Abbrechen' })).toHaveFocus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(archiveEvent).not.toHaveBeenCalled()
  })

  // Sol review: Railway rolls the frontend out before or after the backend.
  it('takes an answer without Pendenzen (an older backend) as a failed check', async () => {
    const { open_pendenzen: _, ...older } = EMPTY_RESTLISTE
    vi.mocked(apiClient.getEventRestliste).mockResolvedValue(older as typeof EMPTY_RESTLISTE)
    const { dialog } = await openDialog('Archivieren')

    await within(dialog).findByText('Restliste nicht geladen')
  })

  // Sol review round 2: an older backend without `revision` does not recheck at the archive.
  it('takes an answer without a revision (an older backend) as a failed check', async () => {
    vi.mocked(apiClient.getEventRestliste).mockResolvedValue({ ...EMPTY_RESTLISTE, revision: '' })
    const { dialog } = await openDialog('Archivieren')

    await within(dialog).findByText('Restliste nicht geladen')
  })

  it('sagt, wenn die Prüfung fehlschlägt, und archiviert dann nur ausdrücklich ohne sie', async () => {
    vi.mocked(apiClient.getEventRestliste).mockRejectedValue(new Error('offline'))
    archiveEvent.mockReturnValue(pending())
    const { user, dialog } = await openDialog('Archivieren')

    await within(dialog).findByText('Restliste nicht geladen')
    expect(within(dialog).getByRole('button', { name: 'Erneut versuchen' })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Ohne Restlistenprüfung archivieren' }))

    // Attendance unknown: the checkbox (on by default) is the answer.
    expect(archiveEvent).toHaveBeenCalledWith('evt-active', { checkoutAttendees: true })
  })

  it('keeps the failure on screen during the next check, and archives nothing until it answers', async () => {
    vi.mocked(apiClient.getEventRestliste).mockRejectedValue(new Error('offline'))
    const { user, dialog } = await openDialog('Archivieren')
    const retry = await within(dialog).findByRole('button', { name: 'Erneut versuchen' })
    vi.mocked(apiClient.getEventRestliste).mockReturnValue(new Promise(() => {}))
    await user.click(retry)

    expect(retry).toHaveAttribute('aria-busy', 'true')
    expect(within(dialog).getByText('Restliste nicht geladen')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Ohne Restlistenprüfung archivieren' }))
    expect(archiveEvent).not.toHaveBeenCalled()
  })
})

describe('Ereignisse — Umbenennen', () => {
  beforeEach(() => {
    updateEvent.mockReset()
    vi.mocked(toast.error).mockReset()
  })
  afterEach(async () => {
    cleanup()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  async function openRename(rowName: string) {
    const user = userEvent.setup()
    renderWithIntl(<EventsPage />)
    if (rowName === 'Hochwasser Alt') await user.click(screen.getByRole('button', { name: 'Archiv (1)' }))
    const card = screen.getAllByTestId('event-card').find((c) => within(c).queryByText(rowName)) as HTMLElement
    await user.click(within(card).getByRole('button', { name: 'Aktionen' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Umbenennen' }))
    const field = within(await screen.findByRole('dialog')).getByRole('textbox')
    expect(field).toHaveValue(rowName)
    await user.clear(field)
    return { user, field }
  }

  it.each([
    ['Sturm Ost', 'evt-active'],
    ['Hochwasser Alt', 'evt-archived'],
  ])('an editor saves the new name of «%s» without the spaces around it', async (rowName, id) => {
    role.isAdmin = false
    updateEvent.mockResolvedValue(undefined)
    const { user, field } = await openRename(rowName)
    await user.type(field, ' Silvester 2027 {Enter}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(updateEvent).toHaveBeenCalledExactlyOnceWith(id, { name: 'Silvester 2027' })
  })

  it.each([
    { where: 'the hosted board', mirror: false, holder: 'standby' },
    { where: 'the standby box', mirror: true, holder: 'hosted' },
  ])('is not offered on $where while the other system leads the Ereignis', async ({ mirror, holder }) => {
    standby.mirror = mirror
    standby.leads.set('evt-active', { holder })
    try {
      const user = userEvent.setup()
      renderWithIntl(<EventsPage />)
      await user.click(screen.getAllByRole('button', { name: 'Aktionen' })[0])
      expect(await screen.findByRole('menuitem', { name: 'Archivieren' })).toBeVisible()
      expect(screen.queryByRole('menuitem', { name: 'Umbenennen' })).toBeNull()
    } finally {
      standby.mirror = false
      standby.leads.clear()
    }
  })

  it('sends no empty name, and keeps the typed one when the save fails', async () => {
    updateEvent.mockRejectedValue(new Error('backend down'))
    const { user, field } = await openRename('Sturm Ost')
    await user.keyboard('{Enter}')
    expect(updateEvent).not.toHaveBeenCalled()
    expect(screen.getByText(/^Name fehlt/)).toBeVisible()
    await user.type(field, 'Sturm West{Enter}')
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Name nicht gespeichert', { description: 'backend down' }),
    )
    expect(field).toHaveValue('Sturm West')
  })
})
