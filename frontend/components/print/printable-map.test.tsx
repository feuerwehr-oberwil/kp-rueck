import { act, cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const fixture = vi.hoisted(() => ({ onLoad: undefined as undefined | ((map: unknown) => void), groundLoaded: false }))
vi.mock("@/components/map/base-map", () => ({
  BaseMap: ({ onLoad }: { onLoad: (map: unknown) => void }) => {
    fixture.onLoad = onLoad
    return null
  },
}))
vi.mock("@/lib/map-layers/ground", () => ({ isGroundLoaded: () => fixture.groundLoaded }))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string, values?: { names?: string }) => [key, values?.names].filter(Boolean).join(" "), useLocale: () => "de" }))
vi.mock("@/lib/map-view", () => ({ fitTo: vi.fn() }))
vi.mock("@/components/map/map-layers", () => ({ LayerAnchor: () => null, MapLayers: () => null }))
vi.mock("@/components/map/surface-water", () => ({ SurfaceWaterLayer: () => null }))
vi.mock("@/lib/contexts/event-context", () => ({ useEvent: () => ({ selectedEvent: null }) }))
const layers = vi.hoisted((): { status: Map<string, string>; names: Record<string, string>; pending: boolean } => ({ status: new Map(), names: {}, pending: false }))
const SEWER = { id: "sewer", label: "Schmutzwasser", kind: "line", symbol: null, updated_at: null }
const MANHOLES = { ...SEWER, id: "manholes", label: "Schächte", kind: "point" }
vi.mock("@/lib/hooks/use-map-layers", () => ({
  useMapLayers: () => ({
    layers: [SEWER, MANHOLES], on: new Set(layers.status.keys()), data: new Map(), status: layers.status, names: layers.names, pending: layers.pending,
    photo: false, surfaceWater: false, started: true, reportTiles: () => {},
  }),
}))
import PrintableMap from "./printable-map"
import { makeOperation } from "@/test-utils/operation-fixtures"

const operation = makeOperation({
  id: "synthetic", coordinates: [47, 8], priority: "medium", location: "Synthetic",
  incidentType: "elementarereignis", status: "incoming",
})

function mount() {
  const onReady = vi.fn()
  const onError = vi.fn()
  const onLoading = vi.fn()
  const result = render(<PrintableMap operations={[operation]} numbering={new Map()} onReady={onReady} onError={onError} onLoading={onLoading} />)
  let idle: (() => void) | undefined
  const map = {
    off: vi.fn(),
    triggerRepaint: vi.fn(),
    getSource: () => undefined,
    on: vi.fn((event: string, callback: () => void) => { if (event === "idle") idle = callback }),
  }
  return { ...result, onReady, onError, onLoading, map, load: () => act(() => fixture.onLoad?.(map)), idle: () => act(() => idle?.()) }
}

