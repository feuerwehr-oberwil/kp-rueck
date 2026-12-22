import { describe, expect, it } from "vitest"

import type { ApiJournalEntry } from "@/lib/api/types"
import { buildTimeline, hourTicks } from "./journal-timeline"

let seq = 0
const T = (h: number, m = 0) => Date.UTC(2026, 11, 4, h, m)
function row(incident: string, at: number, over: Partial<ApiJournalEntry>): ApiJournalEntry {
  seq += 1
  return {
    id: `r${seq}`,
    seq,
    event_id: "e1",
    incident_id: incident,
    incident_title: `Einsatz ${incident}`,
    incident_deleted: false,
    kind: "status",
    category: "status",
    text: null,
    data: null,
    occurred_at: new Date(at).toISOString(),
    created_at: new Date(at).toISOString(),
    author_name: null,
    corrects_id: null,
    due_at: null,
    resolves_id: null,
    ...over,
  }
}
const created = (incident: string, at: number) => row(incident, at, { kind: "incident", data: { action: "created" } })
const status = (incident: string, at: number, from: string, to: string) =>
  row(incident, at, { data: { from_status: from, to_status: to } })

describe("buildTimeline", () => {
  it("keeps a row stamped after `now` on the axis", () => {
    // the drawer's clock ticks every 30 s: a status row can be younger than its `now`
    const { rows, to } = buildTimeline([created("a", T(8)), status("a", T(8, 1) + 20_000, "incoming", "reko")], T(8, 1))
    expect(Math.max(...rows[0].segments.map((s) => s.to))).toBeLessThanOrEqual(to)
  })

  it("draws each status from its row to the next, the last one running until now", () => {
    const { rows, statusRows } = buildTimeline(
      [created("a", T(8)), status("a", T(8, 10), "incoming", "reko"), status("a", T(8, 40), "reko", "active")],
      T(9),
    )
    expect(statusRows).toBe(2)
    expect(rows[0].segments).toEqual([
      { state: "incoming", from: T(8), to: T(8, 10), running: false },
      { state: "reko", from: T(8, 10), to: T(8, 40), running: false },
      { state: "active", from: T(8, 40), to: T(9), running: true },
    ])
  })

  it("hatches the stretch where a change has no row, and never guesses its time", () => {
    // created as «Eingegangen», next row is «Im Einsatz → Abgeschlossen»: two changes are missing
    const { rows } = buildTimeline([created("17", T(7)), status("17", T(9), "active", "complete")], T(10))
    expect(rows[0].segments).toEqual([{ state: "unknown", from: T(7), to: T(9), running: false }])
    expect(rows[0].completedAt).toBe(T(9))
  })

  it("hatches the running stretch when the board moved on without a status row", () => {
    // a crew took its own report over: «Disponiert / Anfahrt» on the board, no row for it
    const { rows } = buildTimeline([created("a", T(8))], T(9), new Map([["a", "enroute"]]))
    expect(rows[0].segments).toEqual([{ state: "unknown", from: T(8), to: T(9), running: true }])
  })

  it("does not confirm a field-made card's first status at a delete", () => {
    // the crew took it over (board: «Anfahrt», no row), then it was deleted as a duplicate
    const fromField = row("f", T(8), { kind: "incident", data: { action: "created", source: "feld" } })
    const deleted = row("f", T(8, 30), { kind: "incident", data: { action: "deleted" } })
    const { rows } = buildTimeline([fromField, deleted], T(9))
    expect(rows[0].segments).toEqual([{ state: "unknown", from: T(8), to: T(8, 30), running: false }])
  })

  it("orders the Einsätze by when they appear and stops a deleted one", () => {
    const { rows } = buildTimeline(
      [
        created("late", T(9)),
        created("early", T(7)),
        row("early", T(8), { kind: "incident", data: { action: "deleted" } }),
      ],
      T(10),
    )
    expect(rows.map((r) => r.incidentId)).toEqual(["early", "late"])
    expect(rows[0].segments).toEqual([{ state: "incoming", from: T(7), to: T(8), running: false }])
  })
})

describe("hourTicks", () => {
  it("puts a tick on every full hour inside a short span", () => {
    const ticks = hourTicks(new Date(2026, 11, 4, 6, 40).getTime(), new Date(2026, 11, 4, 10, 30).getTime())
    expect(ticks.map((t) => new Date(t).getHours())).toEqual([7, 8, 9, 10])
  })

  it("steps whole days on a long Ereignis, still at most ~8 ticks", () => {
    const ticks = hourTicks(new Date(2026, 10, 1, 9).getTime(), new Date(2026, 11, 1, 9).getTime())
    expect(ticks.length).toBeLessThanOrEqual(8)
    expect(ticks.every((t) => new Date(t).getHours() === 0)).toBe(true)
  })
})
