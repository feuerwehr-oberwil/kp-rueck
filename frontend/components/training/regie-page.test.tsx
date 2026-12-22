import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import type { ApiRegieState } from '@/lib/api/types'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { assignedVehicle, crewMember, makeOperation } from '@/test-utils/operation-fixtures'

const ops = vi.hoisted(() => ({ list: [] as unknown[], personnel: [] as unknown[] }))
const api = vi.hoisted(() => ({
  getRegie: vi.fn(),
  getAllSettings: vi.fn(async () => ({})),
  runRegieStep: vi.fn(),
  setRegie: vi.fn(),
  simulateEscalation: vi.fn(async () => ({})),
  getGpsSimulations: vi.fn(async () => []),
}))
vi.mock('@/lib/contexts/operations-context', () => ({
  useOperations: () => ({
    operations: ops.list,
    personnel: ops.personnel,
    formatLocation: (s: string) => s,
    refreshOperations: vi.fn(),
  }),
}))
vi.mock('@/lib/api-client', () => ({ apiClient: api, ApiError: { isConflictError: () => false } }))
vi.mock('@/lib/websocket-client', () => ({
  wsClient: { getStatus: () => 'connected', onStatusChange: () => () => {}, on: () => () => {} },
}))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() } }))
vi.mock('@/components/ui/use-mobile', () => ({ useIsMobile: () => false }))

import { RegieIncidentSheet } from './regie-incident-sheet'
import { RegieIncidents } from './regie-incidents'
import { RegieProvider } from './regie-provider'
import { RegieStoerung } from './regie-stoerung'
import { RegieSwitches } from './regie-switches'
import { RegieRunStrip, RegieTimeline } from './regie-timeline'

const operation = (id: string, location: string, status: string, priority = 'medium') => ({
  id,
  location,
  incidentType: 'Brand',
  status,
  priority,
  crew: [crewMember(`Muster ${id}`)],
  vehicles: [],
  pickupNeeded: false,
})

const regie = (overrides: Partial<ApiRegieState> = {}): ApiRegieState => ({
  event_id: 'e1',
  autopilot: true,
  tempo: 'normal',
  paused_at: null,
  started_at: '2026-11-24T19:00:00Z',
  running_seconds: 42,
  automatik: { enabled: false, run: null },
  automatik_next_at: null,
  incidents: [],
  history: [],
  gps_available: true,
  magazin_configured: true,
  ...overrides,
})

const page = () =>
  renderWithIntl(
    <RegieProvider eventId="e1">
      <RegieTimeline />
      <RegieStoerung />
    </RegieProvider>,
  )

beforeEach(() => {
  vi.clearAllMocks()
  ops.personnel = []
  ops.list = [
    operation('i-done', 'Bachweg 3', 'complete'),
    operation('i-high', 'Hauptstrasse 1', 'active', 'high'),
    operation('i-open', 'Im Lohgraben 26', 'active'),
  ]
})

