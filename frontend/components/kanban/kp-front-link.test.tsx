import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { KpFrontLinkBlock } from "@/components/kanban/kp-front-link"
import { KpFrontLinkBand } from "@/components/kanban/kp-front-link-band"
import type { Operation } from "@/lib/contexts/operations-context"
import { crewMember, makeOperation } from "@/test-utils/operation-fixtures"
import messages from "@/messages/de.json"

const answerKpFrontLink = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock("@/lib/api-client", () => ({ apiClient: { answerKpFrontLink } }))
vi.mock("@/lib/contexts/operations-context", () => ({ useOperations: () => ({ refreshOperations: async () => {} }) }))

type Link = NonNullable<Operation["kpFrontLink"]>

const LINK: Link = {
  front_id: "f1",
  status: "linked",
  title: null,
  address: null,
  started_at: null,
  as_of: "2026-12-01T19:29:00",
  silent: false,
  leader_name: "Muster Anna",
  on_site_since: "2026-12-01T18:59:00",
  summary: "Löschangriff über die Fassade.",
  rapport_in_front: true,
  rapport_open: 2,
  rapport_done: false,
  offer_own_rapport: false,
  closed_at: null,
  ask_end: false,
  open_there: false,
}

const card = (parts: Partial<Operation>) =>
  makeOperation({ id: "c1", vehicles: [{ vehicleId: "v1", assignmentId: null, name: "TLF", callsign: null }], crew: [crewMember("Muster Anna")], ...parts })

function show(operation: Operation, canEdit = true) {
  const onRequestComplete = vi.fn()
  render(
    <NextIntlClientProvider locale="de" messages={messages} timeZone="Europe/Zurich">
      <KpFrontLinkBlock operation={operation} canEdit={canEdit} onRequestComplete={canEdit ? onRequestComplete : undefined} />
      <KpFrontLinkBand operation={operation} />
    </NextIntlClientProvider>,
  )
  return { onRequestComplete }
}

describe("KpFrontLinkBlock", () => {
  beforeEach(() => answerKpFrontLink.mockClear())

  it("shows nothing on a card without a link", () => {
    show(card({}))
    expect(screen.queryByTestId("kp-front-link")).toBeNull()
  })

  it("says what KP Front knows, with its time, and that no Rapport is due here", () => {
    show(card({ kpFrontLink: LINK }))
    expect(screen.getByText("Stand 19:29")).toBeInTheDocument()
    expect(screen.getByText(/In KP Front · 2 Angaben offen/)).toBeInTheDocument()
    expect(screen.getByText("Hier ist kein Rapport nötig.")).toBeInTheDocument()
    expect(screen.queryByTestId("kp-front-link-band")).toBeNull()
  })

  it("keeps the last values without a connection and offers an own Rapport after long", async () => {
    show(card({ kpFrontLink: { ...LINK, silent: true, offer_own_rapport: true } }))
    expect(screen.getByText("keine Verbindung · Stand 19:29")).toBeInTheDocument()
    expect(screen.getByText("Löschangriff über die Fassade.")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Eigenen Rapport schreiben" }))
    expect(answerKpFrontLink).toHaveBeenCalledWith("c1", { front_id: "f1", action: "own_rapport" })
  })

  it("asks about the end: the board's own way to close, or stay open for this end", async () => {
    const closed_at = "2026-12-01T19:28:00"
    const { onRequestComplete } = show(card({ kpFrontLink: { ...LINK, closed_at, ask_end: true } }))
    expect(screen.getByText("Mannschaft und TLF sind hier noch gebunden.")).toBeInTheDocument()
    expect(screen.getByTestId("kp-front-link-band")).toHaveTextContent("KP Front hat den Einsatz um 19:28 abgeschlossen")
    await userEvent.click(screen.getByRole("button", { name: "Hier auch abschliessen" }))
    expect(answerKpFrontLink).toHaveBeenCalledWith("c1", { front_id: "f1", action: "close", closed_at })
    expect(onRequestComplete).toHaveBeenCalledWith("c1")
    await userEvent.click(screen.getByRole("button", { name: "Noch offen lassen" }))
    expect(answerKpFrontLink).toHaveBeenCalledWith("c1", { front_id: "f1", action: "keep_open", closed_at })
  })

  it("closes nothing when the server says that the end was taken back, and says that it runs there", async () => {
    answerKpFrontLink.mockRejectedValueOnce(new Error("Das wurde inzwischen anders beantwortet"))
    const { onRequestComplete } = show(card({ kpFrontLink: { ...LINK, closed_at: "2026-12-01T19:28:00", ask_end: true } }))
    await userEvent.click(screen.getByRole("button", { name: "Hier auch abschliessen" }))
    expect(onRequestComplete).not.toHaveBeenCalled()
  })

  it("says on a closed card that the Einsatz runs in KP Front", () => {
    show(card({ status: "complete", kpFrontLink: { ...LINK, open_there: true } }))
    expect(screen.getByText("In KP Front ist der Einsatz noch offen.")).toBeInTheDocument()
  })

  it("asks «Gleicher Einsatz?» with what KP Front calls it, and a viewer only reads", () => {
    const question: Link = { ...LINK, status: "same", title: "Brand", address: "Teststrasse 1" }
    show(card({ kpFrontQuestion: question }), false)
    expect(screen.getByTestId("kp-front-question")).toHaveTextContent("In KP Front: Brand · Teststrasse 1")
    expect(screen.queryByRole("button")).toBeNull()
  })
})
