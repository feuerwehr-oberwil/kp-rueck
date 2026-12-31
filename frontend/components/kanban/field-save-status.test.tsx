import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, screen } from "@testing-library/react"

import { renderWithIntl } from "@/test-utils/render-with-intl"
import {
  noteFieldEdit,
  noteFieldQueued,
  noteFieldSend,
  noteFieldSettled,
  resetFieldSaveForTests,
  setFieldSaveScope,
} from "@/lib/field-save"

const copyToClipboard = vi.hoisted(() => vi.fn(async () => {}))
vi.mock("@/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils")>()),
  copyToClipboard,
}))

import { FieldSaveMarked, FieldSaveStatus, SAVED_LINE_MS, useFieldSave, useUnsavedDraftLeaveGuard } from "./field-save-status"

function Closable({ onClose }: { onClose: () => void }) {
  const { guard, dialog } = useUnsavedDraftLeaveGuard("inc-1")
  return (
    <div>
      {dialog}
      <button type="button" onClick={() => guard(onClose)}>
        Schliessen
      </button>
    </div>
  )
}

/** A field the way the detail wires one: value from the hook, its mark inside, a failure under it. */
function Field({ server, onRetry = () => {} }: { server: string; onRetry?: (draft: string) => void }) {
  const view = useFieldSave("inc-1", "notes", server)
  return (
    <div>
      <FieldSaveMarked view={view} multiline>
        <textarea aria-label="Meldung" value={view.value} aria-invalid={view.failed || undefined} readOnly />
      </FieldSaveMarked>
      <div data-testid="below">
        <FieldSaveStatus view={view} onRetry={onRetry} />
      </div>
    </div>
  )
}

