/**
 * Einstellungen — die drei Abschnitte, die schreiben oder filtern.
 *
 * Allgemein: ein Koordinatenwert ausserhalb des Bereichs wird NICHT gespeichert
 * und bleibt zum Korrigieren stehen; ein Komma wird zum Punkt. Import: Vorschau
 * im gewählten Modus, «Ersetzen» fragt vorher und nennt, was verloren geht.
 * Audit: die Filter gehen als Query an den Server, die Suche filtert lokal.
 *
 * Geschrieben als Sicherheitsnetz, bevor Import und Audit aus der 2100-Zeilen-
 * Seite in eigene Hooks und Komponenten wandern (2026-09-23).
 */

import { describe, expect, it, vi, beforeEach } from 'vitest'
import { cleanup, screen, waitFor, within, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { toast } from 'sonner'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const params = vi.hoisted(() => ({ current: new URLSearchParams() }))
const push = vi.hoisted(() => vi.fn())
// The board's refresh after a settings save (no board under this test).
vi.mock('@/components/connection-notice', () => ({ ConnectionNotice: () => null }))
vi.mock('@/lib/contexts/operations-context', () => ({ useOperations: () => ({ refreshOperations: async () => true }) }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  useSearchParams: () => params.current,
  usePathname: () => '/settings',
}))

const role = vi.hoisted(() => ({ isAdmin: true }))
vi.mock('@/lib/contexts/auth-context', () => ({
  useAuth: () => ({ isEditor: true, isAdmin: role.isAdmin, isAuthenticated: true }),
}))
vi.mock('@/lib/contexts/event-context', () => ({
  useEvent: () => ({
    events: [
      { id: 'evt-1', name: 'Sturm Ost', training_flag: false, archived_at: null },
    ],
    isLoading: false,
  }),
}))

const api = vi.hoisted(() => ({
  getDemoStatus: vi.fn(),
  getAllSettings: vi.fn(),
  updateSetting: vi.fn(),
  getAuditLogs: vi.fn(),
  getAllPersonnel: vi.fn(),
  // Personal asks which provider syncs the roster; not this test's question – never answers.
  getIntegrations: vi.fn(() => new Promise(() => {})),
  getVehicles: vi.fn(),
  getAllMaterials: vi.fn(),
  previewExcelImport: vi.fn(),
  executeExcelImport: vi.fn(),
  exportEventAudit: vi.fn(),
}))
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  apiClient: api,
}))

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn() }) }))

