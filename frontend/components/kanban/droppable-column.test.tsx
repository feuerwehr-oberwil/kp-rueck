import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithIntl } from '@/test-utils/render-with-intl'
import { DroppableColumn } from './droppable-column'
import { useCollapsedSections } from '@/lib/hooks/use-collapsed-sections'
import {
  BOARD_COLUMN_COLLAPSE_KEY,
  DEFAULT_COLLAPSED_COLUMN_IDS,
  columns,
} from '@/lib/kanban-utils'
import type { Material, Operation } from '@/lib/contexts/operations-context'
import { makeOperation } from '@/test-utils/operation-fixtures'
import { onIncidentHighlight } from '@/lib/notification-highlight'
import type { BoardColumn } from '@/lib/kanban-utils'

/**
 * Folding a column is a safety trade: the board buys width by hiding cards, so
 * the strip that is left MUST still say how many it is hiding, and the fold has
 * to survive the reload that a command post does after every restart.
 */

// jsdom implements neither matchMedia nor pragmatic-drag-and-drop.
vi.mock('@atlaskit/pragmatic-drag-and-drop/element/adapter', () => ({
  dropTargetForElements: () => () => {},
}))
// The cards themselves are covered by the draggable-operation tests; here they
// are just weight.
vi.mock('./draggable-operation', () => ({
  DraggableOperation: ({ operation, index }: { operation: Operation; index: number }) => (
    <div data-incident-id={operation.id} data-index={index} tabIndex={-1}>
      <span data-card-title>{operation.location}</span>
    </div>
  ),
}))

/** The column asks whether it is on a wide screen — here: yes, so the auto-fold
 *  of empty columns never fires and every fold in this file is an operator's. */
function installWideScreen() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

function installStorage() {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size
    },
  })
}

const HOUR_AGO = new Date(Date.now() - 90 * 60 * 1000)

function op(id: string, overrides: Partial<Operation> = {}): Operation {
  return makeOperation({
    id,
    location: `Hauptstrasse ${id}`,
    locationDisplay: `Hauptstrasse ${id}`,
    incidentType: 'brand',
    dispatchTime: new Date(),
    ...overrides,
  })
}

const INCOMING = columns[0]

/** The board's own wiring, minus the board: one column, folded through the same
 *  per-device set app/page.tsx uses. */
function Board({
  operations,
  searchActive,
  trainingEmptyHint,
  column = INCOMING,
}: {
  operations: Operation[]
  searchActive?: boolean
  trainingEmptyHint?: boolean
  column?: BoardColumn
}) {
  const collapsed = useCollapsedSections(BOARD_COLUMN_COLLAPSE_KEY, DEFAULT_COLLAPSED_COLUMN_IDS)
  return (
    <DroppableColumn
      column={column}
      operations={operations}
      onRemoveCrew={() => {}}
      onRemoveMaterial={() => {}}
      onRemoveVehicle={() => {}}
      onCardClick={() => {}}
      onCardHover={() => {}}
      highlightedOperationId={null}
      isDraggingRef={{ current: false }}
      materials={[] as Material[]}
      formatLocation={(address) => address}
      isCollapsed={collapsed.isCollapsed(column.id)}
      onToggleCollapsed={collapsed.toggle}
      searchActive={searchActive}
      trainingEmptyHint={trainingEmptyHint}
    />
  )
}

