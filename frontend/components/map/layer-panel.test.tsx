import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useEffect, useState } from "react"
import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { apiClient } from "@/lib/api-client"
import type { ApiMapLayer } from "@/lib/api/types"
import { useMapLayers } from "@/lib/hooks/use-map-layers"
import { useMapViewOptions } from "@/lib/hooks/use-map-view-options"
import { renderWithIntl } from "@/test-utils/render-with-intl"
import { LayerPanel, type MapMenu } from "./layer-panel"
import { LayersFailedChip, LayersLoadingChip } from "./map-notices"

const layer = (over: Partial<ApiMapLayer> & Pick<ApiMapLayer, "id" | "group" | "label">): ApiMapLayer => ({
  kind: "line", symbol: null, color: "#0f52b5", night_color: null, opacity: null, max_zoom: null,
  attribution: null, storm: false, version: 1, updated_at: "2026-11-12T08:00:00Z", ...over,
})
const PIPES = layer({ id: "pipes", group: "Wasser", label: "Wasserleitungen" })
const SEWER = layer({ id: "sewer", group: "Abwasser", label: "Schmutzwasser", storm: true })
const FLOOD = layer({ id: "flood", group: "Gefahren", label: "Hochwasser", kind: "raster", storm: true, version: null, updated_at: null })

const line = { version: 1, updated_at: "2026-11-12T08:00:00Z", type: "FeatureCollection" as const, features: [{ type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: [[7, 47], [7.1, 47]] } }] }

const MANHOLES = layer({ id: "manholes", group: "Abwasser", label: "Schächte", kind: "point", storm: true })

/** The page with every switch on offer. `ground`: the base map is there, so the layers may start. */
function Harness({ eventId, ground = true, phone = false, ...offered }: { eventId: string; ground?: boolean; phone?: boolean } & Partial<MapMenu>) {
  const layers = useMapLayers(eventId)
  const [options, changeView] = useMapViewOptions()
  const [panelOpen, setPanelOpen] = useState(false)
  const { start } = layers
  useEffect(() => {
    if (ground) start()
  }, [ground, start])
  const menu: MapMenu = { options, changeView, gpsAvailable: true, weatherAvailable: true, closureCount: 2, statusGroupCounts: null, colorLegend: [], ...offered }
  return (
    <>
      <LayerPanel layers={layers} menu={menu} phone={phone} zoomedIn={false} open={panelOpen} onOpenChange={setPanelOpen} />
      <LayersFailedChip layers={layers} />
      <LayersLoadingChip layers={layers} />
      <button onClick={() => layers.reportTiles("flood", "ready")}>tiles there</button>
      <button onClick={() => layers.reportTiles("flood", "failed")}>tile missing</button>
    </>
  )
}

const offer = (layers: ApiMapLayer[], reachable = true, known = layers.length > 0, configured = known) =>
  vi.spyOn(apiClient, "getMapLayers").mockResolvedValue({ configured, reachable, known, layers })
const toggle = async (name: RegExp) => userEvent.click(await screen.findByRole("switch", { name }))
const open = () => userEvent.click(screen.getByTestId("map-layers-button"))

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  vi.spyOn(apiClient, "getDeployment").mockResolvedValue({ role: "production", label: null, blocked_domains: [] })
})
afterEach(() => vi.restoreAllMocks())

