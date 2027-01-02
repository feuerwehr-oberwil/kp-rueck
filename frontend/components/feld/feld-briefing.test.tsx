import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import type { ApiFeldAssignment } from '@/lib/api/types'

import { FeldBriefing, FeldBriefingLine } from '@/components/feld/feld-briefing'

function assignment(overrides: Partial<ApiFeldAssignment> = {}): ApiFeldAssignment {
  return {
    incident_id: 'inc-1',
    notes: [],
    incident_title: 'Keller Wasser',
    incident_type: 'elementarereignis',
    incident_status: 'active',
    number: 1,
    priority: 'medium',
    description: null,
    contact: null,
    contact_phone: null,
    crew: [],
    vehicles: [],
    materials: [],
    reko: null,
    location_address: 'Hauptstrasse 1',
    location_lat: null,
    location_lng: null,
    is_active_assignment: true,
    // The union's default: this row is here because it is the person's own
    // assignment, which is also the only source that owes a Rapport.
    source: 'crew',
    rapport_state: 'none',
    arrived_at: null,
    arrived_by_automation: false,
    field_complete_reported_at: null,
    pickup_needed: false,
    pickup_note: null,
    pickup_requested_at: null,
    leader_personnel_id: null,
    leader_name: null,
    group_id: null,
    group_name: null,
    group_position: null,
    location_display: null,
    source_vehicle: null,
    has_been_dispatched: false,
    rapport_in_front: false,
    pickup_seen: false,
    pickup_vehicle: null,
    pickup_resolved_at: null,
    kp_messages: [],
    field_requests: [],
    group_color: null,
    ...overrides,
  }
}

describe('the field briefing (§18.22)', () => {
  it('tells the crew what was dispatched with it and what the Reko found', () => {
    renderWithIntl(
      <FeldBriefing
        assignment={assignment({
          description: 'Wasser im Keller, Steigleitung defekt',
          contact: 'A. Bürgin',
          contact_phone: '079 000 00 00',
          crew: ['Muster Hans', 'Frey Marc'],
          vehicles: [{ name: 'TLF 1', driver: 'MÜLLER Beat', stays: null, via_auftrag: false }, { name: 'MTW', driver: null, stays: null, via_auftrag: false }],
          materials: [
            { name: 'Tauchpumpe', count: 2, location: 'Magazin 1' },
            { name: 'Nassauger', count: 1, location: null },
          ],
          reko: {
            is_relevant: null,
            summary: 'Keller 20 cm unter Wasser.',
            notes: 'Zugang über Hinterhof.',
            dangers: ['electrical'],
            other_dangers: null,
            submitted_at: '2026-08-09T19:14:00Z',
            submitted_by_name: 'Frey Marc',
          },
        })}
      />,
    )

    expect(screen.getByText('Wasser im Keller, Steigleitung defekt')).toBeInTheDocument()
    // Mannschaft and Material are bullet lists, one entry per line — not a comma run
    const crewList = screen.getByText('Muster Hans').closest('ul')!
    expect(Array.from(crewList.querySelectorAll('li')).map((li) => li.textContent)).toEqual(['Muster Hans', 'Frey Marc'])
    const materialList = screen.getByText('2 × Tauchpumpe').closest('ul')!
    expect(materialList.querySelectorAll('li')).toHaveLength(2)
    // every row is icon · label · content, Meldung included
    const meldung = screen.getByText('Wasser im Keller, Steigleitung defekt').closest('.flex.items-start')!
    expect(meldung.querySelector('svg')).not.toBeNull()
    expect(meldung).toHaveTextContent('Meldung')
    // One line per vehicle, each naming its driver muted after it – no «Fahrer:»
    // label (pick 2A, 21.12.2026). A vehicle without a named driver stays a bare name.
    expect(screen.getByText('TLF 1')).toHaveTextContent('TLF 1 · MÜLLER Beat')
    expect(screen.getByText('MTW')).toBeInTheDocument()
    // One line per material entry, count spelled out in front, with the depot
    // it is fetched from (§P2 add-on) — never an abbreviated «Tauchpumpe ×2».
    expect(screen.getByText('2 × Tauchpumpe')).toBeInTheDocument()
    expect(screen.getByText(/Magazin 1/)).toBeInTheDocument()
    expect(screen.getByText('Nassauger')).toBeInTheDocument()
    expect(screen.getByText('Keller 20 cm unter Wasser.')).toBeInTheDocument()
    expect(screen.getByText('Zugang über Hinterhof.')).toBeInTheDocument()
    // The board's own hazard wording, not a second one.
    expect(screen.getByText('Elektrisch')).toBeInTheDocument()
  })

  it('makes the Melder callable — that is the whole reason it is carried here', () => {
    renderWithIntl(
      <FeldBriefing assignment={assignment({ contact: 'A. Bürgin', contact_phone: '079 000 00 00' })} />,
    )
    const link = screen.getByRole('link', { name: 'A. Bürgin · 079 000 00 00' })
    expect(link.getAttribute('href')).toBe('tel:0790000000')
  })

  it('renders nothing at all when the board knows nothing', () => {
    const { container } = renderWithIntl(<FeldBriefing assignment={assignment()} />)
    expect(container.querySelector('section')).toBeNull()
  })

  it('never turns other_notes into a danger badge', () => {
    renderWithIntl(
      <FeldBriefing
        assignment={assignment({
          reko: {
            is_relevant: null,
            summary: null,
            notes: null,
            // An unknown key must be dropped, not rendered as a raw string.
            dangers: ['other_notes', 'collapse'],
            other_dangers: null,
            submitted_at: null,
            submitted_by_name: null,
          },
        })}
      />,
    )
    expect(screen.getByText('Einsturz')).toBeInTheDocument()
    expect(screen.queryByText('other_notes')).not.toBeInTheDocument()
  })
})

