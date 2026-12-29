import { act } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { AlarmInboxNews } from './alarm-inbox-news'
import { openAlarmInbox, resetAlarmInboxForTests } from './alarm-inbox-store'

const socket = vi.hoisted(() => ({ on: vi.fn((_event: string, _listener: (data: unknown) => void) => () => {}) }))
const toast = vi.hoisted(() => vi.fn())
vi.mock('@/lib/websocket-client', () => ({ wsClient: socket }))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ user: { id: 'u1' }, isAuthenticated: true, isViewer: false }) }))

beforeEach(() => resetAlarmInboxForTests())

// The sheet itself is a lazy chunk and is not rendered here: the news must not depend on it.
it('says a new alarm from the moment the Alarmeingang is asked for, and not before', () => {
  renderWithIntl(<AlarmInboxNews />)
  expect(socket.on).not.toHaveBeenCalled()

  act(() => openAlarmInbox())
  const listener = socket.on.mock.calls[0][1]
  listener({ emergency: { title: 'Wasser im Keller', source: 'divera', is_training: false }, auto_attached: false })

  expect(toast).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ description: 'Wasser im Keller' }))
})
