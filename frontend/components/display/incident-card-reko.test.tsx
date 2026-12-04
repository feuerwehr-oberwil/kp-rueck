import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { DisplayIncidentCard } from '@/components/display/incident-card'
import { makeOperation } from '@/test-utils/operation-fixtures'

describe('the wall card’s Reko person', () => {
  // The magnifier means search. A Reko is the binoculars on every surface, and on this
  // card it is also the mark of a filed Reko.
  it('wears the binoculars, like the filed Reko on the same card', () => {
    const operation = makeOperation({
      status: 'reko',
      assignedReko: { id: 'p-keller', name: 'Keller Marco', assignmentId: 'a-1', purpose: 'reko' },
    })
    const { container } = renderWithIntl(<DisplayIncidentCard operation={operation} />)

    const row = screen.getByText('Keller Marco').closest('div.flex.items-start')
    expect(row?.querySelector(':scope > svg.lucide-binoculars')).toBeInTheDocument()
    expect(container.querySelector('svg.lucide-search')).toBeNull()
  })
})
