import { afterEach, describe, expect, it, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MapLegend } from "@/components/map-legend"
import { MapViewMenu } from "@/app/map/view-menu"
import { DEFAULT_MAP_VIEW_OPTIONS } from "@/app/map/map-view-options"
import { apiClient } from "@/lib/api-client"
import { SURFACE_WATER_SOURCE_ID } from "@/lib/surface-water"
import { renderWithIntl } from "@/test-utils/render-with-intl"
import { SurfaceWaterLayer } from "./surface-water"

const { listeners } = vi.hoisted(() => ({ listeners: new Map<string, (event: object) => void>() }))
vi.mock("react-map-gl/maplibre", () => {
  // A map that has not loaded yet: it has listeners, and never fires `load`.
  const map = { on: (name: string, listener: (event: object) => void) => listeners.set(name, listener), off: () => {} }
  return { Layer: () => null, Source: () => null, useMap: () => ({ current: { getMap: () => map } }) }
})

afterEach(() => vi.restoreAllMocks())

const menu = (
  <MapViewMenu
    options={DEFAULT_MAP_VIEW_OPTIONS}
    changeView={() => {}}
    gpsAvailable={false}
    hasClosures={false}
    weatherAvailable={false}
    isMobile={false}
    statusGroupCounts={{ open: 0, active: 0, completed: 0 }}
    colorLegend={[]}
  />
)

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

  it("is offered on the hosted board, not on KP Rück Offline", async () => {
    const role = vi.spyOn(apiClient, "getDeployment")
    role.mockResolvedValue({ role: "production", label: null, blocked_domains: [] })
    const hosted = renderWithIntl(menu)
    await userEvent.click(screen.getByRole("button", { name: /Ansicht/ }))
    expect(await screen.findByRole("menuitemcheckbox", { name: /Oberflächenabfluss/ })).not.toBeChecked()
    hosted.unmount()

    role.mockResolvedValue({ role: "standby", label: "Offline", blocked_domains: [] })
    renderWithIntl(menu)
    await userEvent.click(screen.getByRole("button", { name: /Ansicht/ }))
    await vi.waitFor(() => expect(screen.queryByText("Oberflächenabfluss")).not.toBeInTheDocument())
    expect(screen.getByRole("menuitemcheckbox", { name: /Labels/ })).toBeVisible()
  })

  it("is not offered before the server has named its role", async () => {
    vi.spyOn(apiClient, "getDeployment").mockReturnValue(new Promise(() => {}))
    renderWithIntl(menu)
    await userEvent.click(screen.getByRole("button", { name: /Ansicht/ }))
    expect(screen.getByRole("menuitemcheckbox", { name: /Labels/ })).toBeVisible()
    expect(screen.queryByText("Oberflächenabfluss")).not.toBeInTheDocument()
  })

  it("says that a tile is missing for as long as it is in view, also before the map has loaded", () => {
    const onFailedChange = vi.fn()
    render(<SurfaceWaterLayer visible onFailedChange={onFailedChange} />)
    act(() => listeners.get("error")?.({ sourceId: "kp-basemap" }))
    expect(onFailedChange).not.toHaveBeenCalled()
    const tile = { state: "errored", uses: 1 }
    act(() => listeners.get("error")?.({ sourceId: SURFACE_WATER_SOURCE_ID, tile }))
    act(() => listeners.get("sourcedata")?.({ sourceId: SURFACE_WATER_SOURCE_ID, tile: { state: "loaded", uses: 1 } }))
    expect(onFailedChange).toHaveBeenLastCalledWith(true)
    tile.uses = 0
    act(() => listeners.get("idle")?.({}))
    expect(onFailedChange).toHaveBeenLastCalledWith(false)
  })
})
