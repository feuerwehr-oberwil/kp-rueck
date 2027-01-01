import { beforeEach, describe, expect, it } from "vitest"
import { keepsMapView, mapHrefKeepingView, readMapCamera, readMapSession, writeMapCamera, writeMapSession } from "./map-memory"

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

const camera = (zoom: number) => ({ longitude: 7.55, latitude: 47.51, zoom })

describe("the map's remembered camera", () => {
  it("keeps one view per Ereignis", () => {
    writeMapCamera("sturm", camera(16))
    writeMapCamera("uebung", camera(12))
    expect(readMapCamera("sturm")).toEqual(camera(16))
    expect(readMapCamera("uebung")).toEqual(camera(12))
    expect(readMapCamera("first-visit")).toBeNull()
  })

  it("drops a view MapLibre would refuse, and keeps the others", () => {
    localStorage.setItem("kp-map-camera", JSON.stringify({ broken: { longitude: 7.55, latitude: 91, zoom: 12 }, sturm: camera(16) }))
    expect(readMapCamera("broken")).toBeNull()
    expect(readMapCamera("sturm")).toEqual(camera(16))
  })

  it("lets the oldest Ereignisse go, never the one just written", () => {
    for (let n = 0; n < 25; n++) writeMapCamera(`event-${n}`, camera(n % 20))
    writeMapCamera("event-10", camera(9.5))
    expect(readMapCamera("event-4")).toBeNull()
    expect(readMapCamera("event-10")).toEqual(camera(9.5))
    expect(readMapCamera("event-24")).toEqual(camera(4))
  })
})

describe("the map's session", () => {
  it("keeps one per Ereignis", () => {
    writeMapSession("sturm", { editor: { kind: "reko", personId: "p1" }, searchQuery: "Haupt" })
    expect(readMapSession("uebung")).toBeNull()
    writeMapSession("uebung", { editor: null, searchQuery: "Bach" })
    expect(readMapSession("sturm")).toEqual({ editor: { kind: "reko", personId: "p1" }, searchQuery: "Haupt" })
    expect(readMapSession("uebung")).toEqual({ editor: null, searchQuery: "Bach" })
  })
})

describe("mapHrefKeepingView", () => {
  it("marks the header link, so the map tells it from «auf Karte» on one Einsatz", () => {
    const href = mapHrefKeepingView("inc&7")
    expect(href).toBe("/map?highlight=inc%267&view=keep")
    expect(keepsMapView(new URL(href, "http://kp").searchParams)).toBe(true)
    expect(keepsMapView(new URLSearchParams("highlight=inc-7"))).toBe(false)
    expect(mapHrefKeepingView(null)).toBe("/map")
  })
})
