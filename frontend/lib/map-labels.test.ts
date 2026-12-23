import { describe, expect, it } from 'vitest'
import { cardSide, estimateLabelWidth, focusOffset, labelMode, pickVisibleLabels, placeLabelSides, placeWallLabels, PHONE_LABEL_MIN_ZOOM, type LabelCandidate } from './map-labels'

const GEOMETRY = { labelOffsetX: 20, labelHeight: 28, dotSize: 24 }

function candidate(id: string, x: number, y: number, extra: Partial<LabelCandidate> = {}): LabelCandidate {
  return { id, x, y, width: 100, priority: 'medium', ...extra }
}

describe('labelMode', () => {
  it('draws every label on desktop, whatever the zoom', () => {
    expect(labelMode({ showLabels: true, compact: false, zoom: 10 })).toBe('all')
    expect(labelMode({ showLabels: true, compact: false, zoom: 18 })).toBe('all')
  })

  it('draws no permanent labels on a phone at the default zoom', () => {
    expect(labelMode({ showLabels: true, compact: true, zoom: 14 })).toBe('none')
    expect(labelMode({ showLabels: true, compact: true, zoom: PHONE_LABEL_MIN_ZOOM - 0.01 })).toBe('none')
  })

  it('brings collision-checked labels back on a phone from street level', () => {
    expect(labelMode({ showLabels: true, compact: true, zoom: PHONE_LABEL_MIN_ZOOM })).toBe('fit')
    expect(labelMode({ showLabels: true, compact: true, zoom: 18 })).toBe('fit')
  })

  it('«Beschriftungen» off means off on every device', () => {
    expect(labelMode({ showLabels: false, compact: false, zoom: 18 })).toBe('none')
    expect(labelMode({ showLabels: false, compact: true, zoom: 18 })).toBe('none')
  })
})

describe('pickVisibleLabels', () => {
  it('keeps labels that do not touch each other', () => {
    const visible = pickVisibleLabels([candidate('a', 0, 0), candidate('b', 0, 100), candidate('c', 300, 0)], GEOMETRY)
    expect([...visible].sort()).toEqual(['a', 'b', 'c'])
  })

  it('drops the second of two overlapping labels', () => {
    const visible = pickVisibleLabels([candidate('a', 0, 0), candidate('b', 0, 15)], GEOMETRY)
    expect(visible.has('a')).toBe(true)
    expect(visible.has('b')).toBe(false)
  })

  it('gives a contested spot to the higher priority', () => {
    const visible = pickVisibleLabels(
      [candidate('low', 0, 0, { priority: 'low' }), candidate('high', 0, 15, { priority: 'high' })],
      GEOMETRY,
    )
    expect([...visible]).toEqual(['high'])
  })

  it('never lets a label lie on another incident’s dot', () => {
    // b's dot sits inside a's label bubble (a's label runs from x=20 to x=120).
    const visible = pickVisibleLabels([candidate('a', 0, 0, { priority: 'high' }), candidate('b', 60, 0)], GEOMETRY)
    expect(visible.has('a')).toBe(false)
  })

  it('ignores anchors outside the viewport, so they block nothing', () => {
    const visible = pickVisibleLabels([candidate('off', -50, 50, { priority: 'high' }), candidate('on', 5, 50)], {
      ...GEOMETRY,
      viewport: { width: 390, height: 400 },
    })
    expect([...visible]).toEqual(['on'])
  })

  it('drops a label that would hang off the edge, but keeps its dot as an obstacle', () => {
    const viewport = { width: 390, height: 400 }
    // «edge» sits 40px from the right edge: its 100px label cannot fit.
    const visible = pickVisibleLabels([candidate('edge', 350, 100, { priority: 'high' }), candidate('left', 300, 100)], {
      ...GEOMETRY,
      viewport,
    })
    expect(visible.has('edge')).toBe(false)
    // «left»'s label (320–420) would also leave the map; nothing is drawn rather than a stub.
    expect(visible.has('left')).toBe(false)
    const inner = pickVisibleLabels([candidate('edge', 350, 100), candidate('inner', 200, 100)], { ...GEOMETRY, viewport })
    // «inner»'s label (220–320) stays clear of edge's dot (338–362) and fits.
    expect([...inner]).toEqual(['inner'])
  })
})

describe('estimateLabelWidth', () => {
  it('grows with the text and with each crew counter', () => {
    const short = estimateLabelWidth('Weg 1', 0)
    const long = estimateLabelWidth('Bahnhofstrasse 1, Coop Center', 0)
    expect(long).toBeGreaterThan(short)
    expect(estimateLabelWidth('Weg 1', 2)).toBeGreaterThan(short)
  })
})

