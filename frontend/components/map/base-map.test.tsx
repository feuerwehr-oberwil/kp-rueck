/**
 * The two decisions `<BaseMap>` makes without a GL context, tested without one.
 *
 * `baseLayerMoves` is the layer-order guard across a style swap – the auto→offline fallback is the
 * one moment react-map-gl re-appends the surfaces' sources, and getting it wrong buries the
 * assignment lines under the basemap on a station whose uplink just died. `reportMapError` is the
 * cap that keeps a viewport full of failing tiles from filling the station's server log.
 */

import type { ReactNode } from "react"
import { describe, expect, it, vi, beforeEach } from "vitest"
import { screen } from "@testing-library/react"

import { LAYER_ANCHOR_ID } from "@/lib/map-layers/layers"
import { swisstopoStyle } from "@/lib/swisstopo-style"
import { renderWithIntl } from "@/test-utils/render-with-intl"
import { aerialPhoto, BaseMap, baseLayerMoves, reportMapError, tileZoomAt, type OrderedLayer } from "./base-map"

const reportClientError = vi.hoisted(() => vi.fn())
vi.mock("@/lib/report-error", () => ({ reportClientError }))

const mode = vi.hoisted(() => ({ mapStyle: "osm" }))
const COPY = { version: "v1", bounds: [7.4, 47.4, 7.6, 47.6] as [number, number, number, number], min_zoom: 9, max_zoom: 16 }
vi.mock("@/lib/hooks/use-map-mode", async (original) => ({
  ...(await original<object>()),
  useMapMode: () => ({ isOnline: false, mapStyle: mode.mapStyle, handleTileError: () => {}, getOnlineRasterBasemap: () => ({ tiles: ["online"], tileSize: 256, maxzoom: 19 }) }),
}))
vi.mock("@/lib/hooks/use-own-map", () => ({ useOwnMap: () => ({ base: COPY, photo: null }) }))
vi.mock("@/lib/hooks/use-tile-availability", () => ({ useTileAvailability: () => ({ availability: { status: "missing" } }) }))
vi.mock("react-map-gl/maplibre", () => ({
  default: ({ mapStyle, children }: { mapStyle: { sources: object }; children: ReactNode }) => <div><output>{JSON.stringify(mapStyle.sources)}</output>{children}</div>,
  Source: ({ tiles }: { tiles?: string[] }) => <output>{tiles}</output>,
  Layer: () => null,
  AttributionControl: () => null,
  useControl: () => null,
}))

const base = (id: string): OrderedLayer => ({ id, isBase: true })
const name = (id: string): OrderedLayer => ({ id, isBase: true, isName: true })
const overlay = (id: string): OrderedLayer => ({ id, isBase: false })

describe("baseLayerMoves", () => {
  it("asks for nothing while the basemap is already at the bottom", () => {
    expect(
      baseLayerMoves([base("kp-basemap-tiles"), overlay("assignment-lines-line"), overlay("group-routes-line")]),
    ).toEqual([])
  })

  it("moves a basemap that re-appended above the overlays back underneath them", () => {
    const moves = baseLayerMoves([
      overlay("assignment-lines-line"),
      overlay("vehicle-trails-line"),
      base("kp-basemap-tiles"),
    ])

    expect(moves).toEqual([{ id: "kp-basemap-tiles", beforeId: "assignment-lines-line" }])
  })

  it("moves every drifted base layer and keeps their order among themselves", () => {
    // What the offline vector style looks like when it lands after the overlays are already up.
    const moves = baseLayerMoves([
      overlay("assignment-lines-line"),
      base("background"),
      base("water"),
      base("road"),
    ])

    expect(moves).toEqual([
      { id: "background", beforeId: "assignment-lines-line" },
      { id: "water", beforeId: "assignment-lines-line" },
      { id: "road", beforeId: "assignment-lines-line" },
    ])
  })

  it("leaves the base layers below the FIRST overlay alone", () => {
    const moves = baseLayerMoves([
      base("background"),
      base("water"),
      overlay("assignment-lines-line"),
      base("kp-basemap-tiles"),
    ])

    expect(moves).toEqual([{ id: "kp-basemap-tiles", beforeId: "assignment-lines-line" }])
  })

  it("puts the names over the map layers and under the lines, and then asks for nothing more", () => {
    const sorted = [base("roads"), overlay("kp-layer-pipes"), overlay(LAYER_ANCHOR_ID), name("streets"), name("places"), overlay("lines")]
    expect(baseLayerMoves(sorted)).toEqual([])
    const fresh = [base("roads"), name("streets"), name("places"), ...sorted.filter((layer) => !layer.isBase)]
    const swapped = [...sorted.filter((layer) => !layer.isBase), base("roads"), name("streets"), name("places")]
    const names = [{ id: "streets", beforeId: "lines" }, { id: "places", beforeId: "lines" }]
    expect(baseLayerMoves(fresh)).toEqual(names)
    expect(baseLayerMoves(swapped)).toEqual([{ id: "roads", beforeId: "kp-layer-pipes" }, ...names])
  })

  it("asks for nothing when there is no overlay, and nothing when there is no basemap", () => {
    expect(baseLayerMoves([base("background"), base("water")])).toEqual([])
    expect(baseLayerMoves([overlay("assignment-lines-line")])).toEqual([])
    expect(baseLayerMoves([])).toEqual([])
  })
})

describe("the own copy of the map", () => {
  const copy = COPY

  it.each(["swisstopo", "osm", "carto-dark"])("draws the map without internet whatever the style is (%s)", (style) => {
    mode.mapStyle = style
    renderWithIntl(<BaseMap initialViewState={{ longitude: 7.5, latitude: 47.5, zoom: 14 }} />)
    expect(screen.getByText(/own-map\/base/)).toBeInTheDocument()
    expect(screen.queryByText("online")).toBeNull()
  })

  it("is asked only for the zooms it holds", () => {
    expect(aerialPhoto(copy)).toMatchObject({ minzoom: 9, maxzoom: 16, bounds: copy.bounds })
    expect(swisstopoStyle("map", false, { tiles: "/{z}", bounds: copy.bounds, maxzoom: 13 }).sources.map).toMatchObject({ maxzoom: 13 })
  })

  it("is checked for its cover at the zoom whose tiles are on screen", () => {
    expect(tileZoomAt(18, copy, true)).toBe(16)
    expect(tileZoomAt(12.2, copy, true)).toBe(13)
    expect(tileZoomAt(18, { ...copy, max_zoom: 13 }, false)).toBe(13)
  })
})

describe("reportMapError", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    reportClientError.mockClear()
  })

  it("reports a distinct failure once, however often the tiles repeat it", () => {
    const seen = new Set<string>()
    const tileError = new Error("Failed to fetch tile")

    expect(reportMapError(tileError, seen, 3)).toBe(true)
    expect(reportMapError(new Error("Failed to fetch tile"), seen, 3)).toBe(false)
    expect(reportClientError).toHaveBeenCalledTimes(1)
  })

  it("stops reporting past the cap but never stops logging", () => {
    const seen = new Set<string>()
    for (const message of ["one", "two", "three", "four", "five"]) {
      reportMapError(new Error(message), seen, 3)
    }

    expect(reportClientError).toHaveBeenCalledTimes(3)
    expect(console.error).toHaveBeenCalledTimes(5)
  })
})