describe('Regie page', () => {
  it('«zufällig» throws an inject at a fitting open incident', async () => {
    api.getRegie.mockResolvedValue(regie())
    page()
    await userEvent.click(await screen.findByRole('button', { name: /Störung einspielen/ }))
    await userEvent.click(await screen.findByRole('button', { name: /Lage verschärft sich/ }))
    // Closed and already-high incidents do not fit an escalation: only one is left.
    await waitFor(() => expect(api.simulateEscalation).toHaveBeenCalledWith('e1', 'i-open'))
  })

  it('«Jetzt» on «Einsatz beendet» asks whether the Trupp comes back by itself first', async () => {
    const step = {
      incident_id: 'i-open',
      key: 'field_complete' as const,
      due_at: new Date(Date.now() + 40_000).toISOString(),
      withheld: false,
      rolling: false,
      progress: null,
      eta_seconds: null,
    }
    api.getRegie.mockResolvedValue(
      regie({ incidents: [{ incident_id: 'i-open', held: false, mitspieler: false, steps: [step], kp_move: null, kp_waiting_since: null }] }),
    )
    api.runRegieStep.mockResolvedValue(regie())
    page()
    expect(await screen.findByText('Im Lohgraben 26')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Jetzt' }))
    expect(api.runRegieStep).not.toHaveBeenCalled()
    await userEvent.click(await screen.findByRole('button', { name: 'Fährt selbst' }))
    await waitFor(() => expect(api.runRegieStep).toHaveBeenCalledWith('e1', 'i-open', 'field_complete', false))
  })

  it('the sheet counts the Auftrag crew of a stop, each person once', async () => {
    api.getRegie.mockResolvedValue(regie())
    const hans = { assignmentId: 'ga1', resourceId: 'p1', name: 'Muster Hans' }
    const stop = makeOperation({
      status: 'active',
      crew: [],
      auftragResources: { personnel: [hans], vehicles: [], materials: [] },
    })
    const sheet = (op: typeof stop) => (
      <RegieProvider eventId="e1">
        <RegieIncidentSheet op={op} onClose={() => {}} />
      </RegieProvider>
    )
    const { rerender } = renderWithIntl(sheet(stop))
    expect(await screen.findByText(/· 1 Person ·/)).toBeInTheDocument()
    expect(screen.queryByText(/Kein Trupp zugewiesen/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Melden' })).toBeInTheDocument()

    // Also on the stop itself («Wir übernehmen»): still one person.
    rerender(sheet({ ...stop, crew: [crewMember('Muster Hans', 'p1')] }))
    expect(screen.getByText(/· 1 Person ·/)).toBeInTheDocument()
  })

  it('a closed incident whose Rapport the Autopilot leaves out says «Rapport bleibt aus»', async () => {
    const step = {
      incident_id: 'i-done',
      key: 'rapport' as const,
      due_at: null,
      withheld: true,
      rolling: false,
      progress: null,
      eta_seconds: null,
    }
    api.getRegie.mockResolvedValue(
      regie({ incidents: [{ incident_id: 'i-done', held: false, mitspieler: false, steps: [step], kp_move: null, kp_waiting_since: null }] }),
    )
    renderWithIntl(
      <RegieProvider eventId="e1">
        <RegieIncidents />
      </RegieProvider>,
    )
    expect(await screen.findByText('Rapport bleibt aus')).toBeInTheDocument()
    expect(screen.queryByText(/Rapport eingetroffen/)).not.toBeInTheDocument()
  })

  it('names what the KP must do and since when, and greys out a breakdown with nothing left to break', async () => {
    ops.list = [{ ...operation('i-down', 'Rebgasse 1', 'enroute'), vehicles: [assignedVehicle('TLF 1', { downInExercise: true })] }]
    const since = new Date(Date.now() - 380_000).toISOString()
    // The clock runs on: 6:20 now, maybe 6:21 by the time the sheet is open.
    const line = /^KP: Ersatz disponieren · wartet 6:2[01]$/
    api.getRegie.mockResolvedValue(
      regie({ incidents: [{ incident_id: 'i-down', held: false, mitspieler: false, steps: [], kp_move: 'replace', kp_waiting_since: since }] }),
    )
    renderWithIntl(
      <RegieProvider eventId="e1">
        <RegieIncidents />
      </RegieProvider>,
    )
    expect(await screen.findByText(line)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /Rebgasse 1/ }))
    expect(await screen.findAllByText(line)).toHaveLength(2)
    expect(screen.getByText('ausgefallen (Übung)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Fahrzeug fällt aus/ })).toBeDisabled()
  })

  it('after «Angekommen» on a card still Unterwegs the sheet names the KP\'s move', async () => {
    ops.list = [operation('i-there', 'Rebgasse 1', 'enroute')]
    api.getRegie.mockResolvedValue(
      regie({ incidents: [{ incident_id: 'i-there', held: false, mitspieler: false, steps: [], kp_move: 'activate', kp_waiting_since: null }] }),
    )
    renderWithIntl(
      <RegieProvider eventId="e1">
        <RegieIncidents />
      </RegieProvider>,
    )
    await userEvent.click(await screen.findByRole('button', { name: /Rebgasse 1/ }))
    expect(await screen.findAllByText(/KP: Im Einsatz setzen$/)).toHaveLength(2)
  })

  it('a running Automatik with nobody checked in advises «Personal einchecken» first', async () => {
    api.getRegie.mockResolvedValue(regie({ automatik: { enabled: true, run: null } }))
    renderWithIntl(
      <RegieProvider eventId="e1">
        <RegieSwitches />
      </RegieProvider>,
    )
    expect(await screen.findByText('Noch niemand eingecheckt – zuerst ‹Personal einchecken›.')).toBeInTheDocument()
  })

  it('the run strip holds the clock and a labelled Pause (owner 24.11.: not in the header bar)', async () => {
    api.getRegie.mockResolvedValue(regie({ running_seconds: 42 }))
    api.setRegie.mockResolvedValue(regie({ paused_at: new Date().toISOString(), running_seconds: 42 }))
    renderWithIntl(
      <RegieProvider eventId="e1">
        <RegieRunStrip />
      </RegieProvider>,
    )
    expect(await screen.findByText('Übung läuft · 0:42')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Übung pausieren' }))
    await waitFor(() => expect(api.setRegie).toHaveBeenCalledWith('e1', { paused: true }))
    expect(await screen.findByRole('button', { name: 'Übung fortsetzen' })).toHaveTextContent('Weiter')
  })

  it('before the clock starts the run strip draws nothing – no card that says only «Übung» (owner 21.12.)', async () => {
    api.getRegie.mockResolvedValue(regie({ running_seconds: null }))
    renderWithIntl(
      <RegieProvider eventId="e1">
        <div data-testid="strip">
          <RegieRunStrip />
        </div>
        <RegieTimeline />
      </RegieProvider>,
    )
    // The timeline shows once the state has landed; by then the strip has had its say.
    expect(await screen.findByText('Als Nächstes')).toBeInTheDocument()
    expect(screen.getByTestId('strip')).toBeEmptyDOMElement()
  })
})