describe('placeLabelSides (desktop)', () => {
  it('keeps a label that collides with nothing on the right', () => {
    expect([...placeLabelSides([candidate('a', 200, 0), candidate('b', 200, 100)], GEOMETRY)]).toEqual([])
  })

  it('flips the lower claim of two colliding labels to the left of its pin', () => {
    // Rebbergstrasse 31 (Hoch) over Rebbergstrasse 5 (Mittel), 20px apart: 5 goes left.
    const left = placeLabelSides(
      [candidate('31', 210, 0, { priority: 'high' }), candidate('5', 200, 20, { priority: 'medium' })],
      GEOMETRY,
    )
    expect([...left]).toEqual(['5'])
  })

  it('flips a label whose right side would lie on another incident’s dot', () => {
    // b's dot sits inside a's right-hand label (x 220–320).
    expect([...placeLabelSides([candidate('a', 200, 0, { priority: 'high' }), candidate('b', 260, 0)], GEOMETRY)]).toContain('a')
  })

  it('stays right when the left side is taken too – overlapping, never dropped', () => {
    // c sits between two dots that cover both of its sides.
    const left = placeLabelSides(
      [candidate('w', 140, 0, { priority: 'high' }), candidate('c', 200, 0), candidate('e', 260, 0, { priority: 'high' })],
      GEOMETRY,
    )
    expect(left.has('c')).toBe(false)
  })

  it('flips a label whose right side would lie on a count bubble', () => {
    // A bubble at x=260 has no label of its own and belongs to no candidate.
    const left = placeLabelSides([candidate('a', 200, 0)], { ...GEOMETRY, obstacles: [{ x: 260, y: 0, width: 44, height: 44 }] })
    expect([...left]).toEqual(['a'])
  })

  it('flips a label away from a vehicle pill, and drops it on a phone', () => {
    // A 70×20 pill centred at x=260 lies on a's right-hand label (x 220–320).
    const pill = { x: 260, y: 0, width: 70, height: 20 }
    expect([...placeLabelSides([candidate('a', 200, 0)], { ...GEOMETRY, obstacles: [pill] })]).toEqual(['a'])
    expect(pickVisibleLabels([candidate('a', 200, 0)], { ...GEOMETRY, obstacles: [pill] }).size).toBe(0)
  })

  it('flips a label that would hang off the map’s right edge', () => {
    const left = placeLabelSides([candidate('edge', 350, 100)], { ...GEOMETRY, viewport: { width: 390, height: 400 } })
    expect([...left]).toEqual(['edge'])
  })
})

