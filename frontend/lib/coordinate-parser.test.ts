import { describe, expect, it } from "vitest"

import { apiCoordinatesToTuple, checkRegion, coordinatesToApiFields } from "./coordinate-parser"

describe("incident coordinate conversion", () => {
  it("preserves located incidents", () => {
    expect(apiCoordinatesToTuple("47.5164", "7.5618")).toEqual([47.5164, 7.5618])
    expect(coordinatesToApiFields([47.5164, 7.5618])).toEqual({
      location_lat: "47.5164",
      location_lng: "7.5618",
    })
  })

  it("keeps missing or cleared coordinates nullable", () => {
    expect(apiCoordinatesToTuple(null, null)).toBeNull()
    expect(apiCoordinatesToTuple("47.5164", null)).toBeNull()
    expect(coordinatesToApiFields(null)).toEqual({
      location_lat: null,
      location_lng: null,
    })
    expect(coordinatesToApiFields(undefined)).toEqual({
      location_lat: null,
      location_lng: null,
    })
  })
})

// The warning used a fixed box around Basel-Landschaft: a station in St. Gallen was told that its
// own town lies «ausserhalb der Region Basel-Landschaft» (sweep UX.1).
describe("checkRegion", () => {
  const stGallen: [number, number] = [47.4245, 9.3767]

  it("measures from the station, wherever it is", () => {
    expect(checkRegion(47.43, 9.38, stGallen)).toBeNull()
    // Oberwil BL, inside the old Basel box.
    expect(checkRegion(47.5143, 7.5574, stGallen)).toEqual({ kind: "farFromStation", km: 137 })
  })

  it("does not warn across the border while the place is near the station", () => {
    // Hégenheim (F), three kilometres from a station in Allschwil.
    expect(checkRegion(47.5617, 7.5236, [47.5508, 7.5356])).toBeNull()
  })

  it("only asks «in Switzerland?» where the page has no station point", () => {
    expect(checkRegion(47.5143, 7.5574, null)).toBeNull()
    expect(checkRegion(52.52, 13.405, null)).toEqual({ kind: "outsideSwitzerland" })
  })
})