// Chrome and neighbours — not what this test is about.
vi.mock('@/components/protected-route', () => ({
  ProtectedRoute: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
const offlineMap = vi.hoisted((): { tiles: string; own: { base: object | null; photo: null } | null } => ({ tiles: 'checking', own: null }))
const phone = vi.hoisted(() => ({ current: false }))
vi.mock('@/components/ui/use-mobile', () => ({ useIsMobile: () => phone.current }))
vi.mock('@/components/page-navigation', () => ({ PageNavigation: () => null }))
vi.mock('@/components/mobile-bottom-navigation', () => ({ MobileBottomNavigation: () => null }))
vi.mock('@/components/settings/branding-settings', () => ({ BrandingSettings: () => null }))
vi.mock('@/lib/hooks/use-tile-availability', () => ({
  useTileAvailability: () => ({ availability: { status: offlineMap.tiles }, recheck: vi.fn() }),
}))
vi.mock('@/lib/hooks/use-own-map', () => ({ useOwnMap: () => offlineMap.own }))

import SettingsPage from '@/app/settings/page'

function openSection(section: string) {
  params.current = new URLSearchParams({ section })
  return renderWithIntl(<SettingsPage />)
}

beforeEach(() => {
  role.isAdmin = true
  phone.current = false
  Object.assign(offlineMap, { tiles: 'checking', own: null })
  params.current = new URLSearchParams()
  push.mockReset()
  api.getDemoStatus.mockReset().mockResolvedValue(null)
  api.getAllSettings.mockReset().mockResolvedValue({ home_city: 'Oberwil', firestation_latitude: '47.5' })
  api.updateSetting.mockReset().mockImplementation(async (key: string, value: string) => ({ key, value }))
  api.getAuditLogs.mockReset().mockResolvedValue([])
  api.getAllPersonnel.mockReset().mockResolvedValue(new Array(18).fill({}))
  api.getVehicles.mockReset().mockResolvedValue(new Array(4).fill({}))
  api.getAllMaterials.mockReset().mockResolvedValue(new Array(30).fill({}))
  api.previewExcelImport.mockReset()
  api.executeExcelImport.mockReset()
  api.exportEventAudit.mockReset()
})

describe('Einstellungen › Allgemein — speichern', () => {
  it('stores a changed text value on blur once, and nothing when it did not change', async () => {
    const user = userEvent.setup()
    openSection('general')
    const field = await screen.findByLabelText('Einsatzgebiet (Ort)')
    expect(field).toHaveValue('Oberwil')

    fireEvent.blur(field)
    expect(api.updateSetting).not.toHaveBeenCalled()

    // A save that is still running: the field is disabled meanwhile, and a focused field
    // that becomes disabled loses its focus (the HTML focus fixup – a second blur).
    const save = Promise.withResolvers<{ key: string; value: string }>()
    api.updateSetting.mockImplementation(() => save.promise)
    await user.clear(field)
    await user.type(field, 'Therwil')
    fireEvent.blur(field)
    await waitFor(() => expect(field).not.toHaveFocus())
    save.resolve({ key: 'home_city', value: 'Therwil' })
    await waitFor(() => expect(field).toBeEnabled())
    expect(api.updateSetting).toHaveBeenCalledTimes(1)
    expect(api.updateSetting).toHaveBeenCalledWith('home_city', 'Therwil')
  })

  it('refuses an out-of-range coordinate, keeps it for correcting, and saves the fixed one with a dot and 6 decimals', async () => {
    const user = userEvent.setup()
    openSection('general')
    const field = await screen.findByLabelText('Magazin – Breitengrad')

    await user.clear(field)
    await user.type(field, '95')
    fireEvent.blur(field)
    expect(await screen.findByText('Muss zwischen -90 und 90 liegen.')).toBeInTheDocument()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field).toHaveValue('95')
    expect(api.updateSetting).not.toHaveBeenCalled()

    await user.clear(field)
    await user.type(field, 'abc')
    fireEvent.blur(field)
    expect(await screen.findByText('Keine gültige Zahl.')).toBeInTheDocument()
    expect(api.updateSetting).not.toHaveBeenCalled()

    // Typing clears the error; a comma decimal is saved as a dot, with the coordinates' 6 places.
    await user.clear(field)
    expect(screen.queryByText('Keine gültige Zahl.')).not.toBeInTheDocument()
    await user.type(field, '47,5164')
    fireEvent.blur(field)
    await waitFor(() => expect(api.updateSetting).toHaveBeenCalledWith('firestation_latitude', '47.516400'))
    expect(field).toHaveValue('47.516400')
  })
})

const PREVIEW = {
  mode: 'replace',
  personnel_total: 2,
  vehicles_total: 0,
  materials_total: 0,
  personnel_preview: [
    { name: 'Neu Eins', role: 'AdF', status: 'available' },
    { name: 'Neu Zwei', role: null, status: 'available' },
  ],
  vehicles_preview: [],
  materials_preview: [],
  deletions: {
    personnel: 18,
    vehicles: 4,
    materials: 30,
    incident_assignments: 5,
    active_incident_assignments: 0,
  },
}

// The import section is a lazy chunk (`lazy-sections.tsx`): on the first mount in this file
// the file input is there only after the chunk has loaded, so this waits for it.
async function chooseFile(user: ReturnType<typeof userEvent.setup>) {
  const input = await waitFor(() => {
    const el = document.getElementById('file-upload')
    if (!(el instanceof HTMLInputElement)) throw new Error('the file input is not there yet')
    return el
  })
  await user.upload(input, new File(['x'], 'roster.xlsx'))
  expect(await screen.findByText('roster.xlsx')).toBeInTheDocument()
}

describe('Einstellungen › Allgemein — «Nur Offline»', () => {
  it.each([
    { own: null, offered: true },
    { own: { base: {}, photo: null }, offered: true },
    { own: { base: null, photo: null }, offered: false },
  ])('without the tile server it is offered unless the own copy is known to be missing ($offered)', async ({ own, offered }) => {
    Object.assign(offlineMap, { tiles: 'missing', own })
    openSection('general')
    await userEvent.click(await screen.findByRole('combobox', { name: 'Karten-Modus' }))
    const option = await screen.findByRole('option', { name: /Nur Offline/ })
    if (offered) expect(option).not.toHaveAttribute('aria-disabled')
    else expect(option).toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByText(/Kartenkopie auf diesem Server/) !== null).toBe(own?.base != null)
  })
})

describe('Einstellungen › Telefon — nur Ansicht, ausser «Dieses Gerät»', () => {
  it('shows a station section with its values, every control disabled, under one line', async () => {
    phone.current = true
    openSection('general')
    const field = await screen.findByLabelText('Einsatzgebiet (Ort)')
    expect(field).toHaveValue('Oberwil')
    expect(field).toBeDisabled()
    expect(screen.getByRole('note').textContent).toBe('Nur Ansicht – Einstellungen werden am Desktop geändert.')
  })

  it.each(['device', 'telemetry'])('leaves «%s» editable – this phone only, or a problem report', (section) => {
    phone.current = true
    openSection(section)
    expect(screen.queryByRole('note')).toBeNull()
    expect(document.querySelector('fieldset:disabled')).toBeNull()
  })

  // The phone sweep 24.11.2026: a bare /settings opened on «Allgemein», all of it disabled.
  it('opens a bare /settings on «Dieses Gerät», a section link still on its section', () => {
    phone.current = true
    renderWithIntl(<SettingsPage />)
    expect(screen.getAllByRole('combobox')[0]).toHaveTextContent('Dieses Gerät')
    cleanup()
    openSection('general')
    expect(screen.getAllByRole('combobox')[0]).toHaveTextContent('Allgemein')
  })

  it('Personal: the line, then its own read-only list whose search still works', async () => {
    phone.current = true
    api.getAllPersonnel.mockResolvedValue([])
    openSection('personnel')
    expect(screen.getByRole('note')).toBeInTheDocument()
    expect(document.querySelector('fieldset:disabled')).toBeNull()
    // The first test to load this lazy section: on a busy machine that takes more than a second.
    expect(await screen.findByPlaceholderText('Person suchen …', {}, { timeout: 4000 })).toBeEnabled()
  })

  it('changes nothing on the desk', async () => {
    openSection('general')
    expect(await screen.findByLabelText('Einsatzgebiet (Ort)')).toBeEnabled()
    expect(screen.queryByRole('note')).toBeNull()
  })
})

describe('Einstellungen › Import — Vorschau, dann Ersetzen mit Rückfrage', () => {
  it('previews in the chosen mode and asks before replacing, naming what is lost', async () => {
    const user = userEvent.setup()
    api.previewExcelImport.mockResolvedValue(PREVIEW)
    api.executeExcelImport.mockResolvedValue({ counts: { personnel: 2, vehicles: 0, materials: 0 } })
    openSection('import')

    // The stock is counted on open, so the mode buttons can state their price.
    await waitFor(() => expect(api.getAllPersonnel).toHaveBeenCalled())
    // `append` is the default.
    expect(await screen.findByRole('button', { name: /Anhängen/, pressed: true })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Ersetzen/, pressed: false }))
    expect(screen.getByText('Import – Modus «Ersetzen»')).toBeInTheDocument()

    await chooseFile(user)
    await user.click(screen.getByRole('button', { name: 'Vorschau anzeigen' }))
    expect(api.previewExcelImport).toHaveBeenCalledWith(expect.objectContaining({ name: 'roster.xlsx' }), 'replace')
    expect(await screen.findByText('Neu Eins')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Bestand löschen und ersetzen' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Datenimport ersetzen?')).toBeInTheDocument()
    // Both halves of the trade: what arrives, and what leaves.
    expect(dialog).toHaveTextContent('Importiert werden 2 Personal, 0 Fahrzeuge, 0 Material.')
    expect(dialog).toHaveTextContent('Gelöscht werden 18 Personal, 4 Fahrzeuge, 30 Material – und 5 Zuweisungen zeigen danach ins Leere.')
    expect(api.executeExcelImport).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Daten ersetzen' }))
    await waitFor(() =>
      expect(api.executeExcelImport).toHaveBeenCalledWith(expect.objectContaining({ name: 'roster.xlsx' }), 'replace'),
    )
    expect(await screen.findByText('Import erfolgreich – 2 Personal, 0 Fahrzeuge, 0 Material importiert.')).toBeInTheDocument()
  })

  it('cancelling the question imports nothing; «Stattdessen anhängen» switches the mode and drops the preview', async () => {
    const user = userEvent.setup()
    api.previewExcelImport.mockResolvedValue(PREVIEW)
    openSection('import')
    await user.click(await screen.findByRole('button', { name: /Ersetzen/, pressed: false }))
    await chooseFile(user)
    await user.click(screen.getByRole('button', { name: 'Vorschau anzeigen' }))
    await screen.findByText('Neu Eins')

    await user.click(screen.getByRole('button', { name: 'Bestand löschen und ersetzen' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Abbrechen' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(api.executeExcelImport).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Bestand löschen und ersetzen' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Stattdessen anhängen' }))
    expect(await screen.findByText('Import – Modus «Anhängen»')).toBeInTheDocument()
    // A preview carries mode-specific deletion figures; it cannot outlive its mode.
    expect(screen.queryByText('Neu Eins')).not.toBeInTheDocument()
    expect(api.executeExcelImport).not.toHaveBeenCalled()
  })

  it('refuses «Ersetzen» outright while live incidents hold assignments', async () => {
    const user = userEvent.setup()
    api.previewExcelImport.mockResolvedValue({
      ...PREVIEW,
      deletions: { ...PREVIEW.deletions, active_incident_assignments: 3 },
    })
    openSection('import')
    await user.click(await screen.findByRole('button', { name: /Ersetzen/, pressed: false }))
    await chooseFile(user)
    await user.click(screen.getByRole('button', { name: 'Vorschau anzeigen' }))
    await screen.findByText('Neu Eins')

    const blocked = screen.getByRole('button', { name: 'Bestand löschen und ersetzen' })
    expect(blocked).toBeDisabled()
    expect(blocked).toHaveAttribute('title', '3 aktive Zuweisungen auf laufenden Einsätzen – «Ersetzen» wird abgelehnt.')
  })

  it('appends without asking', async () => {
    const user = userEvent.setup()
    api.previewExcelImport.mockResolvedValue({ ...PREVIEW, mode: 'append' })
    api.executeExcelImport.mockResolvedValue({ counts: { personnel: 2, vehicles: 0, materials: 0 } })
    openSection('import')
    await chooseFile(user)
    await user.click(screen.getByRole('button', { name: 'Vorschau anzeigen' }))
    expect(api.previewExcelImport).toHaveBeenCalledWith(expect.anything(), 'append')
    await user.click(await screen.findByRole('button', { name: 'Jetzt importieren' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    await waitFor(() => expect(api.executeExcelImport).toHaveBeenCalledWith(expect.anything(), 'append'))
  })
})

const AUDIT = [
  { id: 'a1', timestamp: '2026-09-23T08:00:00Z', action_type: 'create', resource_type: 'incident', resource_id: 'inc-12345678', user_id: 'user-aaaaaaaa', ip_address: '10.0.0.1', changes_json: null },
  { id: 'a2', timestamp: '2026-09-23T08:01:00Z', action_type: 'delete', resource_type: 'vehicle', resource_id: 'veh-1', user_id: null, ip_address: '10.0.0.2', changes_json: null },
  // Read noise never shows.
  { id: 'a3', timestamp: '2026-09-23T08:02:00Z', action_type: 'get_request', resource_type: 'api', resource_id: null, user_id: null, ip_address: null, changes_json: null },
]

describe('Einstellungen › Audit — Filter gehen an den Server, die Suche nicht', () => {
  it('asks for the last 100 rows, then narrows by resource on the server', async () => {
    const user = userEvent.setup()
    api.getAuditLogs.mockResolvedValue(AUDIT)
    openSection('audit')
    await waitFor(() => expect(api.getAuditLogs).toHaveBeenCalledWith({ limit: 100 }))
    expect(await screen.findByText('2 Einträge')).toBeInTheDocument()

    const [resourceSelect] = screen.getAllByRole('combobox').filter((el) => el.textContent === 'Alle Ressourcen')
    await user.click(resourceSelect)
    await user.click(await screen.findByRole('option', { name: 'Einsatz' }))
    await waitFor(() => expect(api.getAuditLogs).toHaveBeenLastCalledWith({ limit: 100, resource_type: 'incident' }))

    await user.click(screen.getByRole('button', { name: 'Filter zurücksetzen' }))
    await waitFor(() => expect(api.getAuditLogs).toHaveBeenLastCalledWith({ limit: 100 }))
  })

  it('narrows by action on the server too', async () => {
    const user = userEvent.setup()
    api.getAuditLogs.mockResolvedValue(AUDIT)
    openSection('audit')
    await screen.findByText('2 Einträge')
    const [actionSelect] = screen.getAllByRole('combobox').filter((el) => el.textContent === 'Alle Aktionen')
    await user.click(actionSelect)
    await user.click(await screen.findByRole('option', { name: 'Gelöscht' }))
    await waitFor(() => expect(api.getAuditLogs).toHaveBeenLastCalledWith({ limit: 100, action_type: 'delete' }))
  })

  it('searches the loaded rows locally, without a request', async () => {
    const user = userEvent.setup()
    api.getAuditLogs.mockResolvedValue(AUDIT)
    openSection('audit')
    await screen.findByText('2 Einträge')
    const calls = api.getAuditLogs.mock.calls.length

    await user.type(screen.getByPlaceholderText('Einträge suchen …'), '10.0.0.2')
    expect(await screen.findByText('1 Eintrag')).toBeInTheDocument()
    await user.clear(screen.getByPlaceholderText('Einträge suchen …'))
    await user.type(screen.getByPlaceholderText('Einträge suchen …'), 'nothing-matches')
    expect(await screen.findByText('Keine Treffer für «nothing-matches»')).toBeInTheDocument()
    expect(api.getAuditLogs).toHaveBeenCalledTimes(calls)
  })
})

// The export reported a failure through the IMPORT section's banner, which is not on this
// screen: the button went back to «Audit exportieren» and nothing said the file never came.
describe('Einstellungen › Audit — ein fehlgeschlagener Export sagt es', () => {
  it('shows the German error as a toast, the technical detail under it, and logs the failure', async () => {
    const user = userEvent.setup()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    api.exportEventAudit.mockRejectedValue(new Error('Audit export failed: Internal Server Error'))
    openSection('audit')
    // The section is a lazy chunk (`lazy-sections.tsx`): the first mount in this file shows
    // «Wird geladen …». Wait for it – at once it is only there when an earlier test loaded it.
    const [eventSelect] = (await screen.findAllByRole('combobox')).filter((el) => el.textContent?.includes('Ereignis'))
    await user.click(eventSelect)
    await user.click(await screen.findByRole('option', { name: 'Sturm Ost' }))
    await user.click(screen.getByRole('button', { name: 'Audit exportieren' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Audit-Log nicht exportiert', {
      description: 'Audit export failed: Internal Server Error',
    }))
    expect(api.exportEventAudit).toHaveBeenCalledWith('evt-1')
    expect(logged).toHaveBeenCalledWith('Audit export failed:', expect.any(Error))
    expect(screen.getByRole('button', { name: 'Audit exportieren' })).toBeEnabled()
    logged.mockRestore()
  })
})

describe('Einstellungen › Seitenleiste — ein «Hier bist du»', () => {
  // Owner 03.10.: two rows looked current at once (hover and current were the
  // same dark pill), a long label squeezed its icon away, «Standard-Aufträge»
  // wrapped onto two centred lines.
  it('marks exactly one row as current, with an ink tint, and names every row in full', () => {
    openSection('audit')
    const nav = screen.getAllByRole('navigation').at(-1)!
    const rows = within(nav).getAllByRole('button')
    const current = rows.filter((row) => row.getAttribute('aria-current') === 'page')
    expect(current).toHaveLength(1)
    expect(current[0]).toHaveTextContent('Audit-Protokoll')
    expect(current[0].className).toContain('bg-foreground/[0.09]')
    for (const row of rows) {
      const label = row.querySelector('span.truncate')
      expect(label?.textContent).toBe(row.getAttribute('title'))
      if (row !== current[0]) expect(row.className).not.toMatch(/(^|\s)bg-(background|foreground)/)
    }
  })
})

// An editor following an admin link (the user menu's «Verbindung» row used to point every
// role at ?section=sync) lands on «Allgemein», not on a panel that only answers 403.
describe('Einstellungen › Rolle — ?section= nur für sichtbare Abschnitte', () => {
  it.each(['users', 'audit'])('sends an editor asking for ?section=%s to «Allgemein»', (section) => {
    role.isAdmin = false
    openSection(section)
    const nav = screen.getAllByRole('navigation').at(-1)!
    expect(within(nav).getByRole('button', { current: 'page' })).toHaveTextContent('Allgemein')
    expect(api.getAuditLogs).not.toHaveBeenCalled()
  })

  it('offers an editor «Anhängen» only – «Ersetzen» is an admin import', async () => {
    role.isAdmin = false
    openSection('import')
    expect(await screen.findByRole('button', { name: /Anhängen/, pressed: true })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Ersetzen/ })).not.toBeInTheDocument()
  })
})