describe("«Ebenen»", () => {
  it("loads a layer only when it goes on, and names the date of the pipe data", async () => {
    offer([PIPES, FLOOD])
    const load = vi.spyOn(apiClient, "getMapLayerData").mockResolvedValue(line)
    renderWithIntl(<Harness eventId="calm" />)
    await open()
    const pipes = await screen.findByRole("switch", { name: "Wasserleitungen" })
    expect(pipes).not.toBeChecked()
    expect(load).not.toHaveBeenCalled()
    await userEvent.click(pipes)
    expect(load).toHaveBeenCalledWith("pipes")
    expect(screen.getByText("Leitungsdaten vom 12.11.2026")).toBeVisible()
  })

  it("has only the vehicles, the Sperrungen and the labels on until somebody chooses, and counts the Sperrungen", async () => {
    offer([SEWER, FLOOD])
    renderWithIntl(<Harness eventId="quiet" />)
    await open()
    await screen.findByRole("switch", { name: /Hochwasser/ })
    const on = screen.getAllByRole("switch").filter((one) => one.getAttribute("aria-checked") === "true")
    expect(on).toEqual(["Fahrzeuge", "Sperrungen", "Labels"].map((name) => screen.getByRole("switch", { name })))
    expect(screen.getByRole("switch", { name: "Sperrungen" })).toHaveAccessibleDescription("2")
    expect(screen.getByRole("button", { name: "Alle Ebenen aus" })).toBeDisabled()
  })

  it("counts what was added to the map, and one click takes all of it off", async () => {
    offer([FLOOD])
    renderWithIntl(<Harness eventId="busy" />)
    await open()
    for (const name of [/Hochwasser/, /Linien/, /Wetter/, /Aufträge/]) await toggle(name)
    expect(screen.getByTestId("map-layers-button")).toHaveAccessibleName("Ebenen – 4 an")
    expect(screen.getByRole("button", { name: /Auftrag/ })).toHaveAttribute("aria-pressed", "true")
    await userEvent.click(screen.getByRole("button", { name: "Alle Ebenen aus" }))
    expect(screen.getByTestId("map-layers-button")).toHaveAccessibleName("Ebenen")
    expect(screen.getByRole("switch", { name: "Fahrzeuge" })).toBeChecked()
    expect(screen.getByRole("switch", { name: "Sperrungen" })).toBeChecked()
  })

  it("has the status groups on the phone, and no letters there", async () => {
    offer([])
    const desk = renderWithIntl(<Harness eventId="phone" />)
    await open()
    expect(screen.queryByRole("switch", { name: "Offen" })).toBeNull()
    expect(screen.getByText("L")).toBeVisible()
    desk.unmount()
    renderWithIntl(<Harness eventId="phone" phone statusGroupCounts={{ open: 3, active: 1, completed: 0 }} />)
    await open()
    expect(screen.getByRole("switch", { name: "Offen" })).toHaveAccessibleDescription("3")
    await userEvent.click(screen.getByRole("switch", { name: "Offen" }))
    expect(screen.getByRole("switch", { name: "Offen" })).not.toBeChecked()
    expect(screen.queryByText("L")).toBeNull()
  })

  it("offers no switch that can show nothing", async () => {
    offer([])
    renderWithIntl(<Harness eventId="bare" gpsAvailable={false} weatherAvailable={false} closureCount={0} />)
    await open()
    await screen.findByRole("switch", { name: /Oberflächenabfluss/ })
    expect(screen.queryByRole("switch", { name: /Fahrzeuge|Linien|Distanz|Fahrspuren|Sperrungen|Wetter/ })).toBeNull()
  })

  it("keeps the choice of an Ereignis while another one is open", async () => {
    offer([FLOOD])
    const first = renderWithIntl(<Harness eventId="first" />)
    await open()
    await toggle(/Hochwasser/)
    first.unmount()
    const other = renderWithIntl(<Harness eventId="other" />)
    await open()
    expect(await screen.findByRole("switch", { name: /Hochwasser/ })).not.toBeChecked()
    await userEvent.click(screen.getByRole("button", { name: "Luftbild" }))
    other.unmount()
    renderWithIntl(<Harness eventId="first" />)
    await open()
    expect(await screen.findByRole("switch", { name: /Hochwasser/ })).toBeChecked()
    expect(screen.getByRole("button", { name: "Luftbild" })).toHaveAttribute("aria-pressed", "false")
  })

  it("shows the date of the data on the map, not the one in the list", async () => {
    offer([{ ...PIPES, version: 2, updated_at: "2026-12-20T08:00:00Z" }], false)
    vi.spyOn(apiClient, "getMapLayerData").mockResolvedValue(line)
    renderWithIntl(<Harness eventId="older" />)
    await open()
    expect(await screen.findByText(/20\.12\.2026/)).toBeVisible()
    await userEvent.click(screen.getByRole("switch", { name: "Wasserleitungen" }))
    expect(await screen.findByText(/12\.11\.2026/)).toBeVisible()
  })

  it("loads nothing before the base map is there, and names what the map still waits for", async () => {
    offer([SEWER, FLOOD])
    const load = vi.spyOn(apiClient, "getMapLayerData").mockResolvedValue(line)
    const view = renderWithIntl(<Harness eventId="ground" ground={false} />)
    expect(screen.queryByTestId("layers-loading")).toBeNull()
    await open()
    await toggle(/Schmutzwasser/)
    await toggle(/Hochwasser/)
    expect(screen.getByTestId("layers-loading")).toHaveTextContent("Wird geladen: Schmutzwasser, Hochwasser")
    expect(load).not.toHaveBeenCalled()
    view.unmount()
    // The next visit: something is on, and the list that names it is on its way.
    renderWithIntl(<Harness eventId="ground" />)
    expect(screen.getByTestId("layers-loading")).toHaveTextContent("Wird geladen: Ebenen")
    await waitFor(() => expect(screen.getByTestId("layers-loading")).toHaveTextContent(/^Wird geladen: Hochwasser$/))
    await userEvent.click(screen.getByText("tiles there"))
    expect(screen.queryByTestId("layers-loading")).toBeNull()
  })

  it("says in the panel that manholes show only closer in", async () => {
    offer([SEWER, MANHOLES])
    vi.spyOn(apiClient, "getMapLayerData").mockResolvedValue(line)
    renderWithIntl(<Harness eventId="far" />)
    await open()
    await toggle(/Schächte/)
    await toggle(/Schmutzwasser/)
    expect(await screen.findByRole("switch", { name: /^Schächte ?erst beim Hineinzoomen sichtbar$/ })).toBeChecked()
    expect(screen.getByRole("switch", { name: "Schmutzwasser" })).toBeChecked()
  })

  it("says it when a layer is missing, so that an empty map does not read as «no danger»", async () => {
    offer([SEWER, FLOOD])
    vi.spyOn(apiClient, "getMapLayerData").mockRejectedValue(new Error("502"))
    renderWithIntl(<Harness eventId="failed" />)
    await open()
    await toggle(/Schmutzwasser/)
    await toggle(/Hochwasser/)
    await userEvent.click(screen.getByText("tile missing"))
    await waitFor(() => expect(screen.getByTestId("layers-failed")).toHaveTextContent("Schmutzwasser, Hochwasser"), { timeout: 4000 })
    expect(screen.getByTestId("layers-failed")).toHaveTextContent("Eine leere Karte heisst nicht «keine Gefahr».")
  })

  it.each([
    ["the list fails", () => vi.spyOn(apiClient, "getMapLayers").mockRejectedValue(new Error("502"))],
    ["no list is known", () => offer([], false, false, true)],
  ])("names a layer that is on by its name after a reload when %s", async (_, lose) => {
    offer([FLOOD])
    const before = renderWithIntl(<Harness eventId="lost" />)
    await open()
    await toggle(/Hochwasser/)
    before.unmount()
    lose()
    renderWithIntl(<Harness eventId="lost" />)
    await waitFor(() => expect(screen.getByTestId("layers-failed")).toHaveTextContent("Nicht geladen: Hochwasser"), { timeout: 4000 })
    expect(screen.getByTestId("layers-failed")).toHaveTextContent("Eine leere Karte heisst nicht «keine Gefahr».")
    await open()
    await userEvent.click(screen.getByRole("button", { name: "Alle Ebenen aus" }))
    expect(screen.queryByTestId("layers-failed")).toBeNull()
  })

  it("has only the base map and the federal surface water without KP Front", async () => {
    offer([])
    renderWithIntl(<Harness eventId="alone" />)
    await open()
    expect(await screen.findByRole("switch", { name: /Oberflächenabfluss/ })).not.toBeChecked()
    expect(screen.queryByRole("heading", { name: /Wasser|Abwasser|Gas/ })).toBeNull()
    await userEvent.click(screen.getByRole("button", { name: "Luftbild" }))
    expect(screen.getByRole("button", { name: "Luftbild" })).toHaveAttribute("aria-pressed", "true")
  })

  it("offers nothing that needs the internet on KP Rück Offline", async () => {
    vi.spyOn(apiClient, "getDeployment").mockResolvedValue({ role: "standby", label: "Offline", blocked_domains: [] })
    offer([PIPES, FLOOD], false)
    renderWithIntl(<Harness eventId="standby" />)
    await open()
    expect(await screen.findByRole("switch", { name: "Wasserleitungen" })).toBeVisible()
    expect(screen.queryByRole("heading", { name: "Gefahren" })).toBeNull()
    expect(screen.getByText(/letzte Kopie/)).toBeVisible()
  })
})
