import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { makeOperation } from '@/test-utils/operation-fixtures'
import { ApiError } from '@/lib/api/types'
import type { ApiKpFrontHandoff } from '@/lib/api/types'
import type { Operation } from '@/lib/contexts/operations-context'
import { noteFieldEdit, resetFieldSaveForTests } from '@/lib/field-save'

type Station = { state: NonNullable<ApiKpFrontHandoff['state']>; training: boolean }

const { api, refresh, station } = vi.hoisted(() => {
  const station: Station = { state: 'ready', training: false }
  return { api: { handOverToKpFront: vi.fn() }, refresh: vi.fn(), station }
})

vi.mock('@/lib/api-client', () => ({ apiClient: api }))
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

/** The footer's button, reduced to what the offer decides: shown or not, and the dialog. */
function Footer({ operation }: { operation: Operation }) {
  const offer = useKpFrontHandoffOffer(operation, true)
  const [open, setOpen] = useState(true)
  if (!offer.shown) return <p>kein Knopf</p>
  return <KpFrontHandoffDialog operation={operation} offReason={offer.offReason} open={open} onOpenChange={setOpen} />
}

const sendButton = () => screen.getByRole('button', { name: /An KP Front senden/ })

describe('KpFrontHandoffDialog', () => {
  beforeEach(() => {
    api.handOverToKpFront.mockReset()
    refresh.mockReset()
    station.state = 'ready'
    station.training = false
    resetFieldSaveForTests()
  })

  it('lists what KP Front gets, keeps the caller here, and closes once KP Front confirmed', async () => {
    api.handOverToKpFront.mockResolvedValue({})
    renderWithIntl(<Footer operation={op} />)

    expect(screen.getByText('Rauch aus dem Dachstock')).toBeInTheDocument()
    expect(screen.getByText('KP Rück · Einsatz 14')).toBeInTheDocument()
    expect(screen.getByText('· mit Koordinaten')).toBeInTheDocument()
    expect(screen.queryByText('061 111 11 11')).not.toBeInTheDocument()

    await userEvent.click(sendButton())
    expect(api.handOverToKpFront).toHaveBeenCalledWith('op-14')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  })

  it('says a refusal under the list and keeps the question for a second try', async () => {
    api.handOverToKpFront.mockRejectedValue(new ApiError('KP Front antwortet nicht. Nichts übergeben – nochmals senden', 502))
    renderWithIntl(<Footer operation={op} />)

    await userEvent.click(sendButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('KP Front antwortet nicht')
    expect(sendButton()).toBeEnabled()
  })

  it('in an Übung shows what would go, but does not send', async () => {
    station.training = true
    renderWithIntl(<Footer operation={op} />)

    expect(screen.getByText('In einer Übung aus.')).toBeInTheDocument()
    expect(sendButton()).toBeDisabled()
  })

  it('waits while a Meldung edit is still on its way – the server sends what it has stored', () => {
    noteFieldEdit('op-14', 'notes', 'Rauch aus dem Dachstock, Flammen sichtbar', 'Rauch aus dem Dachstock')
    renderWithIntl(<Footer operation={op} />)

    expect(screen.getByText('Rauch aus dem Dachstock, Flammen sichtbar')).toBeInTheDocument()
    expect(sendButton()).toBeDisabled()
  })

  it('offers nothing where KP Front is not configured', () => {
    station.state = 'off'
    renderWithIntl(<Footer operation={op} />)
    expect(screen.getByText('kein Knopf')).toBeInTheDocument()
  })
})
