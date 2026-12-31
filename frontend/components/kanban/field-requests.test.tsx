import { describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { makeOperation } from '@/test-utils/operation-fixtures'
import type { ApiFieldRequest } from '@/lib/api/types'

// Only the detail's list reads the server and the board: the rows and the item take props.
vi.mock('@/lib/api-client', () => ({ apiClient: { getFieldRequests: vi.fn(async () => []) } }))
vi.mock('@/lib/hooks/use-field-requests', () => ({
  useFieldRequestActions: () => ({ setStatus: vi.fn(), markSeen: vi.fn(), canMarkSeen: false, busyId: null }),
}))

import { apiClient } from '@/lib/api-client'
import { FieldRequestList } from './field-request-list'
import { FieldRequestCardRows, FieldRequestItem } from './field-requests'

function request(overrides: Partial<ApiFieldRequest> = {}): ApiFieldRequest {
  return {
    id: 'r-1',
    incident_id: 'inc-1',
    kind: 'material',
    status: 'open',
    text: null,
    item: 'Tauchpumpe Gr.',
    quantity: 2,
    label: 'Material: Tauchpumpe Gr. ×2',
    created_at: '2026-10-08T20:00:00Z',
    created_by_name: 'Muster Hans',
    from_field: true,
    notification_id: 'n-1',
    seen_at: null,
    in_progress_at: null,
    in_progress_by_name: null,
    done_at: null,
    done_by_name: null,
    done_in_field: false,
    ...overrides,
  }
}

describe('FieldRequestCardRows', () => {
  it('shows what is owed as «label — status», two rows and a count', () => {
    renderWithIntl(
      <FieldRequestCardRows
        requests={[
          request(),
          request({ id: 'r-2', kind: 'personnel', item: null, quantity: 3, status: 'in_progress' }),
          request({ id: 'r-3', kind: 'message', item: null, quantity: null, text: 'Pumpe läuft' }),
        ]}
        onOpen={vi.fn()}
      />,
    )
    expect(screen.getByText('Material: Tauchpumpe Gr. ×2')).toBeInTheDocument()
    expect(screen.getByText('— offen')).toBeInTheDocument()
    expect(screen.getByText('Verstärkung: 3 Personen')).toBeInTheDocument()
    expect(screen.getByText('— in Arbeit')).toBeInTheDocument()
    expect(screen.getByText('+1 weitere')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '3 offene Anforderungen vom Feld' })).toBeInTheDocument()
  })

  it('leaves the Abholung to its own chip in the card head', () => {
    const { container } = renderWithIntl(
      <FieldRequestCardRows requests={[request({ kind: 'pickup', item: null, quantity: null })]} onOpen={vi.fn()} />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing once everything is handled', () => {
    const { container } = renderWithIntl(
      <FieldRequestCardRows requests={[request({ status: 'done' })]} onOpen={vi.fn()} />,
    )
    expect(container).toBeEmptyDOMElement()
  })
})

