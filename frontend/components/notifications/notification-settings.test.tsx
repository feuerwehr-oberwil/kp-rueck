import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { DEFAULT_NOTIFICATION_SETTINGS, type NotificationSettings } from '@/lib/types/notification'

const mocks = vi.hoisted(() => ({
  getNotificationSettings: vi.fn(),
  updateNotificationSettings: vi.fn(),
  getAllMaterials: vi.fn(),
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
// Einstellungen without an Ereignis: the card is open to every editor who is signed in.
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => ({ selectedEvent: null }) }))
vi.mock('@/lib/contexts/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: true, isEditor: true, loading: false }),
}))
vi.mock('@/lib/api-client', () => ({ apiClient: mocks, ApiError: { isConflictError: () => false } }))

import { NotificationProvider } from '@/lib/contexts/notification-context'
import { NotificationSettingsCard } from '@/components/notifications/notification-settings'

const STATION: NotificationSettings = {
  ...DEFAULT_NOTIFICATION_SETTINGS,
  fatigue_hours: 9,
  toast_duration_seconds: 21,
  material_depletion_threshold: { Atemschutz: 3 },
}

const renderCard = () =>
  renderWithIntl(
    <NotificationProvider pollInterval={20}>
      <NotificationSettingsCard />
    </NotificationProvider>,
  )

/**
 * Every value of this card is stored once, for the whole station. The card starts from the
 * built-in defaults until the station's values are here, so it must neither show nor send them.
 */
describe('NotificationSettingsCard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getNotificationSettings.mockResolvedValue(STATION)
    mocks.updateNotificationSettings.mockImplementation(async (patch: Partial<NotificationSettings>) => ({
      ...STATION,
      ...patch,
    }))
    mocks.getAllMaterials.mockResolvedValue([{ location: 'Atemschutz' }, { location: 'Pumpen' }])
  })

  it('shows the values of the station without an Ereignis', async () => {
    renderCard()
    expect(await screen.findByDisplayValue('21')).toBeInTheDocument()
    expect(screen.getByLabelText('Personalermüdung (Std.)')).toHaveValue(9)
  })

  it('sends only the value that the operator changed', async () => {
    renderCard()
    const duration = await screen.findByLabelText('Anzeigedauer (Sek.)')
    await userEvent.clear(duration)
    await userEvent.type(duration, '12')
    await userEvent.tab()
    expect(mocks.updateNotificationSettings).toHaveBeenCalledExactlyOnceWith({ toast_duration_seconds: 12 })
  })

  it('saves a material threshold once it is typed out, also after the field was emptied', async () => {
    renderCard()
    const threshold = await screen.findByRole('spinbutton', { name: 'Atemschutz' })
    await userEvent.clear(threshold)
    await userEvent.type(threshold, '12')
    expect(threshold).toHaveValue(12)
    expect(mocks.updateNotificationSettings).not.toHaveBeenCalled()
    await userEvent.tab()
    expect(mocks.updateNotificationSettings).toHaveBeenCalledExactlyOnceWith({
      material_depletion_threshold: { Atemschutz: 12 },
    })
    expect(screen.getByRole('spinbutton', { name: 'Atemschutz' })).toHaveValue(12)
  })

  it('shows the active material threshold again when the field is left empty', async () => {
    renderCard()
    const threshold = await screen.findByRole('spinbutton', { name: 'Atemschutz' })
    const active = (threshold as HTMLInputElement).valueAsNumber
    await userEvent.clear(threshold)
    await userEvent.tab()
    expect(threshold).toHaveValue(active)
    await userEvent.clear(threshold)
    await userEvent.type(threshold, '2.5')
    await userEvent.tab()
    expect(threshold).toHaveValue(active)
    expect(mocks.updateNotificationSettings).not.toHaveBeenCalled()
  })

  it('shows the active material threshold again when the save fails', async () => {
    renderCard()
    const threshold = await screen.findByRole('spinbutton', { name: 'Atemschutz' })
    const active = (threshold as HTMLInputElement).valueAsNumber
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.updateNotificationSettings.mockRejectedValueOnce(new Error('offline'))
    await userEvent.clear(threshold)
    await userEvent.type(threshold, '12')
    await userEvent.tab()
    await waitFor(() => expect(threshold).toHaveValue(active))
  })

  it('offers nothing to change while the values are on their way, and says so', async () => {
    let arrive: (settings: NotificationSettings) => void = () => {}
    mocks.getNotificationSettings.mockReturnValue(new Promise((resolve) => (arrive = resolve)))
    renderCard()

    expect(screen.getByText('Einstellungen werden geladen …')).toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument()

    await act(async () => arrive(STATION))
    expect(screen.getByDisplayValue('21')).toBeInTheDocument()
  })

  it('says that the values did not load, and asks again until they are here', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.getNotificationSettings.mockRejectedValueOnce(new Error('offline'))
    renderCard()

    expect(await screen.findByText(/Einstellungen nicht geladen/)).toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    expect(await screen.findByDisplayValue('21')).toBeInTheDocument()
  })

  // Its mount-only effect used to seed a threshold per material location from the first
  // render – the defaults – over the station's configuration (FE-08).
  it('writes nothing when it opens', async () => {
    renderCard()
    // A location without a threshold reads as off, the way the server treats it.
    expect(await screen.findByRole('checkbox', { name: 'Pumpen' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Atemschutz' })).toBeChecked()
    expect(mocks.updateNotificationSettings).not.toHaveBeenCalled()
  })
})
