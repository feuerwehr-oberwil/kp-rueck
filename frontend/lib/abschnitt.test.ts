import { describe, expect, it } from "vitest"
import { abschnittCounts, abschnittSuggestions, matchesAbschnitt, parseAbschnitte, WITHOUT_ABSCHNITT } from "./abschnitt"

const ops = [
  { abschnitt: "Süd", status: "active" },
  { abschnitt: "Nord", status: "incoming" },
  { abschnitt: null, status: "reko" },
  { abschnitt: "Dorf", status: "active" },
  { abschnitt: "Nord", status: "active" },
] as const

describe("Abschnitte on the board", () => {
  it("counts each label in German order and the Einsätze without one", () => {
    expect(abschnittCounts(ops)).toEqual({
      labels: [{ label: "Dorf", count: 1 }, { label: "Nord", count: 2 }, { label: "Süd", count: 1 }],
      without: 1,
      incomingWithout: 0,
    })
  })

  it("filters by one label, by «ohne», or not at all", () => {
    expect(ops.filter((op) => matchesAbschnitt(op, "Nord"))).toHaveLength(2)
    expect(ops.filter((op) => matchesAbschnitt(op, WITHOUT_ABSCHNITT))).toEqual([{ abschnitt: null, status: "reko" }])
    expect(ops.filter((op) => matchesAbschnitt(op, null))).toHaveLength(5)
  })

  it("shows a new Einsatz without Abschnitt under every label filter until somebody sorts it", () => {
    const fresh = { abschnitt: null, status: "incoming" } as const
    expect(matchesAbschnitt(fresh, "Nord")).toBe(true)
    expect(matchesAbschnitt(fresh, "Süd")).toBe(true)
    expect(matchesAbschnitt(fresh, WITHOUT_ABSCHNITT)).toBe(true)
    // past «Eingegangen» it belongs to «ohne Abschnitt» only
    expect(matchesAbschnitt({ abschnitt: null, status: "reko" }, "Nord")).toBe(false)
    expect(abschnittCounts([...ops, fresh]).incomingWithout).toBe(1)
  })

  it("reads the predefined list with commas or lines, and offers it before the Ereignis' own", () => {
    const predefined = parseAbschnitte(" Oberwil, Biel-Benken\n\nTherwil,Oberwil, ")
    expect(predefined).toEqual(["Oberwil", "Biel-Benken", "Therwil"])
    expect(parseAbschnitte(undefined)).toEqual([])
    expect(abschnittSuggestions(predefined, ["Nord", "Therwil"])).toEqual(["Oberwil", "Biel-Benken", "Therwil", "Nord"])
  })
})
