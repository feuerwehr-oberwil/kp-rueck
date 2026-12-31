import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import type { ApiIncidentTimelineEvent } from '@/lib/api-client'
import type { Operation } from '@/lib/contexts/operations-context'

vi.mock('@/lib/contexts/personnel-context', () => ({ usePersonnel: () => ({ personnel: [] }) }))

import { PhoneFieldBlock } from '@/components/mobile/phone-field-block'
import { makeOperation } from '@/test-utils/operation-fixtures'

const event = (type: 'field_message' | 'kp_message', time: string, message: string) =>
  ({ event_type: type, timestamp: `2026-12-31T${time}:00Z`, message, actor_name: 'Muster Hans', source: 'feld' }) as ApiIncidentTimelineEvent

function block(operation: Partial<Operation>, timeline: { events?: ApiIncidentTimelineEvent[] | null; failed?: boolean } = {}, defaultOpen = false) {
  const reload = vi.fn()
  const { container } = renderWithIntl(
    <PhoneFieldBlock
      operation={makeOperation(operation)}
      timeline={{ events: [], isLoading: false, failed: false, reload, ...timeline }}
      defaultOpen={defaultOpen}
    />,
  )
  return { container, reload }
}

describe('PhoneFieldBlock', () => {
  it('is not there while nothing came from the field', () => {
    // The KP's own message to the squad and an arrival the GPS stamped are not the field's words.
    const { container } = block(
      { fieldArrivedAt: new Date('2026-12-31T18:00:00Z'), fieldArrivedByAutomation: true },
      { events: [event('kp_message', '18:30', 'Bitte melden')] },
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('unfolds what the field said, newest first, with nothing to write', async () => {
    block(
      { hasSchadenplatzRapport: true, fieldArrivedAt: new Date('2026-12-31T18:00:00Z'), fieldArrivedBy: 'p-1' },
      { events: [event('field_message', '18:08', 'Feuer unter Kontrolle'), event('kp_message', '18:09', 'Verstanden')] },
    )
    expect(screen.queryByRole('listitem')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: /Rapport abgeschlossen.*2 Meldungen/ }))
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      expect.stringContaining('Feuer unter Kontrolle'),
      expect.stringContaining('Angekommen'),
    ])
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('names a draft, with nothing to unfold', () => {
    block({ hasSchadenplatzRapportDraft: true })
    expect(screen.getByText('Rapport: Entwurf')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('says that the messages did not load, instead of nothing', async () => {
    const { reload } = block({}, { events: null, failed: true })
    expect(screen.getByText(/Meldungen konnten nicht geladen werden/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }))
    expect(reload).toHaveBeenCalledOnce()
  })
})
