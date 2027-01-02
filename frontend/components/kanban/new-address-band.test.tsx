import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithIntl } from '@/test-utils/render-with-intl'

const refreshOperations = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/contexts/operations-context', () => ({ useOperations: () => ({ refreshOperations }) }))
const answerNewAddress = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock('@/lib/api-client', () => ({ apiClient: { answerNewAddress } }))
const error = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error } }))

import { NewAddressBand, NewAddressQuestion } from './new-address-band'

const NEW = { address: 'Oberwil (BL), Teststrasse 82', label: 'Teststrasse 82' }

beforeEach(() => vi.clearAllMocks())

describe('«Neue Adresse» on a card', () => {
  it.each([
    ['Ändern', true],
    ['Alte Adresse behalten', false],
  ])('«%s» answers for the address this board shows, and does not open the card', async (name, take) => {
    const openCard = vi.fn()
    renderWithIntl(
      <div onClick={openCard}>
        <NewAddressQuestion operationId="i1" newAddress={NEW} />
      </div>,
    )
    expect(screen.getByTestId('new-address')).toHaveTextContent('Neue AdresseTeststrasse 82')
    await userEvent.click(screen.getByRole('button', { name }))
    expect(answerNewAddress).toHaveBeenCalledWith('i1', NEW.address, take)
    expect(refreshOperations).toHaveBeenCalled()
    expect(openCard).not.toHaveBeenCalled()
  })

  it('says why an answer was refused and reads the board again', async () => {
    answerNewAddress.mockRejectedValueOnce(new Error('inzwischen anders beantwortet'))
    renderWithIntl(<NewAddressQuestion operationId="i1" newAddress={NEW} />)
    await userEvent.click(screen.getByRole('button', { name: 'Ändern' }))
    expect(error).toHaveBeenCalledWith('Nicht gespeichert', { description: 'inzwischen anders beantwortet' })
    expect(refreshOperations).toHaveBeenCalled()
  })

  it('says that only the point on the map moved', () => {
    renderWithIntl(<NewAddressQuestion operationId="i1" newAddress={{ ...NEW, pin: true }} />)
    expect(screen.getByTestId('new-address')).toHaveTextContent('Kartenpunkt verschobenTeststrasse 82')
    expect(screen.getByRole('button', { name: 'Punkt hier behalten' })).toBeInTheDocument()
  })

  it('has no button to read only', () => {
    renderWithIntl(<NewAddressBand newAddress={NEW} />)
    expect(screen.getByTestId('new-address')).toHaveTextContent('Teststrasse 82')
    expect(screen.queryByRole('button')).toBeNull()
  })
})
