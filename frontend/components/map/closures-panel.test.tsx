/**
 * The Sperrungen editor (block 31 B, owner pick 05.12.2026): the third /map rail mode. Its rows,
 * the dashed «Sperrung hinzufügen» row that waits for the click on the map, and the text field
 * that names the picked point.
 */

import { describe, expect, it, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import type { ComponentProps } from "react"
import de from "@/messages/de.json"
import type { ApiClosure } from "@/lib/api/types"
import { formatTime } from "@/lib/format-time"
import { ClosuresPanel } from "./closures-panel"

const tree: ApiClosure = {
  id: "c1",
  event_id: "e1",
  latitude: 47.5162,
  longitude: 7.5576,
  text: "Hauptstrasse gesperrt – Baum",
  created_at: "2026-07-11T16:48:00Z",
}

function renderPanel(props: Partial<ComponentProps<typeof ClosuresPanel>> = {}) {
  const all = {
    closures: [tree],
    status: "loaded" as ComponentProps<typeof ClosuresPanel>["status"],
    onReload: vi.fn(),
    selectedId: null,
    onSelect: vi.fn(),
    draft: { kind: "idle" } as const,
    onDraftChange: vi.fn(),
    canEdit: true,
    onCreate: vi.fn(async () => {}),
    onRename: vi.fn(async () => {}),
    onRemove: vi.fn(async () => {}),
    onExit: vi.fn(),
    ...props,
  }
  const ui = (next: typeof all) => (
    <NextIntlClientProvider locale="de" messages={de} timeZone="Europe/Zurich">
      <ClosuresPanel {...next} />
    </NextIntlClientProvider>
  )
  const { unmount, rerender } = render(ui(all))
  return { ...all, unmount, rerender: (next: Partial<typeof all>) => rerender(ui({ ...all, ...next })) }
}

describe("ClosuresPanel", () => {
  it("says «Noch keine Sperrung» only after an answer, and offers another try after a failure", async () => {
    const { rerender, onReload } = renderPanel({ closures: [], status: "loading" })
    expect(screen.queryByText(/Noch keine Sperrung/)).toBeNull()

    rerender({ status: "failed" })
    expect(screen.getByText(/Sperrungen nicht geladen/)).toBeInTheDocument()
    expect(screen.queryByText(/Noch keine Sperrung/)).toBeNull()
    await userEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }))
    expect(onReload).toHaveBeenCalledTimes(1)

    rerender({ status: "loaded" })
    expect(screen.getByText(/Noch keine Sperrung/)).toBeInTheDocument()
  })

  it("lists a Sperrung with its time; the selected one offers its actions to an editor only", () => {
    renderPanel({ selectedId: "c1" })
    expect(screen.getByText("1 Sperrung")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /^Hauptstrasse gesperrt – Baum/ })).toHaveTextContent(`gesetzt ${formatTime(tree.created_at)}`)
    expect(screen.getByRole("button", { name: "Text ändern" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Entfernen" })).toBeInTheDocument()
  })

  it("reads only without the right to edit: no actions, no add row", () => {
    renderPanel({ selectedId: "c1", canEdit: false })
    expect(screen.queryByRole("button", { name: "Text ändern" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Sperrung hinzufügen/ })).not.toBeInTheDocument()
  })

  it("the add row waits for the map while pressed, and Esc leaves that step", async () => {
    const user = userEvent.setup()
    const idle = renderPanel()
    await user.click(screen.getByRole("button", { name: /Sperrung hinzufügen/ }))
    expect(idle.onDraftChange).toHaveBeenCalledWith({ kind: "placing" })

    idle.unmount()
    const placing = renderPanel({ draft: { kind: "placing" } })
    const add = screen.getByRole("button", { name: /^Sperrung hinzufügen/ })
    expect(add).toHaveTextContent("Ort auf der Karte anklicken")
    expect(add).toHaveAttribute("aria-pressed", "true")
    add.focus()
    await user.keyboard("{Escape}")
    expect(placing.onDraftChange).toHaveBeenCalledWith({ kind: "idle" })
  })

  it("names the picked point: an empty text is said, a text is saved at that point", async () => {
    const user = userEvent.setup()
    const all = renderPanel({ draft: { kind: "naming", latitude: 47.51, longitude: 7.56 } })
    await user.click(screen.getByRole("button", { name: "Speichern" }))
    expect(screen.getByText("Ein kurzer Text fehlt noch.")).toBeInTheDocument()
    expect(all.onCreate).not.toHaveBeenCalled()

    await user.type(screen.getByRole("textbox"), "Unterführung überflutet{Enter}")
    expect(all.onCreate).toHaveBeenCalledWith({ latitude: 47.51, longitude: 7.56 }, "Unterführung überflutet")
    expect(all.onDraftChange).toHaveBeenCalledWith({ kind: "idle" })
  })

  it("Esc cancels the text from a button too, not only from the field", async () => {
    const user = userEvent.setup()
    const all = renderPanel({ draft: { kind: "naming", latitude: 47.51, longitude: 7.56 } })
    screen.getByRole("button", { name: "Speichern" }).focus()
    await user.keyboard("{Escape}")
    expect(all.onDraftChange).toHaveBeenCalledWith({ kind: "idle" })
  })

  it("a rename closes when another Sperrung is picked", async () => {
    const user = userEvent.setup()
    const other: ApiClosure = { ...tree, id: "c2", text: "Unterführung überflutet" }
    const all = renderPanel({ closures: [tree, other], selectedId: "c1" })
    await user.click(screen.getByRole("button", { name: "Text ändern" }))
    expect(screen.getByRole("textbox")).toHaveValue(tree.text)
    all.rerender({ selectedId: "c2" })
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument()
  })

  it("a slow rename does not close the one opened after it", async () => {
    const user = userEvent.setup()
    const other: ApiClosure = { ...tree, id: "c2", text: "Unterführung überflutet" }
    let finish = () => {}
    const onRename = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    const all = renderPanel({ closures: [tree, other], selectedId: "c1", onRename })
    await user.click(screen.getByRole("button", { name: "Text ändern" }))
    await user.type(screen.getByRole("textbox"), " (umgefallen){Enter}")
    all.rerender({ selectedId: "c2", onRename })
    await user.click(screen.getByRole("button", { name: "Text ändern" }))
    await act(async () => finish())
    expect(screen.getByRole("textbox")).toHaveValue(other.text)
  })
})