describe('folding a board column', () => {
  beforeEach(() => {
    installStorage()
    installWideScreen()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the count visible on the folded strip', async () => {
    const user = userEvent.setup()
    renderWithIntl(<Board operations={[op('a'), op('b'), op('c')]} />)

    await user.click(screen.getByRole('button', { name: /Eingegangen: Spalte einklappen/ }))

    const strip = screen.getByRole('button', { name: /Spalte Eingegangen \(3 Einsätze\)/ })
    expect(strip).toHaveAttribute('aria-expanded', 'false')
    expect(strip).toHaveTextContent('3')
    // The cards are gone, the fact that there are three of them is not.
    expect(screen.queryByText('Hauptstrasse a')).not.toBeInTheDocument()
  })

  it('flags an overdue incident that the fold would otherwise hide', async () => {
    const user = userEvent.setup()
    renderWithIntl(<Board operations={[op('a', { statusChangedAt: HOUR_AGO })]} />)

    await user.click(screen.getByRole('button', { name: /Spalte einklappen/ }))

    expect(screen.getByLabelText(/1 überfällig: Hauptstrasse a/)).toBeInTheDocument()
  })

  it('flags an incident that becomes overdue while the board is quiet', () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    localStorage.setItem(BOARD_COLUMN_COLLAPSE_KEY, JSON.stringify([INCOMING.id]))
    renderWithIntl(<Board operations={[op('1', { dispatchTime: new Date(Date.now() - 59 * 60_000 - 30_000) })]} />)
    expect(document.querySelector('.bg-destructive')).toBeNull()
    act(() => { vi.advanceTimersByTime(61_000) })
    expect(document.querySelector('.bg-destructive')).not.toBeNull()
    vi.useRealTimers()
  })

  it('remembers the fold across a reload, and unfolds again from the strip', async () => {
    const user = userEvent.setup()
    const first = renderWithIntl(<Board operations={[op('a')]} />)
    await user.click(screen.getByRole('button', { name: /Spalte einklappen/ }))
    expect(JSON.parse(localStorage.getItem(BOARD_COLUMN_COLLAPSE_KEY) ?? '[]')).toContain('incoming')
    first.unmount()

    // Same device, fresh mount: the column comes back folded.
    renderWithIntl(<Board operations={[op('a')]} />)
    const strip = await screen.findByRole('button', { name: /Spalte Eingegangen/ })
    expect(strip).toHaveAttribute('aria-expanded', 'false')

    await user.click(strip)
    expect(screen.getByText('Hauptstrasse a')).toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem(BOARD_COLUMN_COLLAPSE_KEY) ?? '[]')).not.toContain('incoming')
  })

  it('starts ABGESCHLOSSEN folded and nothing else — no live column hides itself', () => {
    expect(DEFAULT_COLLAPSED_COLUMN_IDS).toEqual(['complete'])
  })
})

