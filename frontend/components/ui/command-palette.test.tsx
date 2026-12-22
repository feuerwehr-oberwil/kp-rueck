import { act, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { CommandPaletteHandlers } from "@/lib/contexts/command-palette-context"
import type { DispatchVocabulary } from "@/lib/command-dispatch"
import { renderWithIntl } from "@/test-utils/render-with-intl"

let handlers: CommandPaletteHandlers = {}

vi.mock("@/lib/contexts/command-palette-context", () => ({
  useCommandPaletteHandlers: () => handlers,
}))
vi.mock("@/lib/contexts/groups-context", () => ({
  useGroups: () => ({ groups: [] }),
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

import { openCommandPalette } from "@/lib/app-events"
import { useCommandPaletteOpen } from "@/lib/hooks/use-command-palette-open"
import { CommandPalette } from "./command-palette"

/** As the shell mounts it. */
const Palette = () => <CommandPalette {...useCommandPaletteOpen()} />

const vocabulary: DispatchVocabulary = {
  incidents: [
    { id: "inc-14", number: 14, label: "Bachweg 3", status: "incoming", priority: "medium" },
    { id: "inc-20", number: 20, label: "Hilfikerstrasse 2", status: "incoming", priority: "low" },
  ],
  persons: [
    { id: "p-muster", name: "Muster Peter", detail: "Maschinist" },
    { id: "p-meier-hans", name: "Meier Hans", detail: "Gruppenführer", incidentIds: ["inc-14"] },
    { id: "p-meier-anna", name: "Meier Anna", detail: "AdF" },
  ],
  vehicles: [{ id: "v-tlf", name: "TLF", type: "TLF" }],
  materials: [],
}

function setup(extra: Partial<CommandPaletteHandlers> = {}) {
  const onDispatch = vi.fn()
  const onDispatchJump = vi.fn()
  const onOpenIncident = vi.fn()
  handlers = {
    getDispatchVocabulary: () => vocabulary,
    onDispatch,
    onDispatchJump,
    onOpenIncident,
    ...extra,
  }
  renderWithIntl(<Palette />)
  act(() => openCommandPalette())
  return { onDispatch, onDispatchJump, onOpenIncident, user: userEvent.setup() }
}

const input = () => screen.getByRole("combobox")
/** One input event instead of one per key: the palette re-renders its whole list
 *  per keystroke, which under jsdom costs seconds for a short line. */
async function typeIn(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.click(input())
  await user.paste(text)
}
const preview = () => screen.getByTestId("dispatch-preview")

describe("CommandPalette — type-to-dispatch preview", () => {
  beforeEach(() => {
    handlers = {}
  })

  it("shows what ↵ will do as chips, and does nothing before ↵", async () => {
    const { user, onDispatch } = setup()
    await typeIn(user, "14 tlf muster")

    const row = preview()
    expect(within(row).getByText("Bachweg 3")).toBeInTheDocument()
    expect(within(row).getByText("14")).toBeInTheDocument()
    expect(within(row).getByText("TLF")).toBeInTheDocument()
    expect(within(row).getByText("Muster Peter")).toBeInTheDocument()
    expect(within(row).getByText("ausführen")).toBeInTheDocument()
    expect(onDispatch).not.toHaveBeenCalled()

    await user.keyboard("{Enter}")
    expect(onDispatch).toHaveBeenCalledTimes(1)
    expect(onDispatch.mock.calls[0][0]).toMatchObject({
      kind: "dispatch",
      incident: { id: "inc-14" },
      assign: [{ target: { id: "v-tlf" } }, { target: { id: "p-muster" } }],
    })
    // ↵ ran it and closed the palette.
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument()
  })

  it("asks «meintest du?» for a typo before putting anybody on an Einsatz", async () => {
    const { user, onDispatch } = setup()
    await typeIn(user, "14 mustr")
    expect(within(preview()).getByText("meintest du?")).toBeInTheDocument()
    await user.keyboard("{Enter}")
    expect(onDispatch).not.toHaveBeenCalled()
    await user.click(screen.getByRole("option", { name: /Muster Peter/ }))
    await user.keyboard("{Enter}")
    expect(onDispatch).toHaveBeenCalledTimes(1)
  })

  it("shows status and priority as their own chips", async () => {
    const { user } = setup()
    await typeIn(user, "14 einsatz hoch")
    const row = preview()
    expect(within(row).getByText("Im Einsatz")).toBeInTheDocument()
    expect(within(row).getByText("Hoch")).toBeInTheDocument()
  })

  it("greys a word it does not know", async () => {
    const { user } = setup()
    await typeIn(user, "14 tlf xyzzy")
    const grey = preview().querySelector('[data-dispatch-token="grey"]')
    expect(grey).toHaveTextContent("xyzzy")
  })

  it("says when a resource is already there", async () => {
    const { user } = setup()
    await typeIn(user, "14 meier hans")
    expect(within(preview()).getByText(/schon da/)).toBeInTheDocument()
  })

  it("offers choices for an ambiguous name and runs nothing until one is picked", async () => {
    const { user, onDispatch } = setup()
    await typeIn(user, "14 meier tlf")

    expect(within(preview()).getByText("2 Treffer")).toBeInTheDocument()
    expect(within(preview()).getByText("unten wählen")).toBeInTheDocument()
    // ↵ on the preview while it still asks: the palette stays open, nothing runs.
    await user.keyboard("{Enter}")
    expect(onDispatch).not.toHaveBeenCalled()
    expect(input()).toBeInTheDocument()

    await user.click(screen.getByRole("option", { name: /Meier Anna/ }))
    expect(within(preview()).getByText("Meier Anna")).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: /Meier Hans/ })).not.toBeInTheDocument()

    await user.keyboard("{Enter}")
    expect(onDispatch).toHaveBeenCalledTimes(1)
    expect(onDispatch.mock.calls[0][0].assign.map((entry: { target: { id: string } }) => entry.target.id)).toEqual([
      "p-meier-anna",
      "v-tlf",
    ])
  })

  it("«meier hans» alone jumps to the person", async () => {
    const { user, onDispatchJump, onDispatch } = setup()
    await typeIn(user, "meier hans")
    expect(within(preview()).getByText("zeigen")).toBeInTheDocument()
    await user.keyboard("{Enter}")
    expect(onDispatchJump).toHaveBeenCalledWith(expect.objectContaining({ id: "p-meier-hans" }))
    expect(onDispatch).not.toHaveBeenCalled()
  })

  it("names the Einsatz by its address just as well – «bachweg 3 tlf»", async () => {
    const { user, onDispatch } = setup()
    await typeIn(user, "bachweg 3 tlf")
    expect(within(preview()).getByText("Bachweg 3")).toBeInTheDocument()
    expect(within(preview()).getByText("TLF")).toBeInTheDocument()
    await user.keyboard("{Enter}")
    expect(onDispatch.mock.calls[0][0]).toMatchObject({ incident: { id: "inc-14" }, assign: [{ target: { id: "v-tlf" } }] })
  })

  it("«14» alone opens the Einsatz", async () => {
    const { user, onOpenIncident } = setup()
    await typeIn(user, "14")
    expect(within(preview()).getByText("öffnen")).toBeInTheDocument()
    await user.keyboard("{Enter}")
    expect(onOpenIncident).toHaveBeenCalledWith("inc-14")
  })

  it("names an unknown number instead of guessing", async () => {
    const { user, onOpenIncident } = setup()
    await typeIn(user, "99 tlf")
    expect(within(preview()).getByText("Kein Einsatz 99")).toBeInTheDocument()
    await user.keyboard("{Enter}")
    expect(onOpenIncident).not.toHaveBeenCalled()
    expect(input()).toBeInTheDocument()
  })

  it("a viewer sees the preview but cannot run it", async () => {
    const { user } = setup({ onDispatch: undefined })
    await typeIn(user, "14 tlf")
    expect(within(preview()).getByText("Nur mit Bearbeitungsrecht")).toBeInTheDocument()
    await user.keyboard("{Enter}")
    expect(input()).toBeInTheDocument()
  })
})

describe("CommandPalette — the existing list keeps working", () => {
  // Words a command is named by must stay commands: a preview that cannot run
  // (no Einsatz number) or only guesses at a name ranks below them, so ↵ runs
  // the command the operator typed.
  const selected = () => screen.getAllByRole("option").find((option) => option.getAttribute("aria-selected") === "true")

  it("«neu» still opens a new Einsatz", async () => {
    const onNewOperation = vi.fn()
    const { user, onDispatch } = setup({ onNewOperation })
    await typeIn(user, "neu")
    // «neu» is also the status word «Eingegangen», but with no number the
    // preview can only ask for one: it ranks last (CommandRankGroups orders by
    // score) and ↵ runs the command.
    const options = screen.getAllByRole("option")
    expect(options.at(-1)).toHaveTextContent("Einsatz voranstellen")
    expect(selected()).toHaveTextContent("Neuer Einsatz")
    await user.keyboard("{Enter}")
    expect(onNewOperation).toHaveBeenCalledTimes(1)
    expect(onDispatch).not.toHaveBeenCalled()
  })

  it("«hoch» still sets the priority of the selected card", async () => {
    const onSetPriority = vi.fn()
    const { user } = setup({ onSetPriority, hasSelectedIncident: true })
    await typeIn(user, "hoch")
    expect(selected()).toHaveTextContent("Priorität: Hoch")
    await user.keyboard("{Enter}")
    expect(onSetPriority).toHaveBeenCalledWith("high")
  })

  it("a street beginning («hilf» → Hilfikerstrasse) does not take ↵ from «Hilfe»", async () => {
    const { user, onOpenIncident } = setup()
    await typeIn(user, "hilf")
    expect(selected()).toHaveTextContent("Hilfe")
    expect(screen.getAllByRole("option").at(-1)).toHaveTextContent("Hilfikerstrasse 2")
    await user.keyboard("{Enter}")
    expect(onOpenIncident).not.toHaveBeenCalled()
  })

  it("«einsätze» still searches the Einsätze", async () => {
    const onFocusIncidentSearch = vi.fn()
    const { user } = setup({ onFocusIncidentSearch })
    await typeIn(user, "einsätze")
    expect(selected()).toHaveTextContent("Einsätze durchsuchen")
    await user.keyboard("{Enter}")
    expect(onFocusIncidentSearch).toHaveBeenCalledTimes(1)
  })

  it("an ambiguous name without a number does not take ↵ from a command", async () => {
    const onSearchPersonnel = vi.fn()
    const { user } = setup({ onSearchPersonnel })
    // «meier» fits two people → blocked; «Personal durchsuchen» does not match it,
    // so the only rows are the preview and its choices – and ↵ runs nothing.
    await typeIn(user, "meier")
    expect(screen.getByRole("option", { name: /Meier Anna/ })).toBeInTheDocument()
    await user.keyboard("{Enter}")
    expect(input()).toBeInTheDocument()
  })

  it("filters the ordinary commands as before when the text is no dispatch", async () => {
    const { user } = setup()
    await typeIn(user, "karten")
    expect(screen.queryByTestId("dispatch-preview")).not.toBeInTheDocument()
    expect(screen.getByRole("option", { name: /Karten-Ansicht/ })).toBeInTheDocument()
  })

  it("has no dispatch block where the board registered no vocabulary", async () => {
    handlers = {}
    renderWithIntl(<Palette />)
    act(() => openCommandPalette())
    const user = userEvent.setup()
    await typeIn(user, "14 tlf")
    expect(screen.queryByTestId("dispatch-preview")).not.toBeInTheDocument()
    expect(input()).toHaveAttribute("placeholder", "Befehl suchen …")
  })
})

describe("CommandPalette — ⇥ completes", () => {
  beforeEach(() => {
    handlers = {}
  })

  it("completes the word being typed, ⇥ again steps to the next candidate", async () => {
    const { user } = setup()
    await typeIn(user, "14 mus")
    await user.keyboard("{Tab}")
    expect(input()).toHaveValue("14 Muster Peter ")
    expect(input()).toHaveFocus()

    await user.clear(input())
    await user.paste("14 meier")
    await user.keyboard("{Tab}")
    expect(input()).toHaveValue("14 Meier Anna ")
    // The next candidate is named in the preview, so the key can be found.
    expect(within(preview()).getByTestId("dispatch-completion")).toHaveTextContent("Meier Hans")
    await user.keyboard("{Tab}")
    expect(input()).toHaveValue("14 Meier Hans ")
    await user.keyboard("{Shift>}{Tab}{/Shift}")
    expect(input()).toHaveValue("14 Meier Anna ")
  })

  it("says what it is for: a short placeholder, the grammar on the line under it", () => {
    setup()
    expect(input()).toHaveAttribute("placeholder", "Befehl suchen oder zuweisen …")
    expect(screen.getByText("Einsatz, dann Fahrzeug / Person – z. B.")).toBeInTheDocument()
    expect(screen.getByText("ergänzt")).toBeInTheDocument()
    // The input is described by that line, the ⇥ read as its key name.
    expect(input()).toHaveAccessibleDescription(/^Einsatz, dann Fahrzeug \/ Person – z\. B\..*Tabulator.*ergänzt$/)
  })

  // At 360px the field (16px on a phone) has ~226px; the long placeholder needs 250 and was
  // clipped (WebKit scan 14.11.2026). Shorter words, never a smaller font.
  it("on a phone says the same in fewer words", () => {
    const width = window.innerWidth
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 })
    try {
      setup()
      expect(input()).toHaveAttribute("placeholder", "Suchen oder zuweisen …")
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width })
    }
  })

  it("invites nobody to assign who cannot: no onDispatch (viewer, standby mirror) → no hint", () => {
    setup({ onDispatch: undefined })
    expect(input()).toHaveAttribute("placeholder", "Befehl suchen …")
    expect(screen.queryByText("Einsatz, dann Fahrzeug / Person – z. B.")).not.toBeInTheDocument()
    expect(input()).not.toHaveAttribute("aria-describedby")
  })
})

