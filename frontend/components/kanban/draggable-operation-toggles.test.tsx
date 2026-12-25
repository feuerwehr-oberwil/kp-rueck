import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import type { Material, Operation } from '@/lib/contexts/operations-context'
import { CARD_VIEW_KEYS, CARD_VIEW_PRESETS, type CardViewSettings } from '@/lib/card-view'

/**
 * What the card renders for a given Ansicht.
 *
 * The card is `React.memo`'d with a hand-written comparator, so the second
 * describe below is a test OF that comparator: each switch is flipped on an
 * already-mounted card, and a flag the comparator did not look at would leave
 * the previous tree in place.
 */

const mockGroups: { id: string; name: string; stopIds: string[]; color: string | null }[] = []
const refreshOperations = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const updateAssignment = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const updateOperation = vi.hoisted(() => vi.fn())

vi.mock('@/lib/contexts/materials-context', () => ({
  useMaterials: () => ({ materialGroups: [] }),
}))
// The card asks the board which material is still standing at an address (§18.35).
vi.mock('@/lib/contexts/operations-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contexts/operations-context')>()),
  // `personnel`: the touch chip menu's header looks the rank up by name.
  useOperations: () => ({
    materialOnSite: new Map(),
    personnel: [{ id: 'p-1', name: 'Muster Hans', role: 'Wachtmeister' }],
    refreshOperations,
    updateOperation,
  }),
}))
vi.mock('@/lib/contexts/groups-context', () => ({
  useGroups: () => ({ groups: mockGroups }),
}))
// Only the «Echt-Alarm» badge reads it — the mode of the Ereignis is what turns
// that one per-incident marker on.
const mockEvent = { training_flag: false }
vi.mock('@/lib/contexts/event-context', () => ({
  useEvent: () => ({ selectedEvent: mockEvent }),
}))
vi.mock('@/lib/hooks/use-print-job-toast', () => ({ usePrintJobToast: () => vi.fn() }))
vi.mock('@/lib/api-client', () => ({ apiClient: { updateAssignment } }))
vi.mock('@atlaskit/pragmatic-drag-and-drop/element/adapter', () => ({
  draggable: () => () => {},
  dropTargetForElements: () => () => {},
}))
vi.mock('@atlaskit/pragmatic-drag-and-drop/combine', () => ({
  combine: () => () => {},
}))

import { DraggableOperation } from '@/components/kanban/draggable-operation'
import { crewMember, assignedVehicle, makeOperation } from "@/test-utils/operation-fixtures"
import { byAddress } from "@/test-utils/address-text"

function operation(overrides: Partial<Operation> = {}): Operation {
  return makeOperation({
    id: 'incident-1',
    location: 'Hauptstrasse 1',
    vehicles: [assignedVehicle('TLF Oberwil')],
    incidentType: 'brandbekaempfung',
    dispatchTime: new Date('2026-08-09T10:00:00Z'),
    crew: [crewMember('Muster Hans', 'p-1')],
    priority: 'low',
    coordinates: [47.1, 7.2],
    materials: ['mat-1'],
    notes: 'Anruferin meldet Wasser im Keller',
    contact: 'Frau Meier',
    contactPhone: '079 123 45 67',
    hasCompletedReko: true,
    rekoSummary: {
      isRelevant: true,
      hasDangers: true,
      dangerTypes: ['Einsturzgefahr'], otherDangers: null,
      personnelCount: 4,
      estimatedDuration: 2,
      summaryText: null,
      photos: [],
    },
    ...overrides,
  })
}

const MATERIALS = [{ id: 'mat-1', name: 'Tauchpumpe' }] as unknown as Material[]

type CardProps = ComponentProps<typeof DraggableOperation>

function card(
  cardView?: CardViewSettings,
  op: Operation = operation(),
  /** Overrides for the click-routing tests below; the view tests ignore it. */
  props: Partial<CardProps> = {},
) {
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
      cardView={cardView}
      {...props}
    />
  )
}

function renderCard(cardView?: CardViewSettings, op?: Operation) {
  return renderWithIntl(card(cardView, op))
}

