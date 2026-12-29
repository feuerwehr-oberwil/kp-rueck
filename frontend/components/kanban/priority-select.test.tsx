import { describe, expect, it, vi } from "vitest"
import { screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { PriorityRadio, PrioritySelect } from "@/components/kanban/priority-select"
import { renderWithIntl } from "@/test-utils/render-with-intl"

describe("PrioritySelect", () => {
  it("draws the priority mark before the word, closed and open, and reports the picked priority", async () => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    renderWithIntl(<PrioritySelect value="low" onValueChange={onValueChange} />)

    const trigger = screen.getByRole("combobox")
    expect(trigger).toHaveTextContent("Niedrig")
    expect(trigger.querySelector("[data-slot=priority-glyph]")).not.toBeNull()

    await user.click(trigger)
    const options = await screen.findAllByRole("option")
    expect(options.map((o) => o.textContent)).toEqual(["Niedrig", "Mittel", "Hoch"])
    for (const option of options) expect(option.querySelector("[data-slot=priority-glyph]")).not.toBeNull()

    await user.click(screen.getByRole("option", { name: "Hoch" }))
    expect(onValueChange).toHaveBeenCalledWith("high")
  })
})

describe("PriorityRadio", () => {
  it("is one radio group, Hoch first, that the arrow keys walk", async () => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    renderWithIntl(<PriorityRadio value="low" onValueChange={onValueChange} label="Priorität" />)

    expect(screen.getByRole("radiogroup", { name: "Priorität" })).toBeInTheDocument()
    expect(screen.getAllByRole("radio").map((r) => r.closest("label")?.textContent)).toEqual(["Hoch", "Mittel", "Niedrig"])
    expect(screen.getByRole("radio", { name: "Niedrig" })).toBeChecked()

    await user.tab()
    expect(screen.getByRole("radio", { name: "Niedrig" })).toHaveFocus()
    await user.keyboard("{ArrowUp}")
    expect(onValueChange).toHaveBeenCalledWith("medium")
  })
})
