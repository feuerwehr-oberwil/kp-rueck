/** «Verschieben» in the bell: the entry goes only once the server saved the move. */
import { describe, expect, it, vi } from 'vitest'
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { makeOperation } from '@/test-utils/operation-fixtures'
import { UNSET_NOTIFICATION_FIELDS } from '@/test-utils/notification-fixtures'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const fieldAction = vi.hoisted(() => vi.fn())
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ isEditor: true }) }))
vi.mock('@/lib/contexts/notification-context', () => ({ useNotifications: () => ({ fieldAction }) }))
vi.mock('@/lib/contexts/operations-context', () => ({
  useOperations: () => ({ operations: [makeOperation({ id: 'i1', status: 'enroute' })] }),
}))

import { NotificationCard } from './notification-card'

describe('NotificationCard – «angekommen» answered in the bell', () => {
  it.each([true, false])('closes the entry only when the move was saved (saved=%s)', async (saved) => {
    const write = Promise.withResolvers<boolean>()
    fieldAction.mockReturnValueOnce(write.promise)
    const onDismiss = vi.fn()
    renderWithIntl(
      <NotificationCard
        notification={{
          ...UNSET_NOTIFICATION_FIELDS,
          id: 'n1',
          type: 'field_arrived',
          severity: 'info',
          message: 'Feld meldet angekommen',
          incident_id: 'i1',
          created_at: new Date('2026-12-22T10:00:00Z'),
          dismissed: false,
        }}
        onDismiss={onDismiss}
      />,
    )
    await userEvent.setup().click(screen.getByRole('button', { name: 'Nach «Im Einsatz» verschieben' }))
    expect(fieldAction).toHaveBeenLastCalledWith('i1', 'arrived')
    expect(onDismiss).not.toHaveBeenCalled()

    await act(async () => write.resolve(saved))
    expect(onDismiss.mock.calls).toEqual(saved ? [['n1']] : [])
  })
})