describe('somebody who went home while still assigned (mock pick 15B)', () => {
  const gone = {
    personnelId: 'p-gone',
    assignmentId: 'a-gone',
    isLeader: false,
    name: 'Frei Daniel',
    checkedOutAt: new Date('2026-12-13T01:31:00Z'),
    wentHome: true,
  }
  const clock = (at: Date) =>
    `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`

  it('is an amber line under the crew, and «Freigeben» releases exactly that person', async () => {
    const onRemoveCrew = vi.fn()
    const onClick = vi.fn()
    renderWithIntl(card(CARD_VIEW_PRESETS.standard, operation({ checkedOutCrew: [gone] }), { onRemoveCrew, onClick }))

    expect(screen.getByText(`Frei Daniel ausgecheckt ${clock(gone.checkedOutAt)} · Noch zugewiesen`)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Freigeben' }))

    expect(onRemoveCrew).toHaveBeenCalledWith('p-gone')
    expect(onClick).not.toHaveBeenCalled()
  })

  it('says «nicht eingecheckt» without a check-out, and offers a viewer no «Freigeben»', () => {
    renderWithIntl(
      card(CARD_VIEW_PRESETS.standard, operation({ checkedOutCrew: [{ ...gone, checkedOutAt: null, wentHome: false }] }), { canDrag: false }),
    )
    expect(screen.getByText('Frei Daniel nicht eingecheckt · Noch zugewiesen')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Freigeben' })).not.toBeInTheDocument()
  })

  it('appears on a card that is already on the board (the memo lets it through)', () => {
    const { rerender } = renderWithIntl(card(CARD_VIEW_PRESETS.standard, operation()))
    expect(screen.queryByText(/ausgecheckt/)).not.toBeInTheDocument()

    rerender(card(CARD_VIEW_PRESETS.standard, operation({ checkedOutCrew: [gone] })))

    expect(screen.getByText(/Frei Daniel ausgecheckt/)).toBeInTheDocument()
  })

  it('stays off a Kompakt card with the Mannschaft switched off', () => {
    renderCard({ ...CARD_VIEW_PRESETS.standard, mannschaft: false }, operation({ checkedOutCrew: [gone] }))
    expect(screen.queryByText(/ausgecheckt/)).not.toBeInTheDocument()
  })
})

describe('the card view switches', () => {
  it('Standard shows what the board showed before the Ansicht control existed', () => {
    renderCard(CARD_VIEW_PRESETS.standard)
    expect(screen.getByText('Anruferin meldet Wasser im Keller')).toBeInTheDocument()
    expect(screen.getByText('Einsturzgefahr')).toBeInTheDocument()
    expect(screen.getByText('Muster Hans')).toBeInTheDocument()
    expect(screen.getByText(/TLF Oberwil/)).toBeInTheDocument()
    expect(screen.getByText('Tauchpumpe')).toBeInTheDocument()
    // Melder is the one block the card never had — off in Standard.
    expect(screen.queryByText('Frau Meier')).not.toBeInTheDocument()
  })

  it('Alles adds the Melder and a dialable number', () => {
    renderCard(CARD_VIEW_PRESETS.alles)
    expect(screen.getByText('Frau Meier')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '079 123 45 67' })).toHaveAttribute(
      'href',
      'tel:0791234567',
    )
  })

  it('Kompakt leaves the header and nothing else', () => {
    renderCard(CARD_VIEW_PRESETS.kompakt)
    // The address survives every preset — it is not switchable.
    expect(screen.getByText(byAddress('Hauptstrasse 1'))).toBeInTheDocument()
    for (const text of [
      'Anruferin meldet Wasser im Keller',
      'Einsturzgefahr',
      'Muster Hans',
      'Tauchpumpe',
      'Frau Meier',
    ]) {
      expect(screen.queryByText(text)).not.toBeInTheDocument()
    }
    expect(screen.queryByText(/TLF Oberwil/)).not.toBeInTheDocument()
  })

  it('reads as three sections: two rules on a full card, none inside a section', () => {
    const { container: full, unmount } = renderCard(CARD_VIEW_PRESETS.standard)
    // Kopf/Meldung | Ressourcen | Reko — the Ressourcen block and the Reko block
    // each open a section, everything else is 8px of rhythm and nothing more.
    expect(full.querySelectorAll('.operation-card .border-t')).toHaveLength(2)
    const fullBlocks = full.querySelectorAll('.operation-card > .space-y-2 > *').length
    expect(fullBlocks).toBeGreaterThan(0)
    unmount()

    const { container: compact } = renderCard(CARD_VIEW_PRESETS.kompakt)
    // Nothing below the header survives Kompakt, so neither rule does.
    expect(compact.querySelectorAll('.operation-card .border-t')).toHaveLength(0)
    // A switched-off block leaves nothing behind — no wrapper still holding its
    // own spacing, which would make Kompakt no shorter than Standard.
    expect(compact.querySelectorAll('.operation-card > .space-y-2 > *').length).toBeLessThan(fullBlocks)
  })

  it('drops the resource block – and its rule – when all three resource switches are off', () => {
    const { container } = renderCard({
      ...CARD_VIEW_PRESETS.standard,
      mannschaft: false,
      fahrzeuge: false,
      material: false,
      meldung: false,
      reko: false,
    })
    // Crew/vehicles/materials all present on the incident, all switched off:
    // the bordered wrapper must go with them, and no orphan line may be left
    // introducing a section that is not there.
    expect(container.querySelectorAll('.operation-card .border-t')).toHaveLength(0)
  })

  it('leaves no orphan rule when only one of the two lower sections renders', () => {
    // Reko only: the Reko block opens its own section, the Ressourcen rule goes
    // with the block that is no longer rendered.
    const { container: rekoOnly, unmount } = renderCard({
      ...CARD_VIEW_PRESETS.standard,
      mannschaft: false,
      fahrzeuge: false,
      material: false,
    })
    expect(rekoOnly.querySelectorAll('.operation-card .border-t')).toHaveLength(1)
    unmount()

    // Ressourcen only: an incident whose Reko never filed a summary.
    const { container: resourcesOnly } = renderCard(
      CARD_VIEW_PRESETS.standard,
      operation({ rekoSummary: null, hasCompletedReko: false }),
    )
    expect(resourcesOnly.querySelectorAll('.operation-card .border-t')).toHaveLength(1)
  })

  it('lets the Auftrag row open the Ressourcen section when the resource rows are gone', () => {
    // A route stop carries no resources of its own — the Auftrag row is the
    // whole Ressourcen section, so it has to bring the rule with it.
    mockGroups.push({ id: 'route-1', name: 'Route Nord', stopIds: ['incident-1'], color: null })
    const { container } = renderCard(
      CARD_VIEW_PRESETS.standard,
      operation({ groupId: 'route-1', rekoSummary: null, hasCompletedReko: false }),
    )
    expect(screen.getByText('Route Nord')).toBeInTheDocument()
    expect(container.querySelectorAll('.operation-card .border-t')).toHaveLength(1)
    mockGroups.length = 0
  })

  it('hides the Meldung without touching the Reko, and the other way round', () => {
    const { unmount } = renderCard({ ...CARD_VIEW_PRESETS.standard, reko: false })
    expect(screen.getByText('Anruferin meldet Wasser im Keller')).toBeInTheDocument()
    expect(screen.queryByText('Einsturzgefahr')).not.toBeInTheDocument()
    unmount()

    renderCard({ ...CARD_VIEW_PRESETS.standard, meldung: false })
    expect(screen.queryByText('Anruferin meldet Wasser im Keller')).not.toBeInTheDocument()
    expect(screen.getByText('Einsturzgefahr')).toBeInTheDocument()
  })

  it('falls back to Standard when no view is passed, as the card always did', () => {
    renderCard(undefined)
    expect(screen.getByText('Einsturzgefahr')).toBeInTheDocument()
    expect(screen.getByText('Anruferin meldet Wasser im Keller')).toBeInTheDocument()
  })

  it('keeps the address and the priority marker on every preset', () => {
    renderCard(CARD_VIEW_PRESETS.kompakt)
    expect(screen.getByText(byAddress('Hauptstrasse 1'))).toBeInTheDocument()
    expect(screen.getByLabelText('Niedrige Priorität')).toBeInTheDocument()
  })

  it('keeps the Nachbarhilfe note on the card even in Kompakt', () => {
    renderCard(
      CARD_VIEW_PRESETS.kompakt,
      operation({ nachbarhilfe: true, nachbarhilfeNote: 'FW Therwil vor Ort' }),
    )
    // A status is not a detail — it is not in CARD_VIEW_KEYS at all.
    // One labelled chip, like «Am Warten»: «Nachbarhilfe · <Grund>».
    expect(screen.getByText(/Nachbarhilfe · FW Therwil vor Ort/)).toBeInTheDocument()
  })
})

