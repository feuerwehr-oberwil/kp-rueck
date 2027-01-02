import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useEffect, useState } from "react"
import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { apiClient } from "@/lib/api-client"
import type { ApiMapLayer } from "@/lib/api/types"
import { useMapLayers } from "@/lib/hooks/use-map-layers"
import { renderWithIntl } from "@/test-utils/render-with-intl"
import { LayerPanel } from "./layer-panel"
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

/** `ground`: the base map is there, so the layers may start. */
function Harness({ eventId, storm = false, ground = true }: { eventId: string; storm?: boolean; ground?: boolean }) {
  const layers = useMapLayers(eventId, storm ? [{ type: "elementarereignis", status: "incoming" }] : [])
  const [panelOpen, setPanelOpen] = useState(false)
  const { start } = layers
  useEffect(() => {
    if (ground) start()
  }, [ground, start])
  return (
    <>
      <LayerPanel layers={layers} situation={[]} iconOnly={false} zoomedIn={false} open={panelOpen} onOpenChange={setPanelOpen} />
      <LayersFailedChip layers={layers} />
      <LayersLoadingChip layers={layers} />
      <button onClick={() => layers.reportTiles("flood", "ready")}>tiles there</button>
      <button onClick={() => layers.reportTiles("flood", "failed")}>tile missing</button>
    </>
  )
}

const offer = (layers: ApiMapLayer[], reachable = true, known = layers.length > 0, configured = known) =>
  vi.spyOn(apiClient, "getMapLayers").mockResolvedValue({ configured, reachable, known, layers })
const open = () => userEvent.click(screen.getByTestId("map-layers-button"))

