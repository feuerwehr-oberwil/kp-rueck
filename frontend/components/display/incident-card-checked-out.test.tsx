import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import { DisplayIncidentCard } from '@/components/display/incident-card'
import { makeOperation } from '@/test-utils/operation-fixtures'

/** The wall and the share link (mock pick 15B): somebody went home while still assigned –
 *  a count, never the name. */
describe('the wall card’s checked-out crew', () => {
  it('counts the people who went home while assigned, and names none of them', () => {
    const operation = makeOperation({
      checkedOutCrew: [
        { personnelId: 'p-1', assignmentId: 'a-1', isLeader: false, name: 'Frei Daniel', checkedOutAt: new Date('2026-12-13T01:31:00Z'), wentHome: true },
      ],
    })
    renderWithIntl(<DisplayIncidentCard operation={operation} />)

    expect(screen.getByText('1 ausgecheckt · noch zugewiesen')).toBeInTheDocument()
    expect(screen.queryByText(/Frei Daniel/)).not.toBeInTheDocument()
  })

  it('counts somebody who never checked in apart – the share link knows who went home, not when', () => {
    const member = { assignmentId: 'a', isLeader: false, name: null, checkedOutAt: null }
    const operation = makeOperation({
      checkedOutCrew: [
        { ...member, personnelId: 'p-1', wentHome: true },
        { ...member, personnelId: 'p-2', wentHome: false },
      ],
    })
    renderWithIntl(<DisplayIncidentCard operation={operation} />)

    expect(screen.getByText('1 ausgecheckt · noch zugewiesen')).toBeInTheDocument()
    expect(screen.getByText('1 nicht eingecheckt · noch zugewiesen')).toBeInTheDocument()
  })

  it('says nothing when everybody assigned is here', () => {
    renderWithIntl(<DisplayIncidentCard operation={makeOperation({})} />)
    expect(screen.queryByText(/ausgecheckt/)).not.toBeInTheDocument()
  })
})
