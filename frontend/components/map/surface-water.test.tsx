import { afterEach, describe, expect, it, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MapLegend } from "@/components/map-legend"
import { SURFACE_WATER_SOURCE_ID } from "@/lib/surface-water"
import { renderWithIntl } from "@/test-utils/render-with-intl"
import { SurfaceWaterLayer } from "./surface-water"

const { listeners } = vi.hoisted(() => ({ listeners: new Map<string, (event: object) => void>() }))
vi.mock("react-map-gl/maplibre", () => {
  // A map that has not loaded yet: it has listeners, and never fires `load`.
  const map = {
    on: (name: string, listener: (event: object) => void) => listeners.set(name, listener), off: () => {},
    getSource: () => undefined,
  }
  return { Layer: () => null, Source: () => null, useMap: () => ({ current: { getMap: () => map } }) }
})

afterEach(() => vi.restoreAllMocks())

describe("the flood areas", () => {
  it("have their colour key in the legend, which folds while «Ebenen» is open", async () => {
    const onUnfold = vi.fn()
    const { rerender } = renderWithIntl(<MapLegend flood="Hochwasser" />)
    for (const words of ["Hochwasser", "erhebliche Gefährdung", "mittlere Gefährdung", "geringe Gefährdung", "Restgefährdung"]) {
      expect(screen.getByText(words)).toBeVisible()
    }
    rerender(<MapLegend flood="Hochwasser" folded onUnfold={onUnfold} />)
    expect(screen.queryByText("Restgefährdung")).toBeNull()
    await userEvent.click(screen.getByRole("button", { name: "Legende anzeigen" }))
    expect(onUnfold).toHaveBeenCalledOnce()
  })
})

describe("the surface-water layer", () => {
  it("opens the legend when it goes on: depth classes, what is missing, the source", async () => {
    const { rerender } = renderWithIntl(<MapLegend />)
    await userEvent.click(screen.getByRole("button", { name: "Legende ausblenden" }))
    expect(screen.queryByText("Oberflächenabfluss")).not.toBeInTheDocument()

    rerender(<MapLegend surfaceWater="on" />)
    expect(screen.getByText("über 25 cm tief")).toBeVisible()
    expect(screen.getByText(/Nicht eingerechnet: Kanalisation/)).toBeVisible()
    expect(screen.getByRole("link", { name: /BAFU/ })).toBeVisible()

    rerender(<MapLegend surfaceWater="failed" />)
    expect(screen.getByText(/braucht Internet/)).toBeVisible()
  })

  it("says that a tile is missing for as long as it is in view, also before the map has loaded", () => {
    const onStateChange = vi.fn()
    render(<SurfaceWaterLayer visible onStateChange={onStateChange} />)
    act(() => listeners.get("error")?.({ sourceId: "kp-basemap" }))
    expect(onStateChange.mock.calls).toEqual([["loading"]])
    const tile = { state: "errored", uses: 1 }
    act(() => listeners.get("error")?.({ sourceId: SURFACE_WATER_SOURCE_ID, tile }))
    act(() => listeners.get("render")?.({}))
    expect(onStateChange).toHaveBeenLastCalledWith("failed")
    tile.uses = 0
    act(() => listeners.get("render")?.({}))
    expect(onStateChange).toHaveBeenLastCalledWith("loading")
  })
})