/**
 * The memo guard. Every switch is flipped on a mounted card; if the comparator
 * ignored that key React would keep the previous tree and the text would not
 * change. Driven by CARD_VIEW_KEYS, so a flag added later is covered the moment
 * it exists.
 */
describe('the memo comparator sees every switch', () => {
  for (const key of CARD_VIEW_KEYS) {
    it(`repaints the card when "${key}" is turned off`, () => {
      const inAuftrag = key === 'auftrag'
      if (inAuftrag) {
        mockGroups.push({ id: 'route-1', name: 'Route Nord', stopIds: ['incident-1'], color: null })
      }
      const op = inAuftrag ? operation({ groupId: 'route-1' }) : operation()

      const { container, rerender } = renderCard(CARD_VIEW_PRESETS.alles, op)
      const before = container.textContent

      rerender(card({ ...CARD_VIEW_PRESETS.alles, [key]: false }, op))
      expect(container.textContent).not.toBe(before)

      mockGroups.length = 0
    })
  }
})

/**
 * Where a click lands. The card is not one click target any more: each block
 * answers a different question, so it opens the detail where that question is
 * answered. jsdom's 1024px window is below SIDE_PANEL_BREAKPOINT, which is why
 * `onClick` (the modal path) is the observable one here.
 */
describe('the card routes each block into the detail', () => {
  const mount = (props: Partial<CardProps> = {}, op: Operation = operation()) => {
    const onClick = vi.fn()
    renderWithIntl(card(CARD_VIEW_PRESETS.alles, op, { onClick, ...props }))
    return onClick
  }

  it('names no tab for the incident’s own data — that keeps the remembered tab', async () => {
    const onClick = mount()
    await userEvent.click(screen.getByText('Anruferin meldet Wasser im Keller'))
    expect(onClick).toHaveBeenCalledWith(undefined, undefined)
  })

  it('opens Übersicht at its Ressourcen from a crew, vehicle or material row', async () => {
    const onClick = mount()
    await userEvent.click(screen.getByText('Muster Hans'))
    expect(onClick).toHaveBeenCalledWith('overview', 'resources')
  })

  it('opens the Reko tab from what the Reko found', async () => {
    const onClick = mount()
    await userEvent.click(screen.getByText('Einsturzgefahr'))
    expect(onClick).toHaveBeenCalledWith('reko', undefined)
  })

  it('opens the Reko tab from the «Reko erfasst» glyph', async () => {
    const onClick = mount()
    await userEvent.click(screen.getByRole('button', { name: 'Reko-Bericht übermittelt' }))
    expect(onClick).toHaveBeenCalledWith('reko', undefined)
  })

  it('opens the Rapport tab from the Schadenplatz-Rapport glyph', async () => {
    const onClick = mount({}, operation({ hasSchadenplatzRapport: true }))
    await userEvent.click(screen.getByRole('button', { name: 'Schadenplatz-Rapport abgeschlossen' }))
    expect(onClick).toHaveBeenCalledWith('rapport', undefined)
  })

  it('leaves a chip’s own action alone — it removes, and navigates nowhere', async () => {
    const onRemoveCrew = vi.fn()
    const onClick = mount({ onRemoveCrew })
    await userEvent.click(screen.getByRole('button', { name: 'Muster Hans freigeben' }))
    expect(onRemoveCrew).toHaveBeenCalledWith('p-1')
    expect(onClick).not.toHaveBeenCalled()
  })

  it('offers the Reko chip’s ✕ only once its row id is known', () => {
    const rita = { id: 'p-2', name: 'Reko Rita' }
    // An assign whose POST has not answered: no release yet (`removeReko`).
    const { unmount } = renderWithIntl(card(CARD_VIEW_PRESETS.alles, operation({ assignedReko: rita }), { onRemoveReko: vi.fn() }))
    expect(screen.queryByRole('button', { name: 'Reko Rita freigeben' })).not.toBeInTheDocument()
    unmount()

    renderWithIntl(card(CARD_VIEW_PRESETS.alles, operation({ assignedReko: { ...rita, assignmentId: 'a-1' } }), { onRemoveReko: vi.fn() }))
    expect(screen.getByRole('button', { name: 'Reko Rita freigeben' })).toBeInTheDocument()
  })

  // The card root is a tab stop (roving tabindex) and takes Enter/Space itself.
  // React's onKeyDown also sees what bubbles up from the buttons and links
  // inside it, so the handler has to tell the two apart — a card that swallowed
  // a bubbled Enter would cancel the native activation of the control the
  // operator was actually on and open its own detail instead.
  describe('and takes Enter only for itself', () => {
    it('opens the detail from the focused card', async () => {
      const onClick = mount({ isSelected: true })
      const card = screen.getByText('Anruferin meldet Wasser im Keller').closest('[data-incident-id]')
      ;(card as HTMLElement).focus()
      await userEvent.keyboard('{Enter}')
      expect(onClick).toHaveBeenCalledWith(undefined, undefined)
    })

    it('leaves Enter on a button inside it to that button', async () => {
      const onClick = mount({ isSelected: true })
      screen.getByRole('button', { name: 'Reko-Bericht übermittelt' }).focus()
      await userEvent.keyboard('{Enter}')
      expect(onClick).toHaveBeenCalledWith('reko', undefined)
      expect(onClick).not.toHaveBeenCalledWith(undefined, undefined)
    })
  })

  it('navigates nowhere when the click only ended a drag', async () => {
    const onClick = mount({ isDraggingRef: { current: true } })
    await userEvent.click(screen.getByText('Muster Hans'))
    await userEvent.click(screen.getByText('Einsturzgefahr'))
    await userEvent.click(screen.getByText(byAddress('Hauptstrasse 1')))
    expect(onClick).not.toHaveBeenCalled()
  })
})