describe('FieldRequestItem', () => {
  it('«Material zuweisen» opens the assignment flow searched for the item and starts the work', async () => {
    const user = userEvent.setup()
    const onAssign = vi.fn()
    const onSetStatus = vi.fn()
    renderWithIntl(
      <ul>
        <FieldRequestItem request={request()} canEdit busy={false} onAssign={onAssign} onSetStatus={onSetStatus} />
      </ul>,
    )
    await user.click(screen.getByRole('button', { name: 'Material zuweisen' }))
    expect(onAssign).toHaveBeenCalledWith('inc-1', 'materials', 'Tauchpumpe Gr.')
    expect(onSetStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'r-1' }), 'in_progress')
  })

  it('offers In Arbeit and Erledigt on an open request', async () => {
    const user = userEvent.setup()
    const onSetStatus = vi.fn()
    renderWithIntl(
      <ul>
        <FieldRequestItem request={request({ kind: 'message', item: null, text: 'Pumpe läuft' })} canEdit busy={false} onSetStatus={onSetStatus} />
      </ul>,
    )
    expect(screen.queryByRole('button', { name: /zuweisen/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Erledigt' }))
    expect(onSetStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'r-1' }), 'done')
    await user.click(screen.getByRole('button', { name: 'In Arbeit' }))
    expect(onSetStatus).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'r-1' }), 'in_progress')
  })

  it('a handled request says who and when, and can be re-opened', () => {
    renderWithIntl(
      <ul>
        <FieldRequestItem
          request={request({ status: 'done', done_at: '2026-10-08T20:10:00Z', done_by_name: 'Eichenberger' })}
          canEdit
          busy={false}
          onSetStatus={vi.fn()}
        />
      </ul>,
    )
    expect(screen.getByText(/erledigt .* · Eichenberger/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Wieder öffnen' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Erledigt' })).not.toBeInTheDocument()
  })

  it('an Abholung is closed as «Abholung disponiert», never started or re-opened', () => {
    renderWithIntl(
      <ul>
        <FieldRequestItem request={request({ kind: 'pickup', item: null, quantity: null })} canEdit busy={false} onSetStatus={vi.fn()} />
      </ul>,
    )
    expect(screen.getByRole('button', { name: 'Abholung disponiert' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'In Arbeit' })).not.toBeInTheDocument()
  })

  it('a viewer reads it but gets no buttons', () => {
    renderWithIntl(
      <ul>
        <FieldRequestItem request={request({ seen_at: '2026-10-08T20:01:00Z' })} canEdit={false} busy={false} onSetStatus={vi.fn()} />
      </ul>,
    )
    expect(screen.getByText(/Muster Hans · .* · gesehen/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('«Gesehen» (R13 review)', () => {
  it('is offered while the bell entry is unacknowledged, and closes only that', async () => {
    const user = userEvent.setup()
    const onMarkSeen = vi.fn()
    const onSetStatus = vi.fn()
    renderWithIntl(
      <ul>
        <FieldRequestItem request={request()} canEdit busy={false} onSetStatus={onSetStatus} onMarkSeen={onMarkSeen} />
      </ul>,
    )
    await user.click(screen.getByRole('button', { name: 'Gesehen' }))
    expect(onMarkSeen).toHaveBeenCalledWith(expect.objectContaining({ id: 'r-1' }))
    expect(onSetStatus).not.toHaveBeenCalled()
  })

  it('is gone once seen, and where there is no bell entry', () => {
    renderWithIntl(
      <ul>
        <FieldRequestItem request={request({ seen_at: '2026-10-08T20:01:00Z' })} canEdit busy={false} onSetStatus={vi.fn()} onMarkSeen={vi.fn()} />
        <FieldRequestItem request={request({ id: 'r-2', notification_id: null })} canEdit busy={false} onSetStatus={vi.fn()} onMarkSeen={vi.fn()} />
      </ul>,
    )
    expect(screen.queryByRole('button', { name: 'Gesehen' })).not.toBeInTheDocument()
  })

  it('a viewer may acknowledge, like ✕ on the bell, but not work it', () => {
    renderWithIntl(
      <ul>
        <FieldRequestItem request={request()} canEdit={false} busy={false} onSetStatus={vi.fn()} onMarkSeen={vi.fn()} />
      </ul>,
    )
    expect(screen.getByRole('button', { name: 'Gesehen' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Erledigt' })).not.toBeInTheDocument()
  })
})

describe('FieldRequestList', () => {
  it('loads again when the KP corrects the time of the open Abholung', async () => {
    const withPickupAt = (createdAt: string) =>
      makeOperation({ id: 'inc-1', fieldRequests: [request({ kind: 'pickup', created_at: createdAt })] })
    const { rerender } = renderWithIntl(<FieldRequestList operation={withPickupAt('2026-10-08T20:00:00Z')} canEdit />)
    await waitFor(() => expect(apiClient.getFieldRequests).toHaveBeenCalledTimes(1))

    rerender(<FieldRequestList operation={withPickupAt('2026-10-08T19:55:00Z')} canEdit />)
    await waitFor(() => expect(apiClient.getFieldRequests).toHaveBeenCalledTimes(2))
  })
})