// Owner pick UX-03 A (10.11.2026): what a card offers on right-click is in the commands too.
describe("CommandPalette — the card's right-click actions", () => {
  it("runs the action on the selected Einsatz", async () => {
    const onIncidentCommand = vi.fn()
    const { user } = setup({ onIncidentCommand, incidentCommands: ["assignCrew", "toggleAmWarten"], hasSelectedIncident: true })
    await typeIn(user, "mannschaft zuw")
    await user.click(screen.getByRole("option", { name: "Mannschaft zuweisen …" }))
    expect(onIncidentCommand).toHaveBeenCalledWith("assignCrew")
  })

  it("lists only what this user may run", async () => {
    const { user } = setup({ onIncidentCommand: vi.fn(), incidentCommands: ["print"], hasSelectedIncident: true })
    await typeIn(user, "einsatz")
    expect(screen.getByRole("option", { name: "Einsatzzettel drucken" })).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "Einsatz abschliessen …" })).not.toBeInTheDocument()
  })

  it("offers Appell and Checkliste where the board registered them", async () => {
    const onOpenAttendance = vi.fn()
    const { user } = setup({ onOpenAttendance, onOpenChecklist: vi.fn() })
    await typeIn(user, "appell")
    await user.click(screen.getByRole("option", { name: "Appell" }))
    expect(onOpenAttendance).toHaveBeenCalledTimes(1)
  })
})