describe('the danger the Reko wrote in its own words', () => {
  const reko = {
    is_relevant: true, summary: null, notes: null, dangers: [], other_dangers: 'Gasflaschen im Keller',
    submitted_at: null, submitted_by_name: null,
  }

  it('stands in the list row and in the detail, also when it is the only thing the Reko said', () => {
    renderWithIntl(<FeldBriefing assignment={assignment({ reko })} />)
    renderWithIntl(<FeldBriefingLine assignment={assignment({ reko })} />)
    expect(screen.getAllByText('Gasflaschen im Keller')).toHaveLength(2)
  })
})

describe('the condensed row', () => {
  it('carries the Meldung, the vehicles and the Gefahren — and nothing else', () => {
    renderWithIntl(
      <FeldBriefingLine
        assignment={assignment({
          description: 'Wasser im Keller',
          crew: ['Muster Hans'],
          vehicles: [{ name: 'TLF 1', driver: null, stays: null, via_auftrag: false }],
          materials: [{ name: 'Tauchpumpe', count: 1, location: null }],
          reko: {
            is_relevant: null,
            summary: 'Keller 20 cm unter Wasser.',
            notes: null,
            dangers: ['collapse'],
            other_dangers: null,
            submitted_at: null,
            submitted_by_name: null,
          },
        })}
      />,
    )

    expect(screen.getByText('Wasser im Keller')).toBeInTheDocument()
    expect(screen.getByText('TLF 1')).toBeInTheDocument()
    // A hazard is never something you have to tap through to.
    expect(screen.getByText('Einsturz')).toBeInTheDocument()
    // The list stays a list: crew, material and the Reko text are one tap away.
    expect(screen.queryByText('Muster Hans')).not.toBeInTheDocument()
    expect(screen.queryByText(/Tauchpumpe/)).not.toBeInTheDocument()
    expect(screen.queryByText(/20 cm/)).not.toBeInTheDocument()
  })

  it('renders nothing when there is nothing to condense', () => {
    const { container } = renderWithIntl(<FeldBriefingLine assignment={assignment({ crew: ['Muster Hans'] })} />)
    expect(container.firstChild).toBeNull()
  })
})

/**
 * On `/feld` the briefing takes the card shape of the rapport blocks around it —
 * but it is the one block that does not fold. What the board knows is what the
 * crew opened the page to read, and a block that can be closed can be closed by
 * accident with a wet thumb.
 */
describe('the briefing does not fold', () => {
  it('shows its content with no control to close it', () => {
    renderWithIntl(<FeldBriefing assignment={assignment({ description: 'Wasser im Keller' })} folded />)

    expect(screen.getByText('Wasser im Keller')).toBeVisible()
    expect(screen.queryByRole('button', { name: /Lage und Ressourcen/ })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Lage und Ressourcen' })).toBeInTheDocument()
  })
})