describe('placeWallLabels', () => {
  const wall = (id: string, x: number, y: number, extra: Partial<LabelCandidate> = {}) => candidate(id, x, y, { shortWidth: 24, ...extra })
  /** `id → «place»`, with a `#` where only the number is shown. */
  const place = (candidates: LabelCandidate[], extra = {}) =>
    Object.fromEntries(
      [...placeWallLabels(candidates, { ...GEOMETRY, ...extra })].map(([id, label]) => [id, `${label.place}${label.short ? '#' : ''}`]),
    )

  it('keeps every address that has room', () => {
    expect(place([wall('a', 200, 0), wall('b', 200, 100)])).toEqual({ a: 'right', b: 'right' })
  })

  it('gives the red Einsatz its address first, the other one goes left', () => {
    expect(place([wall('mittel', 300, 0), wall('hoch', 300, 25, { priority: 'high' })])).toEqual({ hoch: 'right', mittel: 'left' })
  })

  it('shows only the number where the address fits on neither side', () => {
    // Dots 75px to either side: the 100px address reaches both, the 24px number neither.
    expect(place([wall('w', 125, 0), wall('c', 200, 0, { priority: 'high' }), wall('e', 275, 0)]).c).toBe('right#')
  })

  it('never lets an address cover another pin’s number', () => {
    // The red address would fit on the right but for the number of the pin under it.
    const { hoch, unten } = place([wall('hoch', 200, 0, { priority: 'high' }), wall('unten', 215, 26, { priority: 'low' })])
    expect([hoch, unten]).toEqual(['left', 'right'])
  })

  it('moves a grey number out of the way of a red address', () => {
    // A dot closes the red pin's left side; the grey pin's number reaches into its right one.
    const { hoch, grau } = place([
      wall('hoch', 200, 0, { priority: 'high' }),
      wall('zu', 125, 0),
      wall('grau', 240, 29, { priority: 'low' }),
    ])
    expect([hoch, grau]).toEqual(['right', 'below#'])
  })

  it('lets a number push the next one on, so that all of them fit', () => {
    // Placed one by one, each on its first free side, two of these covered each other.
    const size = { labelOffsetX: 24, labelHeight: 32, dotSize: 32 }
    const pins = [wall('a', 538, 378), wall('b', 515, 297), wall('c', 563, 348), wall('d', 621, 373)]
    const labels = placeWallLabels(pins.map((pin) => ({ ...pin, shortWidth: 30 })), size)
    const boxes = [...labels].map(([id, { place: at, short }]) => {
      const { x, y } = pins.find((pin) => pin.id === id) ?? { x: 0, y: 0 }
      const width = short ? 30 : 100
      const left = at === 'right' ? x + 24 : at === 'left' ? x - 24 - width : x - width / 2
      const top = at === 'above' ? y - 56 : at === 'below' ? y + 24 : y - 16
      return { left, top, right: left + width, bottom: top + 32 }
    })
    const overlap = boxes.some((a, i) =>
      boxes.slice(i + 1).some((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom),
    )
    expect(overlap).toBe(false)
  })

  it('puts a number with no free place where the least of it is covered', () => {
    const dot = (x: number, y: number) => ({ x, y, width: 24, height: 24 })
    // Right, left and above lie under a dot; below, a dot covers one corner.
    expect(place([wall('c', 200, 0)], { obstacles: [dot(232, 0), dot(168, 0), dot(200, -34), dot(215, 40)] })).toEqual({ c: 'below#' })
  })

  it('hangs a number above its pin when dots take both sides, and below when the top is taken too', () => {
    const sides = [wall('w', 160, 0), wall('e', 240, 0)]
    expect(place([wall('c', 200, 0, { priority: 'high' }), ...sides]).c).toBe('above#')
    expect(place([wall('c', 200, 0, { priority: 'high' }), ...sides, wall('n', 200, -40)]).c).toBe('below#')
  })

  it('moves a label out from under the open legend and off the map’s edge', () => {
    expect(place([wall('a', 200, 100)], { obstacles: [{ x: 340, y: 100, width: 100, height: 200 }] })).toEqual({ a: 'left' })
    expect(place([wall('a', 350, 100)], { viewport: { width: 390, height: 400 } })).toEqual({ a: 'left' })
  })

  it('keeps a pin off screen to its number', () => {
    expect(place([wall('a', -10, 100)], { viewport: { width: 390, height: 400 } })).toEqual({ a: 'right#' })
  })
})

describe('focusOffset', () => {
  const NO_PADDING = { top: 0, right: 0, bottom: 0, left: 0 }
  // A 32px pin, its 232px card hanging 24px right of the anchor, 80px tall.
  const PIN_AND_CARD = { left: -16, top: -40, right: 24 + 232, bottom: 40 }

  it('puts the pin left of centre so pin + card sit centred together', () => {
    const [dx, dy] = focusOffset({ width: 343, height: 400, padding: NO_PADDING, box: PIN_AND_CARD })
    // Box 272 wide: starts at (343 - 272) / 2 = 35.5, pin 16px further = 51.5 → 171.5 left of centre.
    expect(dx).toBe(-120)
    expect(dy).toBe(0)
    // …and the card ends inside the map.
    expect(343 / 2 + dx + PIN_AND_CARD.right).toBeLessThanOrEqual(343)
  })

  it('centres a lone pin, as before, when there is no card', () => {
    expect(focusOffset({ width: 343, height: 400, padding: NO_PADDING, box: { left: -16, top: -16, right: 16, bottom: 16 } }))
      .toEqual([0, 0])
  })

  it('centres in what the chrome leaves – a chip row on top pushes the pin down', () => {
    const [, dy] = focusOffset({ width: 343, height: 400, padding: { ...NO_PADDING, top: 60 }, box: PIN_AND_CARD })
    expect(dy).toBe(30)
  })

  it('keeps the card in view when the map is narrower than pin + card', () => {
    const padding = { top: 12, right: 12, bottom: 12, left: 12 }
    const [dx] = focusOffset({ width: 240, height: 400, padding, box: PIN_AND_CARD })
    // The card's right edge lands exactly on the padded right edge; the pin is pushed past the left.
    expect(240 / 2 + dx + PIN_AND_CARD.right).toBe(240 - 12)
  })

  it('keeps the card\'s top in view when it is taller than the map', () => {
    const padding = { top: 10, right: 0, bottom: 10, left: 0 }
    const [, dy] = focusOffset({ width: 400, height: 60, padding, box: PIN_AND_CARD })
    expect(60 / 2 + dy + PIN_AND_CARD.top).toBe(10)
  })
})

// The open legend covered the selected card's right half (sweep VIS.18).
describe('cardSide', () => {
  const viewport = { width: 1000, height: 800 }
  const card = { width: 300, height: 140 }
  // The legend, bottom right: x 720–990, y 380–790.
  const legend = { x: 855, y: 585, width: 270, height: 410 }

  it('hangs right when nothing is in the way', () => {
    expect(cardSide({ anchor: { x: 400, y: 400 }, card, labelOffsetX: 20, chrome: [], viewport })).toBe('right')
  })

  it('flips left when the open legend covers it on the right', () => {
    expect(cardSide({ anchor: { x: 560, y: 470 }, card, labelOffsetX: 20, chrome: [legend], viewport })).toBe('left')
  })

  it('stays right when the left covers more (the map edge counts too)', () => {
    expect(cardSide({ anchor: { x: 120, y: 470 }, card, labelOffsetX: 20, chrome: [{ x: 290, y: 470, width: 60, height: 60 }], viewport })).toBe('right')
  })
})
