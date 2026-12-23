import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithIntl } from "@/test-utils/render-with-intl"
import type { Operation } from "@/lib/contexts/operations-context"

// Resolves true: the server took the move.
const changeStatusToTop = vi.hoisted(() => vi.fn(async (_id: string, _status: string) => true))

vi.mock("@/lib/contexts/operations-context", () => ({
  useOperations: () => ({ changeStatusToTop }),
}))

import { answerFieldNudge, FieldStatusNudge, FIELD_NUDGE_STORAGE_KEY } from "@/components/kanban/field-status-nudge"
import { makeOperation } from "@/test-utils/operation-fixtures"

function operation(overrides: Partial<Operation> = {}): Operation {
  return makeOperation({
    id: "incident-1",
    location: "Hauptstrasse 1",
    incidentType: "brand",
    dispatchTime: new Date("2026-08-09T10:00:00Z"),
    priority: "low",
    coordinates: [47.1, 7.2],
    ...overrides,
  })
}

// Node 26 + jsdom: localStorage has to be stubbed explicitly, so give the
// component a plain in-memory store we can also read back in assertions.
let store: Record<string, string> = {}

beforeEach(() => {
  store = {}
  // The mock is module-level, so without this its call count carries over from
  // the previous test and any «called once» assertion measures the whole file.
  changeStatusToTop.mockClear()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = String(value)
    },
    removeItem: (key: string) => {
      delete store[key]
    },
    clear: () => {
      store = {}
    },
    key: () => null,
    length: 0,
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("FieldStatusNudge", () => {
  it("asks to move a card the field reported finished", () => {
    renderWithIntl(
      <FieldStatusNudge operation={operation({ status: "active", fieldCompleteReportedAt: new Date() })} />,
    )

    expect(screen.getByText("Feld meldet beendet – nach «Rückfahrt» verschieben?")).toBeDefined()
  })

  it("does not re-ask about a card already in or past Rückfahrt", () => {
    // Rückfahrt IS the state the field reported, so the question is answered by
    // the card being there — including after a reload, which is why this is
    // derived from the status and not from the session-only confirmation.
    for (const status of ["returning", "complete"] as const) {
      const { unmount } = renderWithIntl(
        <FieldStatusNudge operation={operation({ status, fieldCompleteReportedAt: new Date() })} />,
      )
      expect(screen.queryByTestId("field-nudge-complete")).toBeNull()
      unmount()
    }
  })

  it("asks to move an arrival that has not reached Einsatz yet", () => {
    renderWithIntl(<FieldStatusNudge operation={operation({ status: "enroute", fieldArrivedAt: new Date() })} />)

    expect(screen.getByText("Feld meldet angekommen – nach «Im Einsatz» verschieben?")).toBeDefined()
  })

  it("does not re-ask about an arrival on a card already in or past Einsatz", () => {
    for (const status of ["active", "returning", "complete"] as const) {
      const { unmount } = renderWithIntl(
        <FieldStatusNudge operation={operation({ status, fieldArrivedAt: new Date() })} />,
      )
      expect(screen.queryByTestId("field-nudge-arrived")).toBeNull()
      unmount()
    }
  })

  it("moves a finished card to Rückfahrt and does nothing else", async () => {
    const user = userEvent.setup()
    renderWithIntl(
      <FieldStatusNudge operation={operation({ status: "active", fieldCompleteReportedAt: new Date() })} />,
    )

    await user.click(screen.getByRole("button", { name: "Verschieben" }))

    // The plain move IS the whole answer — no completion flow, no gate, no
    // second prompt. A crew that needs a lift back reports an Abholung instead.
    expect(changeStatusToTop).toHaveBeenCalledWith("incident-1", "returning")
    expect(changeStatusToTop).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId("field-nudge-complete")).toBeNull()
  })

  it("answers only once, however often «Verschieben» is pressed", () => {
    // Two copies of the same question, as the board renders them — the card and
    // the detail. Both buttons are grabbed BEFORE the first press, because the
    // press is what removes them: pressing the stale one is exactly the
    // double-answer this guards against.
    const op = operation({ status: "active", fieldCompleteReportedAt: new Date() })
    renderWithIntl(
      <>
        <FieldStatusNudge operation={op} />
        <FieldStatusNudge operation={op} variant="detail" />
      </>,
    )

    const buttons = screen.getAllByRole("button", { name: "Verschieben" })
    fireEvent.click(buttons[0])
    fireEvent.click(buttons[1])

    expect(changeStatusToTop).toHaveBeenCalledTimes(1)
  })

  it("moves an arrival straight into Einsatz", async () => {
    const user = userEvent.setup()
    renderWithIntl(<FieldStatusNudge operation={operation({ status: "enroute", fieldArrivedAt: new Date() })} />)

    await user.click(screen.getByRole("button", { name: "Verschieben" }))

    expect(changeStatusToTop).toHaveBeenCalledWith("incident-1", "active")
    expect(screen.queryByTestId("field-nudge-arrived")).toBeNull()
  })

  it("stays gone after a dismissal, across a remount", async () => {
    const user = userEvent.setup()
    const op = operation({ status: "enroute", fieldArrivedAt: new Date() })
    const first = renderWithIntl(<FieldStatusNudge operation={op} />)

    await user.click(screen.getByRole("button", { name: "Hinweis ausblenden" }))
    expect(screen.queryByTestId("field-nudge-arrived")).toBeNull()
    expect(store[FIELD_NUDGE_STORAGE_KEY]).toContain("incident-1:arrived")

    first.unmount()
    renderWithIntl(<FieldStatusNudge operation={op} />)

    expect(screen.queryByTestId("field-nudge-arrived")).toBeNull()
  })

  it("drops the stored key once the condition no longer holds", async () => {
    const user = userEvent.setup()
    const first = renderWithIntl(
      <FieldStatusNudge operation={operation({ status: "enroute", fieldArrivedAt: new Date() })} />,
    )
    await user.click(screen.getByRole("button", { name: "Hinweis ausblenden" }))
    expect(store[FIELD_NUDGE_STORAGE_KEY]).toContain("incident-1:arrived")
    first.unmount()

    // The card moved on — the question is dead, and so is its storage entry.
    renderWithIntl(<FieldStatusNudge operation={operation({ status: "active", fieldArrivedAt: new Date() })} />)

    expect(store[FIELD_NUDGE_STORAGE_KEY]).toBeUndefined()
  })

  it("shares a dismissal between the card and the detail modal", async () => {
    const user = userEvent.setup()
    const op = operation({ status: "enroute", fieldArrivedAt: new Date() })
    // Both copies mounted at once — the card behind, the modal in front.
    renderWithIntl(
      <>
        <FieldStatusNudge operation={op} />
        <FieldStatusNudge operation={op} variant="detail" />
      </>,
    )

    expect(screen.getAllByTestId("field-nudge-arrived")).toHaveLength(2)

    // Wave it away in one — the other must not keep asking.
    await user.click(screen.getAllByRole("button", { name: "Hinweis ausblenden" })[1])

    expect(screen.queryByTestId("field-nudge-arrived")).toBeNull()
  })

  it("shares a confirmed move between both copies", async () => {
    const user = userEvent.setup()
    const op = operation({ status: "active", fieldCompleteReportedAt: new Date() })
    renderWithIntl(
      <>
        <FieldStatusNudge operation={op} />
        <FieldStatusNudge operation={op} variant="detail" />
      </>,
    )

    await user.click(screen.getAllByRole("button", { name: "Verschieben" })[0])

    expect(changeStatusToTop).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId("field-nudge-complete")).toBeNull()
    // Answered by moving, not waved away: nothing is written to storage.
    expect(store[FIELD_NUDGE_STORAGE_KEY]).toBeUndefined()
  })

  it("asks again when the move was not saved", async () => {
    const user = userEvent.setup()
    changeStatusToTop.mockResolvedValueOnce(false)
    renderWithIntl(<FieldStatusNudge operation={operation({ status: "enroute", fieldArrivedAt: new Date() })} />)

    await user.click(screen.getByRole("button", { name: "Verschieben" }))

    expect(await screen.findByTestId("field-nudge-arrived")).toBeInTheDocument()
  })

  it("still asks on the board after the same answer from the bell on the Karte was not saved", async () => {
    // No nudge is mounted on the Karte, so nothing else would take the answer back.
    expect(await answerFieldNudge("incident-1", "arrived", async () => false)).toBe(false)
    renderWithIntl(<FieldStatusNudge operation={operation({ status: "enroute", fieldArrivedAt: new Date() })} />)

    expect(screen.getByTestId("field-nudge-arrived")).toBeInTheDocument()
  })

  it("offers a viewer nothing to click", () => {
    renderWithIntl(
      <FieldStatusNudge
        operation={operation({ status: "enroute", fieldArrivedAt: new Date(), fieldCompleteReportedAt: new Date() })}
        canEdit={false}
      />,
    )

    expect(screen.queryByTestId("field-nudge-arrived")).toBeNull()
    expect(screen.queryByTestId("field-nudge-complete")).toBeNull()
    expect(screen.queryByRole("button")).toBeNull()
  })
})
