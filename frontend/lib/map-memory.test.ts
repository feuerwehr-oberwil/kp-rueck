import { describe, expect, it } from "vitest"
import { keepsMapView, mapHrefKeepingView, readMapCamera, readMapSession, writeMapCamera, writeMapSession } from "./map-memory"

const camera = (zoom: number) => ({ longitude: 7.55, latitude: 47.51, zoom })

describe("the map's remembered camera", () => {
  it("keeps one view per Ereignis", () => {
    writeMapCamera("sturm", camera(16))
    writeMapCamera("uebung", camera(12))
    expect(readMapCamera("sturm")).toEqual(camera(16))
    expect(readMapCamera("uebung")).toEqual(camera(12))
    expect(readMapCamera("first-visit")).toBeNull()
  })

  it("lets the oldest Ereignisse go, never the one just written", () => {
    for (let n = 0; n < 25; n++) writeMapCamera(`event-${n}`, camera(n))
    writeMapCamera("event-10", camera(99))
    expect(readMapCamera("event-4")).toBeNull()
    expect(readMapCamera("event-10")).toEqual(camera(99))
    expect(readMapCamera("event-24")).toEqual(camera(24))
  })
})

describe("the map's session", () => {
  it("belongs to one Ereignis", () => {
    writeMapSession({ eventId: "sturm", editor: { kind: "reko", personId: "p1" }, searchQuery: "Haupt" })
    expect(readMapSession("sturm")).toMatchObject({ editor: { kind: "reko", personId: "p1" }, searchQuery: "Haupt" })
    expect(readMapSession("uebung")).toBeNull()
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
