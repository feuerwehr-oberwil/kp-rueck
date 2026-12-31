import { expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithIntl } from '@/test-utils/render-with-intl'

const setFeldAttendance = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-client', () => ({ apiClient: { setFeldAttendance } }))

import { FeldCheckIn, useFeldCheckIn } from './feld-check-in'

function Page({ onCheckedIn }: { onCheckedIn: () => void }) {
  const checkIn = useFeldCheckIn({ personnelId: 'p-1', token: 'tok', onCheckedIn, onPlannedFrom: () => {} })
  return <FeldCheckIn checkIn={checkIn} planFrom={null} planUntil={null} />
}

it('says under «Einchecken» that it was not saved, until the next try', async () => {
  setFeldAttendance.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
  const onCheckedIn = vi.fn()
  const user = userEvent.setup()
  renderWithIntl(<Page onCheckedIn={onCheckedIn} />)
  const button = screen.getByRole('button', { name: 'Einchecken' })
  await user.click(button)
  expect(await screen.findByRole('alert')).toHaveTextContent('Nicht gespeichert')
  await user.click(button)
  expect(onCheckedIn).toHaveBeenCalledOnce()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})
