import { describe, expect, it, vi } from "vitest"
import { fireEvent, screen } from "@testing-library/react"
import { renderWithIntl } from "@/test-utils/render-with-intl"
import { makeOperation } from "@/test-utils/operation-fixtures"
import { AbschnittField } from "./abschnitt-field"

// What the field reads from the board: the Ereignis' Einsätze and the station settings.
const board = vi.hoisted(() => {
  const state: { operations: { abschnitt: string | null }[]; settings: Record<string, string> } = { operations: [], settings: {} }
  return state
})
vi.mock("@/lib/contexts/operations-context", () => ({
  useOperations: () => board,
}))

describe("AbschnittField", () => {
  it("saves the label as a whole on Enter, not per keystroke – trimmed, empty = none", () => {
    const onUpdate = vi.fn()
    const { rerender } = renderWithIntl(<AbschnittField operation={makeOperation()} canEdit onUpdate={onUpdate} />)
    const input = screen.getByLabelText("Abschnitt")

    fireEvent.change(input, { target: { value: "No" } })
    fireEvent.change(input, { target: { value: " Nord " } })
    expect(onUpdate).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: "Enter" })
    expect(onUpdate).toHaveBeenCalledWith({ abschnitt: "Nord" })

    rerender(<AbschnittField operation={makeOperation({ abschnitt: "Nord" })} canEdit onUpdate={onUpdate} />)
    fireEvent.change(input, { target: { value: "" } })
    fireEvent.blur(input)
    expect(onUpdate).toHaveBeenLastCalledWith({ abschnitt: null })
  })

  it("keeps what the operator is typing when another board saves a label meanwhile", () => {
    const onUpdate = vi.fn()
    const { rerender } = renderWithIntl(<AbschnittField operation={makeOperation()} canEdit onUpdate={onUpdate} />)
    const input = screen.getByLabelText("Abschnitt")
    fireEvent.change(input, { target: { value: "Dorf" } })
    rerender(<AbschnittField operation={makeOperation({ abschnitt: "Süd" })} canEdit onUpdate={onUpdate} />)
    expect(input).toHaveValue("Dorf")
    fireEvent.keyDown(input, { key: "Escape" })
    expect(input).toHaveValue("Süd")
  })

  it("offers the predefined Abschnitte first, then the Ereignis' own", () => {
    board.settings = { abschnitte: "Oberwil, Biel-Benken" }
    board.operations = [{ abschnitt: "Nord" }, { abschnitt: "Oberwil" }]
    const { container } = renderWithIntl(<AbschnittField operation={makeOperation()} canEdit onUpdate={vi.fn()} />)
    const offered = [...container.querySelectorAll("datalist option")].map((o) => o.getAttribute("value"))
    expect(offered).toEqual(["Oberwil", "Biel-Benken", "Nord"])
  })
})