/**
 * Touch (no fine pointer): a chip has no ✕ and a tap opens its menu (decision
 * 27 B). The block's own click — opening the detail at Ressourcen — moved into
 * the menu as its first row, so it is still one tap further, not gone.
 */
describe('a chip on a touch screen', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  const mount = (props: Partial<CardProps> = {}) => {
    const onClick = vi.fn()
    renderWithIntl(card(CARD_VIEW_PRESETS.alles, operation(), { onClick, ...props }))
    return onClick
  }

  it('offers no hidden ✕ to brush against', () => {
    mount()
    expect(screen.queryByRole('button', { name: 'Muster Hans freigeben' })).not.toBeInTheDocument()
  })

  it('opens a menu on the person, and «Details öffnen» goes where the tap used to', async () => {
    const onClick = mount()
    await userEvent.click(screen.getByRole('button', { name: 'Muster Hans' }))
    const menu = await screen.findByRole('menu', { name: 'Muster Hans' })
    expect(menu).toHaveTextContent('Wachtmeister')
    expect(screen.getAllByRole('menuitem').map((row) => row.textContent)).toEqual([
      'Details öffnen',
      // The «EL» glyph, then the label.
      'ELAls Einsatzleiter markieren',
      'Vom Einsatz freigeben',
    ])
    expect(onClick).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('menuitem', { name: 'Details öffnen' }))
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onClick).toHaveBeenCalledWith('overview', 'resources')
  })

  it('promotes the person to Einsatzleiter with the detail\'s call, and navigates nowhere', async () => {
    updateAssignment.mockClear()
    refreshOperations.mockClear()
    const onClick = vi.fn()
    renderWithIntl(
      card(CARD_VIEW_PRESETS.alles, operation({ crew: [{ personnelId: 'p-1', assignmentId: 'a-1', name: 'Muster Hans' }] }), { onClick }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Muster Hans' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /Als Einsatzleiter markieren/ }))
    expect(updateAssignment).toHaveBeenCalledWith('incident-1', 'a-1', { is_leader: true })
    await vi.waitFor(() => expect(refreshOperations).toHaveBeenCalledOnce())
    expect(onClick).not.toHaveBeenCalled()
  })

  it('offers no promotion to a viewer', async () => {
    mount({ canDrag: false })
    await userEvent.click(screen.getByRole('button', { name: 'Muster Hans' }))
    await screen.findByRole('menu', { name: 'Muster Hans' })
    expect(screen.queryByRole('menuitem', { name: /Als Einsatzleiter markieren/ })).not.toBeInTheDocument()
  })

  it('offers no promotion on whoever already is the Einsatzleiter', async () => {
    renderWithIntl(card(CARD_VIEW_PRESETS.alles, operation({ leaderId: 'p-1', leaderName: 'Muster Hans' })))
    await userEvent.click(screen.getByRole('button', { name: /Muster Hans/ }))
    await screen.findByRole('menu', { name: 'Muster Hans' })
    expect(screen.queryByRole('menuitem', { name: /Als Einsatzleiter markieren/ })).not.toBeInTheDocument()
  })

  it('removes the person from the menu, and navigates nowhere', async () => {
    const onRemoveCrew = vi.fn()
    const onClick = mount({ onRemoveCrew })
    await userEvent.click(screen.getByRole('button', { name: 'Muster Hans' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Vom Einsatz freigeben' }))
    expect(onRemoveCrew).toHaveBeenCalledWith('p-1')
    expect(onClick).not.toHaveBeenCalled()
  })

  it('says «Fahrzeug freigeben» on a vehicle and names its state in the header', async () => {
    const onRemoveVehicle = vi.fn()
    mount({ onRemoveVehicle })
    await userEvent.click(screen.getByRole('button', { name: /^TLF Oberwil/ }))
    const menu = await screen.findByRole('menu', { name: 'TLF Oberwil' })
    expect(menu).toHaveTextContent('kehrt zurück')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Fahrzeug freigeben' }))
    expect(onRemoveVehicle).toHaveBeenCalledWith('v-TLF Oberwil')
  })
})

describe('a vehicle that broke down in the Übung', () => {
  it('says «ausgefallen (Übung)» on its chip instead of where its driver goes', () => {
    renderCard(CARD_VIEW_PRESETS.standard, operation({ vehicles: [assignedVehicle('TLF Oberwil', { downInExercise: true })] }))
    expect(screen.getByText('ausgefallen (Übung)')).toBeInTheDocument()
    expect(screen.queryByText('kehrt zurück')).not.toBeInTheDocument()
  })
})

/**
 * «Echt-Alarm in Übung» — the ONE per-incident training marker.
 *
 * Übung is a property of the Ereignis and is drawn on the window chrome, never
 * repeated per card. This badge exists precisely because such an incident
 * deviates from the Ereignis around it, so it must appear only where both halves
 * are true: a real alarm, inside a drill.
 */
describe('the «Echt-Alarm» badge', () => {
  it('marks a real alarm that was attached to a drill', () => {
    mockEvent.training_flag = true
    renderCard(CARD_VIEW_PRESETS.standard, operation({ fromRealAlarm: true }))
    expect(screen.getByTestId('real-alarm-badge')).toBeInTheDocument()
  })

  it('stays away from a simulated alarm in the same drill', () => {
    mockEvent.training_flag = true
    renderCard(CARD_VIEW_PRESETS.standard, operation({ fromRealAlarm: false }))
    expect(screen.queryByTestId('real-alarm-badge')).not.toBeInTheDocument()
  })

  it('stays away outside a drill, where a real alarm is simply the normal case', () => {
    mockEvent.training_flag = false
    renderCard(CARD_VIEW_PRESETS.standard, operation({ fromRealAlarm: true }))
    expect(screen.queryByTestId('real-alarm-badge')).not.toBeInTheDocument()
  })

  it('survives Kompakt — it is not one of the switchable blocks', () => {
    mockEvent.training_flag = true
    renderCard(CARD_VIEW_PRESETS.kompakt, operation({ fromRealAlarm: true }))
    expect(screen.getByTestId('real-alarm-badge')).toBeInTheDocument()
  })
})

// Owner pick 5A (24.11.2026): the reason is asked on the card, not in the detail.
describe('the «Am Warten» / «Nachbarhilfe» note popover', () => {
  beforeEach(() => updateOperation.mockClear())

  it('a click on the amber chip opens it with the reason; Enter saves it without opening the detail', async () => {
    const onClick = vi.fn()
    renderWithIntl(card(CARD_VIEW_PRESETS.standard, operation({ amWarten: true, amWartenNote: 'DL' }), { onClick }))
    await userEvent.click(screen.getByRole('button', { name: /Am Warten · DL/ }))
    const field = await screen.findByLabelText('Am Warten – Grund')
    expect(field).toHaveValue('DL')
    await userEvent.clear(field)
    await userEvent.type(field, 'wartet auf DL aus Reinach{Enter}')
    expect(updateOperation).toHaveBeenCalledWith('incident-1', { amWarten: true, amWartenNote: 'wartet auf DL aus Reinach' })
    await waitFor(() => expect(screen.queryByLabelText('Am Warten – Grund')).not.toBeInTheDocument())
    expect(onClick).not.toHaveBeenCalled()
  })

  it('from the chip the other answer is «Aufheben», which clears the flag', async () => {
    renderWithIntl(card(CARD_VIEW_PRESETS.standard, operation({ nachbarhilfe: true, nachbarhilfeNote: 'Therwil' })))
    await userEvent.click(screen.getByRole('button', { name: /Nachbarhilfe · Therwil/ }))
    expect(await screen.findByLabelText('Nachbarhilfe – Vermerk')).toHaveValue('Therwil')
    await userEvent.click(screen.getByRole('button', { name: 'Aufheben' }))
    expect(updateOperation).toHaveBeenCalledWith('incident-1', { nachbarhilfe: false })
  })

  it('the menu row sets the flag, then asks for the reason with «Ohne Grund»', async () => {
    const onToggleAmWarten = vi.fn()
    const view = renderWithIntl(card(CARD_VIEW_PRESETS.standard, operation(), { onToggleAmWarten }))
    fireEvent.contextMenu(screen.getByTestId('incident-card'))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Als Am Warten markieren' }))
    expect(onToggleAmWarten).toHaveBeenCalledTimes(1)
    // The board's write lands (optimistic): the chip is there, and the popover with it.
    view.rerender(card(CARD_VIEW_PRESETS.standard, operation({ amWarten: true }), { onToggleAmWarten }))
    expect(await screen.findByLabelText('Am Warten – Grund')).toHaveValue('')
    await userEvent.click(screen.getByRole('button', { name: 'Ohne Grund' }))
    expect(updateOperation).toHaveBeenCalledWith('incident-1', { amWarten: true, amWartenNote: '' })
  })

  it('a viewer’s chip stays text', () => {
    renderWithIntl(card(CARD_VIEW_PRESETS.standard, operation({ amWarten: true }), { canDrag: false }))
    expect(screen.queryByRole('button', { name: /Am Warten/ })).not.toBeInTheDocument()
  })
})

describe('the card menu from the keyboard', () => {
  it.each([['Shift+F10', '{Shift>}{F10}{/Shift}'], ['the menu key', '{ContextMenu}']])(
    '%s on the focused card opens the card menu, not the detail',
    async (_name, keys) => {
      const onClick = vi.fn()
      renderWithIntl(card(CARD_VIEW_PRESETS.standard, operation(), { onClick, onToggleAmWarten: vi.fn() }))
      screen.getByTestId('incident-card').focus()
      await userEvent.keyboard(keys)
      expect(await screen.findByRole('menuitem', { name: 'Als Am Warten markieren' })).toBeInTheDocument()
      expect(onClick).not.toHaveBeenCalled()
    },
  )
})
