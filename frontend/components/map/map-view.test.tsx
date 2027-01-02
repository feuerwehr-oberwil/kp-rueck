/** The Lagekarte's own chrome on the map: what counts as covering a pin, and that the count moves none of it. */

import { useEffect } from "react"
import type { Map as MlMap } from "maplibre-gl"
import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { MapLayers } from "@/lib/hooks/use-map-layers"
import { DEFAULT_MAP_VIEW_OPTIONS } from "@/lib/hooks/use-map-view-options"
import type { MapIncident } from "@/lib/map-incident"
import { renderWithIntl } from "@/test-utils/render-with-intl"

const PIN = { x: 300, y: 200 }
const handlers: Record<string, () => unknown> = {
  getContainer: () => ({ clientWidth: 1000, clientHeight: 500, getBoundingClientRect: () => new DOMRect(0, 0, 1000, 500) }),
  getCanvasContainer: () => document.createElement("div"),
  getCanvas: () => document.createElement("canvas"),
  getZoom: () => 14,
  project: () => PIN,
}
const map = new Proxy({}, { get: (_, name) => handlers[String(name)] ?? (() => undefined) }) as MlMap

vi.mock("./base-map", () => ({
  BaseMap: function FakeBaseMap({ onLoad }: { onLoad: (map: MlMap) => void }) {
    useEffect(() => onLoad(map), [onLoad])
    return null
  },
}))
vi.mock("./weather-radar-controls", async (original) => ({ ...(await original<object>()), WeatherRadarControls: () => null }))
vi.mock("@/lib/contexts/operations-context", () => ({
  useIncidents: () => ({ incidents: [] }),
  useOperations: () => ({ settings: {}, vehicles: [], isLoaded: true }),
}))
vi.mock("@/lib/hooks/use-weather", () => ({ useWeather: () => ({ weather: null, now: 0 }) }))
vi.mock("@/components/gps-sim-banner", () => ({ GpsSimBanner: () => null }))
vi.mock("next/navigation", () => ({ usePathname: () => "/map" }))

import MapView from "./map-view"

const incident = { id: "one", title: "Keller", location_lat: 47.5, location_lng: 7.5, status: "incoming", priority: "low", type: "brandbekaempfung", assigned_vehicles: [] } as unknown as MapIncident
const layers = { layers: [], on: new Set(), status: new Map(), data: new Map(), surfaceWater: false, photo: false, started: true } as unknown as MapLayers
const menu = { options: DEFAULT_MAP_VIEW_OPTIONS, changeView: () => {}, gpsAvailable: false, weatherAvailable: false, closureCount: 0, statusGroupCounts: null, colorLegend: [] }
const tools = { layers, menu, place: null, onPlaceChange: () => {} }
const show = (floating?: { top: string }) =>
  renderWithIntl(<MapView incidentsOverride={[incident]} vehiclesOverride={[]} positionsOverride={[]} tools={tools} floating={floating} />)

/** The box that covers the pin is the one that holds `over`; everything else has no size. */
let over: string
beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const holds = this.matches(over) || (this.matches("[class~=z-map-control]") && this.querySelector(over) !== null)
    return holds ? new DOMRect(PIN.x - 20, PIN.y - 20, 40, 40) : new DOMRect(0, 0, 0, 0)
  })
})
afterEach(() => vi.restoreAllMocks())

it.each([
  ["the phone's «Ebenen»", "[data-testid=map-layers-button]", { top: "Suche" }],
  ["the phone's «Messen»", "[aria-label='Messen']", { top: "Suche" }],
  ["«Messen» on the desk", "[aria-label='Messen']", undefined],
])("counts a pin under %s as out of view", async (_, button, floating) => {
  over = button
  show(floating)
  expect(await screen.findByTestId("outside-chip")).toHaveTextContent("1 Einsatz ausserhalb")
})

it("counts a pin under the open «Ebenen» list, and no more once it is closed", async () => {
  over = "[role=dialog]"
  show()
  expect(screen.queryByTestId("outside-chip")).toBeNull()
  await userEvent.click(screen.getByTestId("map-layers-button"))
  expect(await screen.findByTestId("outside-chip")).toHaveTextContent("1 Einsatz ausserhalb")
  await userEvent.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByTestId("outside-chip")).toBeNull())
})

it("shows the count outside the chip row, whose boxes are measured for it", async () => {
  over = "nothing"
  vi.spyOn(handlers, "project").mockReturnValue({ x: -50, y: 200 })
  const { container } = show()
  const chip = await screen.findByTestId("outside-chip")
  expect(container.querySelector("[data-map-top-row]")).not.toContainElement(chip)
  expect(chip).toHaveClass("absolute")
})
