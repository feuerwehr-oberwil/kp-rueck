import { describe, expect, it } from "vitest"
import { mergeScopes, partsOfPush, type BoardPart, type BoardScope } from "./board-parts"

const known = new Set(["i-1"])
const parts = (scope: BoardScope) => (scope === "all" ? scope : [...scope].sort())
const of = (...names: BoardPart[]) => new Set(names)

describe("partsOfPush", () => {
  it.each([
    ["incident_update", { action: "update", data: { id: "i-1" } }, ["cards"]],
    ["incident_update", { action: "reorder", data: { event_id: "e", ordered_ids: [] } }, ["cards"]],
    // New, restored or unmerged: a Reko may come with it.
    ["incident_update", { action: "update", data: { id: "i-2" } }, ["cards", "reko"]],
    ["assignment_update", { action: "create", data: { id: "a" } }, ["cards"]],
    ["personnel_update", { action: "checkin", data: { id: "p" } }, ["cards"]],
    ["vehicle_update", { action: "update", data: { id: "v" } }, ["cards"]],
    ["group_update", { action: "delete", data: { id: "g" } }, ["cards"]],
    ["special_function_update", { action: "assign", data: { event_id: "e" } }, ["cards"]],
    ["assignments_transferred", undefined, ["cards"]],
    ["reko_update", { action: "submit", data: { incident_id: "i-1" } }, ["reko"]],
    ["material_update", { action: "update", data: { group_id: "m" } }, ["material"]],
    ["material_update", { action: "delete", data: { id: "m" } }, ["cards", "material"]],
    ["settings_update", { action: "update", data: { key: "home_city" } }, "all"],
    // A standby box's mirror moved: it names no row, so any list may differ.
    ["incident_update", { action: "refresh", data: {} }, "all"],
    ["personnel_update", { action: "refresh", data: {} }, "all"],
  ] as const)("%s %j → %j", (push, payload, expected) => {
    expect(parts(partsOfPush(push, payload, known))).toEqual(expected)
  })
})

it("mergeScopes: «all» wins, parts add up", () => {
  expect(parts(mergeScopes(of("cards"), of("reko")))).toEqual(["cards", "reko"])
  expect(mergeScopes(of("cards"), "all")).toBe("all")
})