beforeEach(() => {
  vi.useFakeTimers()
  layers.status = new Map()
  layers.pending = false
  fixture.groundLoaded = false
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe("print map readiness", () => {
  it("reports a stalled initial load after 20 seconds without allowing print", () => {
    const { onReady, onError } = mount()
    act(() => vi.advanceTimersByTime(19_999))
    expect(onError).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(onError).toHaveBeenCalledOnce()
    expect(onReady).not.toHaveBeenCalled()
    expect(screen.getByTestId("printable-map")).toHaveAttribute("data-map-ready", "false")
  })

  it("allows a genuine idle event to recover after the deadline", () => {
    const view = mount()
    view.load()
    act(() => vi.advanceTimersByTime(20_000))
    expect(view.onError).toHaveBeenCalledOnce()
    expect(view.onReady).not.toHaveBeenCalled()
    view.idle()
    expect(view.onReady).toHaveBeenCalledOnce()
    expect(screen.getByTestId("printable-map")).toHaveAttribute("data-map-ready", "true")
  })

  it("waits for a layer that is still loading, and names one that failed", () => {
    layers.status = new Map([["sewer", "loading"]])
    const view = mount()
    view.load()
    view.idle()
    expect(view.onReady).not.toHaveBeenCalled()
    layers.status = new Map([["sewer", "failed"]])
    view.rerender(<PrintableMap operations={[operation]} numbering={new Map()} onReady={view.onReady} onError={view.onError} onLoading={view.onLoading} />)
    expect(view.map.triggerRepaint).toHaveBeenCalled()
    view.idle()
    expect(view.onReady).toHaveBeenCalledOnce()
    expect(screen.getByTestId("print-map-layers")).toHaveTextContent("failed")
  })

  it("names a layer that is on and not in the list", () => {
    layers.status = new Map([["flood", "failed"]])
    layers.names = { flood: "Hochwasser" }
    mount()
    expect(screen.getByTestId("print-map-layers")).toHaveTextContent("failed Hochwasser emptyMeansNothing")
  })

  it("says that the sheet is too small for manholes instead of listing them", () => {
    layers.status = new Map([["manholes", "ready"]])
    mount()
    expect(screen.getByTestId("print-map-layers")).toHaveTextContent(/^tooSmall Schächte$/)
  })

  it("waits for the list of layers", () => {
    layers.pending = true
    const view = mount()
    view.load()
    view.idle()
    expect(view.onReady).not.toHaveBeenCalled()
    layers.pending = false
    view.rerender(<PrintableMap operations={[operation]} numbering={new Map()} onReady={view.onReady} onError={view.onError} onLoading={view.onLoading} />)
    view.idle()
    expect(view.onReady).toHaveBeenCalledOnce()
  })

  it("prints without a layer that never comes, and names it", () => {
    layers.status = new Map([["sewer", "loading"]])
    fixture.groundLoaded = true
    const view = mount()
    view.load()
    act(() => vi.advanceTimersByTime(20_000))
    expect(view.onReady).toHaveBeenCalledOnce()
    expect(view.onError).not.toHaveBeenCalled()
    expect(screen.getByTestId("print-map-layers")).toHaveTextContent("failed Schmutzwasser emptyMeansNothing")
  })

  it("gives all layers one deadline together", () => {
    layers.status = new Map([["sewer", "loading"]])
    layers.pending = true
    fixture.groundLoaded = true
    const view = mount()
    view.load()
    act(() => vi.advanceTimersByTime(15_000))
    layers.pending = false
    view.rerender(<PrintableMap operations={[operation]} numbering={new Map()} onReady={view.onReady} onError={view.onError} onLoading={view.onLoading} />)
    act(() => vi.advanceTimersByTime(5_000))
    expect(view.onReady).toHaveBeenCalledOnce()
  })

  it("cancels the deadline when the map becomes idle in time", () => {
    const view = mount()
    view.load()
    view.idle()
    act(() => vi.advanceTimersByTime(20_000))
    expect(view.onReady).toHaveBeenCalledOnce()
    expect(view.onError).not.toHaveBeenCalled()
  })

  it("holds print again when a recovered map instance loads", () => {
    const view = mount()
    view.load()
    view.idle()
    view.onReady.mockClear()
    view.load()
    expect(screen.getByTestId("printable-map")).toHaveAttribute("data-map-ready", "false")
    act(() => vi.advanceTimersByTime(20_000))
    expect(view.onError).toHaveBeenCalledOnce()
    expect(view.onReady).not.toHaveBeenCalled()
    view.idle()
    expect(view.onReady).toHaveBeenCalledOnce()
  })

  it("holds print again when the fitted incident coordinates change", () => {
    const view = mount()
    view.load()
    view.idle()
    view.onReady.mockClear()
    view.rerender(<PrintableMap operations={[{ ...operation, coordinates: [48, 9] }]} numbering={new Map()} onReady={view.onReady} onError={view.onError} onLoading={view.onLoading} />)
    expect(screen.getByTestId("printable-map")).toHaveAttribute("data-map-ready", "false")
    act(() => vi.advanceTimersByTime(20_000))
    expect(view.onError).toHaveBeenCalledOnce()
    expect(view.onReady).not.toHaveBeenCalled()
    view.idle()
    expect(view.onReady).toHaveBeenCalledOnce()
  })

  it("does not postpone the deadline for equivalent data from a poll", () => {
    const view = mount()
    view.load()
    act(() => vi.advanceTimersByTime(15_000))
    view.rerender(<PrintableMap operations={[{ ...operation }]} numbering={new Map()} onReady={view.onReady} onError={view.onError} onLoading={view.onLoading} />)
    act(() => vi.advanceTimersByTime(5_000))
    expect(view.onError).toHaveBeenCalledOnce()
    view.idle()
    view.onLoading.mockClear()
    view.rerender(<PrintableMap operations={[{ ...operation }]} numbering={new Map()} onReady={view.onReady} onError={view.onError} onLoading={view.onLoading} />)
    expect(view.onLoading).not.toHaveBeenCalled()
    expect(screen.getByTestId("printable-map")).toHaveAttribute("data-map-ready", "true")
  })

  it("removes map listeners and its deadline when unmounted", () => {
    const view = mount()
    view.load()
    view.unmount()
    act(() => vi.advanceTimersByTime(20_000))
    expect(view.map.off).toHaveBeenCalledWith("resize", expect.any(Function))
    expect(view.map.off).toHaveBeenCalledWith("idle", expect.any(Function))
    expect(view.onError).not.toHaveBeenCalled()
  })
})
