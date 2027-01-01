import { describe, expect, it } from 'vitest'
import type { ApiMapLayer } from '@/lib/api/types'
import { isStorm } from '@/lib/hooks/use-map-layers'
import { dataDate, drawOrder, groupLayers, layerColor } from './layers'
import { formatMeasured, pathMeters } from './measure'

const layer = (id: string, over: Partial<ApiMapLayer>): ApiMapLayer => ({
  id, group: 'Wasser', label: id, kind: 'line', symbol: null, color: '#111111', night_color: null, opacity: null,
  max_zoom: null, attribution: null, storm: false, version: null, updated_at: null, ...over,
})

describe('the layers', () => {
  const layers = [
    layer('hydrants', { kind: 'point', updated_at: '2026-10-02T00:00:00Z' }),
    layer('gas', { group: 'Gas', updated_at: '2026-09-01T00:00:00Z' }),
    layer('later', { group: 'Neu' }),
    layer('flood', { group: 'Gefahren', kind: 'raster' }),
  ]

  it('stand in the panel by group, a group nobody knows yet at the end', () => {
    expect(groupLayers(layers).map(({ group }) => group)).toEqual(['Wasser', 'Gefahren', 'Gas', 'Neu'])
  })

  it('are drawn pictures first, points last', () => {
    expect(drawOrder(layers).map(({ id }) => id)).toEqual(['flood', 'gas', 'later', 'hydrants'])
  })

  it('carry the date of their oldest file', () => {
    expect(dataDate(layers)).toBe('2026-09-01T00:00:00Z')
    expect(dataDate([layers[3]])).toBeNull()
  })

  it('wear the night colour on a dark map, when KP Front has one', () => {
    expect(layerColor(layer('a', { night_color: '#eeeeee' }), true)).toBe('#eeeeee')
    expect(layerColor(layer('a', {}), true)).toBe('#111111')
  })
})

it('a storm is an open Elementarereignis', () => {
  expect(isStorm([{ type: 'elementarereignis', status: 'active' }])).toBe(true)
  expect(isStorm([{ type: 'elementarereignis', status: 'complete' }, { type: 'brandbekaempfung', status: 'active' }])).toBe(false)
})

it('measures along the line, to the metre', () => {
  // 0.001° of latitude is 111 m.
  const meters = pathMeters([[7.5, 47.5], [7.5, 47.501], [7.5, 47.5]])
  expect(Math.round(meters)).toBe(222)
  expect(formatMeasured(meters)).toBe('222 m')
  expect(formatMeasured(1240)).toBe('1,24 km')
})