beforeEach(() => {
  resetFieldSaveForTests()
  setFieldSaveScope("user-a:event-1")
  copyToClipboard.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

function edit(value: string, server = "Keller") {
  act(() => noteFieldEdit("inc-1", "notes", value, server))
}

describe("FieldSaveStatus", () => {
  it("is quiet until something is edited", () => {
    const { container } = renderWithIntl(<Field server="Keller" />)
    expect(container.querySelector("[role=status]")).toBeNull()
    expect(screen.getByLabelText("Meldung")).toHaveValue("Keller")
  })

  it("pending → saving → saved, and the saved mark goes quiet again", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
    vi.setSystemTime(new Date(2026, 9, 2, 9, 41, 0))
    renderWithIntl(<Field server="Keller" />)

    edit("Keller, 40 cm")
    expect(screen.getByRole("status")).toHaveTextContent("Wird synchronisiert …")

    let ticket!: ReturnType<typeof noteFieldSend>
    act(() => {
      ticket = noteFieldSend(noteFieldQueued("inc-1", { notes: "x" }))
    })
    expect(screen.getByRole("status")).toHaveTextContent("Wird synchronisiert …")

    act(() => noteFieldSettled(ticket, { ok: true }))
    expect(screen.getByRole("status")).toHaveTextContent("Synchronisiert – 09:41")
    // In the field, not under it: a line that comes and goes would move the rows below.
    expect(screen.getByTestId("below")).toBeEmptyDOMElement()

    act(() => {
      vi.advanceTimersByTime(SAVED_LINE_MS + 10)
    })
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("a failure keeps the text in the field, marks it, and offers retry and copy", async () => {
    const onRetry = vi.fn()
    renderWithIntl(<Field server="Keller" onRetry={onRetry} />)

    edit("Keller, Pumpe läuft")
    let ticket!: ReturnType<typeof noteFieldSend>
    act(() => {
      ticket = noteFieldSend(noteFieldQueued("inc-1", { notes: "x" }))
    })
    act(() => noteFieldSettled(ticket, { ok: false, reason: "network" }))

    const field = screen.getByLabelText("Meldung")
    expect(field).toHaveValue("Keller, Pumpe läuft")
    expect(field).toHaveAttribute("aria-invalid", "true")
    const box = screen.getByRole("alert")
    expect(box).toHaveTextContent("Nicht synchronisiert")
    expect(box).toHaveTextContent("Keine Verbindung zum Server – der Text bleibt hier stehen.")
    expect(screen.queryByText(/Synchronisiert –/)).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "Erneut synchronisieren" }))
    expect(onRetry).toHaveBeenCalledWith("Keller, Pumpe läuft")

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Text kopieren" }))
    })
    expect(copyToClipboard).toHaveBeenCalledWith("Keller, Pumpe läuft")
    expect(screen.getByRole("button", { name: "Kopiert" })).toBeInTheDocument()
  })

  it("a newer value from the server does not replace the kept draft — it is named next to it", () => {
    const { rerender } = renderWithIntl(<Field server="Keller" />)
    edit("Keller, Pumpe läuft")
    let ticket!: ReturnType<typeof noteFieldSend>
    act(() => {
      ticket = noteFieldSend(noteFieldQueued("inc-1", { notes: "x" }))
    })
    act(() => noteFieldSettled(ticket, { ok: false, reason: "conflict" }))

    // A reload brings somebody else's text.
    rerender(<Field server="Keller, Nachtrag KP" />)
    expect(screen.getByLabelText("Meldung")).toHaveValue("Keller, Pumpe läuft")
    expect(screen.getByText("Auf dem Server steht inzwischen: «Keller, Nachtrag KP»")).toBeInTheDocument()
    expect(screen.getByRole("alert")).toHaveTextContent("Der Einsatz wurde inzwischen anderswo geändert")
  })

  it("a text conflict quotes the other text and offers both ways out (review F05)", () => {
    const onRetry = vi.fn()
    renderWithIntl(<Field server="Keller" onRetry={onRetry} />)
    edit("Keller, Pumpe läuft")
    const conflict = { field: "notes" as const, conflict: { text: "Keller, Nachtrag KP", by: "Koch René", at: null } }
    act(() => noteFieldSettled(noteFieldSend(noteFieldQueued("inc-1", { notes: "Keller, Pumpe läuft" })), { ok: false, reason: "conflict", conflict }))

    expect(screen.getByRole("alert")).toHaveTextContent("Nicht synchronisiert – inzwischen geändert. Koch René hat inzwischen geändert:")
    expect(screen.getByText("Keller, Nachtrag KP")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Meinen Text behalten" }))
    expect(onRetry).toHaveBeenCalledWith("Keller, Pumpe läuft")
  })

  it("taking the other version shows the board's text again", () => {
    renderWithIntl(<Field server="Keller, Nachtrag KP" />)
    edit("Keller, Pumpe läuft")
    const conflict = { field: "notes" as const, conflict: { text: "Keller, Nachtrag KP", by: null, at: null } }
    act(() => noteFieldSettled(noteFieldSend(noteFieldQueued("inc-1", { notes: "Keller, Pumpe läuft" })), { ok: false, reason: "conflict", conflict }))

    fireEvent.click(screen.getByRole("button", { name: "Diese Fassung übernehmen" }))
    expect(screen.getByLabelText("Meldung")).toHaveValue("Keller, Nachtrag KP")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("a user switch takes the draft away — the field shows the board again", () => {
    renderWithIntl(<Field server="Keller" />)
    edit("Text von A")
    let ticket!: ReturnType<typeof noteFieldSend>
    act(() => {
      ticket = noteFieldSend(noteFieldQueued("inc-1", { notes: "x" }))
    })
    act(() => noteFieldSettled(ticket, { ok: false, reason: "network" }))
    expect(screen.getByLabelText("Meldung")).toHaveValue("Text von A")

    act(() => setFieldSaveScope("user-b:event-1"))
    expect(screen.getByLabelText("Meldung")).toHaveValue("Keller")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  describe("leaving the Einsatz", () => {
    it("closes at once when nothing is unsaved — pending text is on its way", () => {
      const onClose = vi.fn()
      renderWithIntl(<Closable onClose={onClose} />)
      edit("unterwegs")
      fireEvent.click(screen.getByRole("button", { name: "Schliessen" }))
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it("asks first when a text did not reach the server, and names the field", () => {
      const onClose = vi.fn()
      renderWithIntl(<Closable onClose={onClose} />)
      edit("Pumpe läuft")
      let ticket!: ReturnType<typeof noteFieldSend>
      act(() => {
        ticket = noteFieldSend(noteFieldQueued("inc-1", { notes: "x" }))
      })
      act(() => noteFieldSettled(ticket, { ok: false, reason: "network" }))

      fireEvent.click(screen.getByRole("button", { name: "Schliessen" }))
      expect(onClose).not.toHaveBeenCalled()
      expect(screen.getByRole("alertdialog")).toHaveTextContent("«Meldung» konnte nicht synchronisiert werden.")

      fireEvent.click(screen.getByRole("button", { name: "Trotzdem schliessen" }))
      expect(onClose).toHaveBeenCalledTimes(1)
    })
  })
})
