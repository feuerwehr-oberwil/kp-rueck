import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import type { Material, Operation } from '@/lib/contexts/operations-context'

/**
 * Tests OF the card's hand-written `memo` comparator — the values it compares by
 * count or by identity where the card actually draws the *content*.
 *
 * The one that bit: the danger chips were compared by `dangerTypes.length`, so a
 * Reko correcting Einsturz to Brandgefahr left the old word on the board (one
 * chip before, one chip after). Each case below changes exactly one thing on an
 * already-mounted card; a field the comparator does not look at leaves the
 * previous tree in place and the assertion fails.
 */

vi.mock('@/lib/contexts/materials-context', () => ({
  useMaterials: () => ({ materialGroups: [] }),
}))
vi.mock('@/lib/contexts/operations-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contexts/operations-context')>()),
  useOperations: () => ({ materialOnSite: new Map(), refreshOperations: async () => {} }),
}))
// The one Auftrag the route cases below put the card on.
const ROUTE = vi.hoisted(() => ({ id: 'auftrag-1', name: 'Sturmholz', color: null, stopIds: ['incident-1'] }))
vi.mock('@/lib/contexts/groups-context', () => ({
  useGroups: () => ({ groups: [ROUTE] }),
}))
vi.mock('@/lib/hooks/use-print-job-toast', () => ({ usePrintJobToast: () => vi.fn() }))
const answerNewAddress = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock('@/lib/api-client', () => ({ apiClient: { answerNewAddress } }))
vi.mock('@atlaskit/pragmatic-drag-and-drop/element/adapter', () => ({
  draggable: () => () => {},
  dropTargetForElements: () => () => {},
}))
vi.mock('@atlaskit/pragmatic-drag-and-drop/combine', () => ({
  combine: () => () => {},
}))

import { DraggableOperation, sameStrings } from '@/components/kanban/draggable-operation'
import { crewMember, assignedVehicle, makeOperation } from "@/test-utils/operation-fixtures"
import { formatTime } from '@/lib/format-time'
import { intlLocaleFor } from '@/lib/date-locale'

function operation(overrides: Partial<Operation> = {}): Operation {
  return makeOperation({
    id: 'incident-1',
    location: 'Hauptstrasse 1, 4104 Oberwil',
    vehicles: [assignedVehicle('TLF Oberwil')],
    incidentType: 'brandbekaempfung',
    dispatchTime: new Date('2026-08-09T10:00:00Z'),
    crew: [crewMember('Muster Hans')],
    priority: 'low',
    coordinates: [47.1, 7.2],
    materials: ['mat-1'],
    notes: 'Wasser im Keller',
    hasCompletedReko: true,
    rekoSummary: {
      isRelevant: true,
      hasDangers: true,
      dangerTypes: ['Einsturz'], otherDangers: null,
      personnelCount: 4,
      estimatedDuration: 2,
      summaryText: null,
      photos: [],
    },
    ...overrides,
  })
}

const MATERIALS = [{ id: 'mat-1', name: 'Tauchpumpe' }] as unknown as Material[]

function card(op: Operation) {
  return (
    <DraggableOperation
      operation={op}
      onRemoveCrew={vi.fn()}
      onRemoveMaterial={vi.fn()}
      onRemoveVehicle={vi.fn()}
      onClick={vi.fn()}
      onHover={vi.fn()}
      isDraggingRef={{ current: false }}
      materials={MATERIALS}
      index={0}
      formatLocation={(address: string) => address}
    />
  )
}

/** Mount a card, then hand it a changed incident — as a board sync does. */
function mountAndUpdate(before: Operation, after: Operation) {
  const { rerender } = renderWithIntl(card(before))
  rerender(card(after))
}

