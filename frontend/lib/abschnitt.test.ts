import { describe, expect, it } from "vitest"
import { abschnittCounts, matchesAbschnitt, WITHOUT_ABSCHNITT } from "./abschnitt"

const ops = [{ abschnitt: "Süd" }, { abschnitt: "Nord" }, { abschnitt: null }, { abschnitt: "Dorf" }, { abschnitt: "Nord" }]

describe("Abschnitte on the board", () => {
  it("counts each label in German order and the Einsätze without one", () => {
    expect(abschnittCounts(ops)).toEqual({
      labels: [{ label: "Dorf", count: 1 }, { label: "Nord", count: 2 }, { label: "Süd", count: 1 }],
      without: 1,
    })
  })

  it("filters by one label, by «ohne», or not at all", () => {
    expect(ops.filter((op) => matchesAbschnitt(op, "Nord"))).toHaveLength(2)
    expect(ops.filter((op) => matchesAbschnitt(op, WITHOUT_ABSCHNITT))).toEqual([{ abschnitt: null }])
    expect(ops.filter((op) => matchesAbschnitt(op, null))).toHaveLength(5)
  })
})