// UX-DESKTOP-08: with a query in the field, «Noch keine Einsätze.» is false.
describe('an empty column', () => {
  beforeEach(() => {
    installStorage()
    installWideScreen()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('says «Keine Treffer.» under a search, «Noch keine Einsätze.» otherwise', () => {
    const { unmount } = renderWithIntl(<Board operations={[]} searchActive />)
    expect(screen.getByText('Keine Treffer.')).toBeInTheDocument()
    unmount()
    renderWithIntl(<Board operations={[]} />)
    expect(screen.getByText('Noch keine Einsätze.')).toBeInTheDocument()
  })
})

// kp-rueck-9: a Hoch card scrolled out of its column shows as «▲ n» beside the count.
describe('a Hoch card out of sight', () => {
  /** jsdom lays nothing out: the column body shows 0–600px, card n sits at n × 200px less
   *  the body's scrollTop, its title row 12–36px into it – so with 600px of view, the fourth
   *  card (n = 3) is below. */
  function installLayout() {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-board-scroll')) return DOMRect.fromRect({ x: 0, y: 0, width: 300, height: 600 })
      const card = this.closest<HTMLElement>('[data-index]')
      if (!card) return DOMRect.fromRect()
      const top = Number(card.dataset.index) * 200 - (card.closest('[data-board-scroll]')?.scrollTop ?? 0)
      return this === card
        ? DOMRect.fromRect({ x: 0, y: top, width: 300, height: 160 })
        : DOMRect.fromRect({ x: 0, y: top + 12, width: 260, height: 24 })
    })
  }

  /** One measure: the watch measures on the next animation frame. */
  const measured = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))

  /** Scroll the column body to `top` – the watch hears the scroll. */
  function scrollColumn(top: number) {
    const body = screen.getByRole('region')
    body.scrollTop = top
    body.dispatchEvent(new Event('scroll'))
  }

  beforeEach(() => {
    installStorage()
    installWideScreen()
    installLayout()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('marks a Hoch card below the view beside the count, and a click points at it', async () => {
    const user = userEvent.setup()
    const pointedAt: string[] = []
    const stop = onIncidentHighlight((id) => pointedAt.push(id))
    renderWithIntl(<Board operations={[op('a'), op('b'), op('c'), op('d', { priority: 'high' })]} />)

    const mark = await screen.findByRole('button', { name: 'Eingegangen: 1 Hoch weiter unten' })
    expect(mark).toHaveTextContent('1')
    await user.click(mark)
    expect(pointedAt).toEqual(['d'])
    // The mark goes once the card shows: focus waits on the card, not on <body>.
    expect(screen.getByText('Hauptstrasse d').closest('[data-incident-id]')).toHaveFocus()
    stop()
  })

  it('says nothing while the Hoch card shows, and «weiter oben» once it is scrolled past', async () => {
    renderWithIntl(<Board operations={[op('d', { priority: 'high' }), op('a'), op('b'), op('c')]} />)
    await measured()
    expect(screen.queryByRole('button', { name: /Hoch/ })).not.toBeInTheDocument()

    scrollColumn(300)
    expect(await screen.findByRole('button', { name: 'Eingegangen: 1 Hoch weiter oben' })).toBeInTheDocument()
  })

  it('keeps walking up once a jump went up, so no Hoch card is skipped', async () => {
    const user = userEvent.setup()
    const pointedAt: string[] = []
    const stop = onIncidentHighlight((id) => pointedAt.push(id))
    const high = { priority: 'high' as const }
    renderWithIntl(<Board operations={[op('h1', high), op('a'), op('b'), op('h2', high), op('c'), op('d'), op('h3', high)]} />)

    // Scrolled to the end: h1 and h2 above, h3 in view – the jump goes up, to h2.
    scrollColumn(700)
    await user.click(await screen.findByRole('button', { name: 'Eingegangen: 2 Hoch weiter oben' }))
    // From h2's place h1 is above and h3 below: still up, to h1 – not back down to h3.
    scrollColumn(300)
    await user.click(await screen.findByRole('button', { name: 'Eingegangen: 2 Hoch ausser Sicht' }))

    expect(pointedAt).toEqual(['h2', 'h1'])
    stop()
  })

  it('goes on to the next card each time it is clicked again before the jumps land', async () => {
    const user = userEvent.setup()
    const pointedAt: string[] = []
    const stop = onIncidentHighlight((id) => pointedAt.push(id))
    const high = { priority: 'high' as const }
    renderWithIntl(<Board operations={[op('a'), op('b'), op('c'), op('h1', high), op('d'), op('h2', high), op('h3', high)]} />)

    // jsdom never scrolls: every click finds h1, h2 and h3 still below.
    const mark = await screen.findByRole('button', { name: 'Eingegangen: 3 Hoch weiter unten' })
    await user.click(mark)
    await user.click(mark)
    await user.click(mark)

    expect(pointedAt).toEqual(['h1', 'h2', 'h3'])
    stop()
  })

  it('jumps again to a card that landed and was scrolled away', async () => {
    const user = userEvent.setup()
    const pointedAt: string[] = []
    const stop = onIncidentHighlight((id) => pointedAt.push(id))
    renderWithIntl(<Board operations={[op('a'), op('b'), op('c'), op('h', { priority: 'high' })]} />)

    await user.click(await screen.findByRole('button', { name: 'Eingegangen: 1 Hoch weiter unten' }))
    scrollColumn(300) // the jump lands: h in view, the mark goes
    await waitFor(() => expect(screen.queryByRole('button', { name: /Hoch/ })).not.toBeInTheDocument())
    scrollColumn(0) // the operator scrolls back up at once
    await user.click(await screen.findByRole('button', { name: 'Eingegangen: 1 Hoch weiter unten' }))

    expect(pointedAt).toEqual(['h', 'h'])
    stop()
  })

  it('drops a card that left Hoch at once, before the next measure', async () => {
    const high = { priority: 'high' as const }
    const cards = (dPriority: 'high' | 'medium') => [op('a'), op('b'), op('c'), op('d', { priority: dPriority }), op('e', high)]
    const { rerender } = renderWithIntl(<Board operations={cards('high')} />)
    await screen.findByRole('button', { name: 'Eingegangen: 2 Hoch weiter unten' })

    rerender(<Board operations={cards('medium')} />)

    expect(screen.getByRole('button', { name: 'Eingegangen: 1 Hoch weiter unten' })).toBeInTheDocument()
  })

  it('flies no mark over finished work', async () => {
    const returning = columns.find((c) => c.id === 'returning')!
    renderWithIntl(<Board column={returning} operations={[op('a'), op('b'), op('c'), op('d', { priority: 'high' })]} />)
    await measured()
    expect(screen.queryByRole('button', { name: /Hoch/ })).not.toBeInTheDocument()
  })
})

// Fable hunt kp-rueck-4 (pick B): an Übung opened as seven empty columns and no word on where
// the Einsätze come from.
describe('an empty Übung', () => {
  beforeEach(() => installStorage())
  afterEach(() => vi.unstubAllGlobals())

  it('says the Übungs-Steuerung plays the Einsätze in, and stays open on a laptop for it', () => {
    // A laptop: an empty column folds to a strip there – this one must not.
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    renderWithIntl(<Board operations={[]} trainingEmptyHint />)

    const hint = screen.getByTestId('training-empty-hint')
    expect(hint).toHaveTextContent('In einer Übung spielt die Übungs-Steuerung die Einsätze ein. Sie erscheinen hier.')
    expect(hint).toHaveTextContent('Einen Einsatz selbst erfassen: «Neuer Einsatz» unten links.')
  })

  it('still says «Keine Treffer.» under a search', () => {
    installWideScreen()
    renderWithIntl(<Board operations={[]} searchActive trainingEmptyHint />)
    expect(screen.getByText('Keine Treffer.')).toBeInTheDocument()
    expect(screen.queryByTestId('training-empty-hint')).toBeNull()
  })
})