describe('the card repaints when its content changes, not just its shape', () => {
  it('names the route vehicle the Auftrag has now, not the one it had', () => {
    const route = (name: string) => ({
      vehicles: [{ assignmentId: 'ga-1', resourceId: 'v-1', name }],
      personnel: [],
      materials: [],
    })
    mountAndUpdate(
      operation({ groupId: ROUTE.id, auftragResources: route('Pio') }),
      operation({ groupId: ROUTE.id, auftragResources: route('MTF') }),
    )
    expect(screen.getByText(/· MTF/)).toBeInTheDocument()
    expect(screen.queryByText(/· Pio/)).not.toBeInTheDocument()
  })

  it('swaps a danger chip for another one — same count, different word', () => {
    mountAndUpdate(
      operation(),
      operation({
        rekoSummary: { ...operation().rekoSummary!, dangerTypes: ['Brandgefahr'] },
      }),
    )
    expect(screen.getByText('Brandgefahr')).toBeInTheDocument()
    expect(screen.queryByText('Einsturz')).not.toBeInTheDocument()
  })

  // Mock pick 18 A, and «Gesendet, nicht bestätigt» (owner, 22.12.2026): the chip is amber and
  // points to the radio whenever KP Front may not have this version.
  it.each([
    ['changed', 'seither geändert'],
    ['unconfirmed', 'gesendet, nicht bestätigt'],
    ['correction_unconfirmed', 'Korrektur gesendet, nicht bestätigt'],
  ] as const)('turns the KP Front chip amber on «%s»', (status, words) => {
    const at = new Date('2026-08-09T00:30:00Z')
    mountAndUpdate(
      operation({ kpFrontHandoffAt: at, kpFrontStatus: 'same' }),
      operation({ kpFrontHandoffAt: at, kpFrontStatus: status }),
    )
    const chip = screen.getByText(`an KP Front ${formatTime(at, intlLocaleFor('de'))} · ${words}`).parentElement!
    expect(chip).toHaveClass('text-warning-foreground')
    expect(chip.title).toMatch(/per Funk abgleichen\.$/)
  })

  it('shows a corrected Nachbarhilfe note, not the town it used to say', () => {
    mountAndUpdate(
      operation({ nachbarhilfe: true, nachbarhilfeNote: 'Nachbarhilfe Biel-Benken' }),
      operation({ nachbarhilfe: true, nachbarhilfeNote: 'Nachbarhilfe Therwil' }),
    )
    expect(screen.getByText(/Nachbarhilfe · Nachbarhilfe Therwil/)).toBeInTheDocument()
  })

  it('picks up a Funkrufname that was set in the fleet settings', () => {
    mountAndUpdate(
      operation(),
      operation({ vehicles: [assignedVehicle('TLF Oberwil', { callsign: 'Florian 1' })] }),
    )
    expect(screen.getByTitle(/Florian 1/)).toBeInTheDocument()
  })

  it('answers for the newest place of an address, and not for the one it was drawn with', async () => {
    const moved = (rev: string) => operation({ newAddress: { address: 'Teststrasse 82', label: 'Teststrasse 82', pin: true, rev } })
    mountAndUpdate(moved('r1'), moved('r2'))
    await userEvent.click(screen.getByRole('button', { name: 'Ändern' }))
    expect(answerNewAddress).toHaveBeenCalledWith('incident-1', moved('r2').newAddress, true)
  })

  it('shows a new address, and the next one that replaces it', () => {
    const named = (label: string) => operation({ newAddress: { address: label, label } })
    mountAndUpdate(named('Teststrasse 82'), named('Teststrasse 90'))
    expect(screen.getByTestId('new-address')).toHaveTextContent('Teststrasse 90')
  })

  it('renames the Reko person under the same id', () => {
    mountAndUpdate(
      operation({ assignedReko: { id: 'p-1', name: 'Muster Hans' } }),
      operation({ assignedReko: { id: 'p-1', name: 'Muster Hansruedi' } }),
    )
    expect(screen.getByText('Muster Hansruedi')).toBeInTheDocument()
  })
})

describe('sameStrings', () => {
  it('is false when a value is swapped without changing the count', () => {
    expect(sameStrings(['Einsturz'], ['Brandgefahr'])).toBe(false)
    expect(sameStrings(['a', 'b'], ['b', 'a'])).toBe(false)
  })

  it('is true only for the same values in the same order', () => {
    expect(sameStrings(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(sameStrings([], [])).toBe(true)
    expect(sameStrings(['a'], ['a', 'b'])).toBe(false)
  })
})
