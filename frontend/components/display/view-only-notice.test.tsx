import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const state = vi.hoisted(() => ({
  event: null as { id: string } | null,
  role: 'viewer',
  phone: false,
  login: 0,
  calls: [] as string[],
  microsoft: async (): Promise<{ enabled: true } | null> => ({ enabled: true }),
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/lib/contexts/auth-context', () => ({
  useAuth: () => ({
    user: { id: 'u1', username: 'wand', display_name: 'Wandanzeige', last_login: String(state.login) },
    isAuthenticated: true,
    isViewer: state.role === 'viewer',
    logout: async () => void state.calls.push('logout'),
  }),
}))
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => ({ selectedEvent: state.event, isEventLoaded: true }) }))
vi.mock('@/components/ui/use-mobile', () => ({ useIsMobile: () => state.phone }))
vi.mock('@/lib/auth-client', () => ({
  getMicrosoftAuthConfig: () => state.microsoft(),
  startMicrosoftLogin: async (selectAccount: boolean) => {
    state.calls.push(`start ${selectAccount}`)
    throw new Error('no answer')
  },
  logout: async () => void state.calls.push('logout'),
}))
// The board itself: only whether it stands.
vi.mock('@/lib/contexts/operations-context', () => ({ useOperations: () => ({ operations: [], materialOnSite: new Map() }) }))
vi.mock('@/lib/contexts/materials-context', () => ({ useMaterials: () => ({ materials: [], materialGroups: [] }) }))
vi.mock('@/lib/contexts/groups-context', () => ({ useGroups: () => ({ groups: [], getGroupResources: () => undefined }) }))
vi.mock('@/lib/hooks/use-vehicle-drivers', () => ({ useVehicleDrivers: () => new Map() }))
vi.mock('@/lib/hooks/use-wall-fit', () => ({ useWallFit: () => undefined }))

import DisplayBoardPage from '@/app/display/board/page'

const notice = () => screen.queryByRole('heading', { name: 'Dieses Konto kann nur zuschauen' })
const wall = () => screen.queryByText(/Noch kein Ereignis gewählt/)

beforeEach(() => {
  vi.useFakeTimers()
  // Each test is a login of its own: an answer counts for the login that gave it.
  Object.assign(state, { event: null, role: 'viewer', phone: false, login: state.login + 1, calls: [] })
})
afterEach(() => {
  vi.useRealTimers()
  sessionStorage.clear()
})

const wait = (seconds: number) => {
  for (let i = 0; i < seconds; i++) act(() => void vi.advanceTimersByTime(1000))
}

it('names the account, and lets an unattended wall through after 20 seconds', () => {
  renderWithIntl(<DisplayBoardPage />)
  expect(notice()).toBeInTheDocument()
  expect(screen.getByText('Wandanzeige')).toBeInTheDocument()
  wait(19)
  expect(notice()).toBeInTheDocument()
  wait(1)
  expect(notice()).not.toBeInTheDocument()
  expect(wall()).toBeInTheDocument()
  // Whoever comes later still reads why, and gets to another account.
  expect(screen.getByRole('button', { name: 'Mit anderem Konto anmelden' })).toBeInTheDocument()
})

it('never covers a screen that has shown an Ereignis, also when that one is gone', () => {
  state.event = { id: 'e1' }
  const { rerender } = renderWithIntl(<DisplayBoardPage />)
  expect(notice()).not.toBeInTheDocument()
  state.event = null
  rerender(<DisplayBoardPage />)
  expect(wall()).toBeInTheDocument()
  expect(notice()).not.toBeInTheDocument()
})

it.each([{ role: 'editor' }, { phone: true }])('does not show for %o', (other) => {
  Object.assign(state, other)
  renderWithIntl(<DisplayBoardPage />)
  expect(wall()).toBeInTheDocument()
  expect(notice()).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Mit anderem Konto anmelden' })).not.toBeInTheDocument()
})

it('asks Microsoft for its account list, and stays signed in when nobody answers', async () => {
  renderWithIntl(<DisplayBoardPage />)
  fireEvent.click(screen.getByRole('button', { name: 'Mit anderem Konto anmelden' }))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(state.calls).toEqual(['start true'])
  expect(screen.getByRole('alert')).toHaveTextContent('Anmeldung nicht gestartet')
})

it('starts the 20 seconds again with any input', () => {
  renderWithIntl(<DisplayBoardPage />)
  wait(19)
  fireEvent.pointerMove(window)
  wait(19)
  expect(notice()).toBeInTheDocument()
  wait(1)
  expect(notice()).not.toBeInTheDocument()
})

it('logs nobody out when the Microsoft configuration cannot be read, and tries again on a second press', async () => {
  const microsoft = state.microsoft
  state.microsoft = async () => { throw new Error('no answer') }
  renderWithIntl(<DisplayBoardPage />)
  const press = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Mit anderem Konto anmelden' }))
    await act(() => vi.advanceTimersByTimeAsync(0))
  }
  await press()
  expect(state.calls).toEqual([])
  expect(screen.getByRole('alert')).toHaveTextContent('Bitte nochmals versuchen')
  state.microsoft = microsoft
  await press()
  expect(state.calls).toEqual(['start true'])
})

it('remembers through a reload that this screen has shown an Ereignis', async () => {
  state.event = { id: 'e1' }
  renderWithIntl(<DisplayBoardPage />).unmount()
  state.event = null
  vi.resetModules()
  const { default: Reloaded } = await import('@/app/display/board/page')
  renderWithIntl(<Reloaded />)
  expect(wall()).toBeInTheDocument()
  expect(notice()).not.toBeInTheDocument()
})