beforeEach(() => {
  sessionStorage.clear()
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

  it("switches sewers and flood areas on in a storm, and one click switches everything off for good", async () => {
    offer([PIPES, SEWER, FLOOD])
    vi.spyOn(apiClient, "getMapLayerData").mockResolvedValue(line)
    const view = renderWithIntl(<Harness eventId="storm" storm />)
    await open()
    await waitFor(() => expect(screen.getByRole("switch", { name: /Schmutzwasser/ })).toBeChecked())
    expect(screen.getByRole("switch", { name: /Hochwasser/ })).toBeChecked()
    expect(screen.getByRole("switch", { name: /Wasserleitungen/ })).not.toBeChecked()
    expect(screen.getByRole("switch", { name: /Oberflächenabfluss/ })).not.toBeChecked()
    await userEvent.click(screen.getByRole("button", { name: "Alle Ebenen aus" }))
    view.rerender(<Harness eventId="storm" storm />)
    for (const one of screen.getAllByRole("switch")) expect(one).not.toBeChecked()
    expect(screen.getByRole("button", { name: "Alle Ebenen aus" })).toBeDisabled()
  })

  it("keeps «Alle Ebenen aus» while another Ereignis is open, whatever is picked there", async () => {
    offer([FLOOD])
    const first = renderWithIntl(<Harness eventId="first" storm />)
    await open()
    await waitFor(() => expect(screen.getByRole("switch", { name: /Hochwasser/ })).toBeChecked())
    await userEvent.click(screen.getByRole("button", { name: "Alle Ebenen aus" }))
    first.unmount()
    const other = renderWithIntl(<Harness eventId="other" storm />)
    await open()
    expect(await screen.findByRole("switch", { name: /Hochwasser/ })).toBeChecked()
    await userEvent.click(screen.getByRole("button", { name: "Luftbild" }))
    other.unmount()
    renderWithIntl(<Harness eventId="first" storm />)
    await open()
    expect(await screen.findByRole("switch", { name: /Hochwasser/ })).not.toBeChecked()
    expect(screen.getByRole("button", { name: "Luftbild" })).toHaveAttribute("aria-pressed", "false")
  })

  it("keeps a storm layer off that arrives after «Alle Ebenen aus»", async () => {
    offer([FLOOD])
    vi.spyOn(apiClient, "getMapLayerData").mockResolvedValue(line)
    const first = renderWithIntl(<Harness eventId="later" storm />)
    await open()
    await waitFor(() => expect(screen.getByRole("switch", { name: /Hochwasser/ })).toBeChecked())
    await userEvent.click(screen.getByRole("button", { name: "Alle Ebenen aus" }))
    first.unmount()
    offer([SEWER, FLOOD])
    renderWithIntl(<Harness eventId="later" storm />)
    await open()
    expect(await screen.findByRole("switch", { name: /Schmutzwasser/ })).not.toBeChecked()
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
    const view = renderWithIntl(<Harness eventId="ground" storm ground={false} />)
    expect(screen.getByTestId("layers-loading")).toHaveTextContent("Wird geladen: Ebenen")
    await waitFor(() => expect(screen.getByTestId("layers-loading")).toHaveTextContent("Wird geladen: Schmutzwasser, Hochwasser"))
    expect(load).not.toHaveBeenCalled()
    view.rerender(<Harness eventId="ground" storm />)
    await waitFor(() => expect(screen.getByTestId("layers-loading")).toHaveTextContent(/^Wird geladen: Hochwasser$/))
    await userEvent.click(screen.getByText("tiles there"))
    expect(screen.queryByTestId("layers-loading")).toBeNull()
  })

  it("says in the panel that manholes show only closer in", async () => {
    offer([SEWER, MANHOLES])
    vi.spyOn(apiClient, "getMapLayerData").mockResolvedValue(line)
    renderWithIntl(<Harness eventId="far" storm />)
    await open()
    expect(await screen.findByRole("switch", { name: /^Schächte ?erst beim Hineinzoomen sichtbar$/ })).toBeChecked()
    expect(screen.getByRole("switch", { name: "Schmutzwasser" })).toBeChecked()
  })

  it("says it when a layer is missing, so that an empty map does not read as «no danger»", async () => {
    offer([SEWER, FLOOD])
    vi.spyOn(apiClient, "getMapLayerData").mockRejectedValue(new Error("502"))
    renderWithIntl(<Harness eventId="failed" storm />)
    await userEvent.click(screen.getByText("tile missing"))
    await waitFor(() => expect(screen.getByTestId("layers-failed")).toHaveTextContent("Schmutzwasser, Hochwasser"), { timeout: 4000 })
    expect(screen.getByTestId("layers-failed")).toHaveTextContent("Eine leere Karte heisst nicht «keine Gefahr».")
  })

  it("has only the base map and the federal surface water without KP Front", async () => {
    offer([])
    renderWithIntl(<Harness eventId="alone" />)
    await open()
    expect(await screen.findByRole("switch", { name: /Oberflächenabfluss/ })).not.toBeChecked()
    expect(screen.getAllByRole("switch")).toHaveLength(1)
    await userEvent.click(screen.getByRole("button", { name: "Luftbild" }))
    expect(screen.getByRole("button", { name: "Luftbild" })).toHaveAttribute("aria-pressed", "true")
  })

  it("offers nothing that needs the internet on KP Rück Offline", async () => {
    vi.spyOn(apiClient, "getDeployment").mockResolvedValue({ role: "standby", label: "Offline", blocked_domains: [] })
    offer([PIPES, FLOOD], false)
    renderWithIntl(<Harness eventId="standby" />)
    await open()
    expect(await screen.findByRole("switch", { name: "Wasserleitungen" })).toBeVisible()
    expect(screen.getAllByRole("switch")).toHaveLength(1)
    expect(screen.getByText(/letzte Kopie/)).toBeVisible()
  })

  it("says in a storm which hazard maps KP Rück Offline lacks, until «Alle Ebenen aus»", async () => {
    vi.spyOn(apiClient, "getDeployment").mockResolvedValue({ role: "standby", label: "Offline", blocked_domains: [] })
    offer([FLOOD], false)
    renderWithIntl(<Harness eventId="standby-storm" storm />)
    await waitFor(() => expect(screen.getByTestId("layers-failed")).toHaveTextContent("Nicht verfügbar: Hochwasser, Oberflächenabfluss"))
    expect(screen.getByTestId("layers-failed")).toHaveTextContent("Eine leere Karte heisst nicht «keine Gefahr».")
    await open()
    await userEvent.click(screen.getByRole("button", { name: "Alle Ebenen aus" }))
    expect(screen.queryByTestId("layers-failed")).toBeNull()
  })

  it("says in a storm that the flood areas are missing while KP Front gives no list – not where there is no KP Front", async () => {
    offer([], false, false, true)
    const view = renderWithIntl(<Harness eventId="no-list" storm />)
    await waitFor(() => expect(screen.getByTestId("layers-failed")).toHaveTextContent(/^Nicht verfügbar: Hochwasser\s*Eine/))
    view.unmount()
    offer([])
    renderWithIntl(<Harness eventId="no-front" storm />)
    await open()
    expect(await screen.findByRole("switch", { name: /Oberflächenabfluss/ })).toBeVisible()
    expect(screen.queryByTestId("layers-failed")).toBeNull()
  })
})
