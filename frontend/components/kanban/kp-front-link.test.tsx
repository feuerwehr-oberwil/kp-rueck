import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { ContactFromFront, KpFrontLinkBlock } from "@/components/kanban/kp-front-link"
import { KpFrontLinkBand } from "@/components/kanban/kp-front-link-band"
import type { Operation } from "@/lib/contexts/operations-context"
import { crewMember, makeOperation } from "@/test-utils/operation-fixtures"
import { renderWithIntl } from "@/test-utils/render-with-intl"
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
  present: [],
  elsewhere: [],
  photos: [],
  contact_from_front: false,
  contact_from_front_at: null,
  contact_none: false,
  contact_question: null,
  address_differs: null,
  address_rev: null,
  pin_differs_m: null,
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

  it("names who is present and who leads", () => {
    show(card({ kpFrontLink: { ...LINK, present: [{ name: "Muster Anna", leads: true }, { name: "Gast Gerda", leads: false }] } }))
    expect(screen.getByText("Anwesend · 2")).toBeInTheDocument()
    expect(screen.getByText("Muster Anna (EL), Gast Gerda")).toBeInTheDocument()
  })

  it.each([
    ["nothing", {}, {}, true],
    ["a photo", { photos: [{ incident_id: "c1", filename: "a.jpg", at: null }] }, {}, false],
    ["a contact it offers", { contact_question: { name: "Probe", phone: "", none: false, ask: true, at: null, rev: "r" } }, {}, false],
    ["a contact the card has", { contact_from_front: true }, {}, false],
    ["an address it offers", {}, { newAddress: { address: "Teststrasse 2", label: "Teststrasse 2" } }, false],
  ] as const)("says that nothing was entered only when nothing came: %s", (_what, link, rest, said) => {
    const quiet = { ...LINK, rapport_in_front: false, leader_name: null, summary: null, on_site_since: null }
    show(card({ ...rest, kpFrontLink: { ...quiet, ...link } as Link }))
    expect(screen.queryAllByText(/noch nichts eingetragen/)).toHaveLength(said ? 1 : 0)
  })

  it("asks about somebody at two places, and moves nobody without the tap", async () => {
    const person = { personnel_id: "p1", name: "Probe Carla", since: "2026-12-01T18:59:00", holder_id: "c2", holder: "Poststrasse 6", stay: 2 }
    show(card({ kpFrontLink: { ...LINK, elsewhere: [person] } }))
    expect(screen.getByTestId("kp-front-question")).toHaveTextContent("KP Front: hier anwesend seit 18:59.")
    expect(screen.getByTestId("kp-front-link-band")).toHaveTextContent("Probe Carla steht an zwei Orten")
    const reply = { front_id: "f1", action: "person", personnel_id: "p1", holder_id: "c2", stay: 2 }
    await userEvent.click(screen.getByRole("button", { name: "Bei Poststrasse 6 lassen" }))
    expect(answerKpFrontLink).toHaveBeenLastCalledWith("c1", { ...reply, take: false })
    await userEvent.click(screen.getByRole("button", { name: "Hierher umteilen" }))
    expect(answerKpFrontLink).toHaveBeenLastCalledWith("c1", { ...reply, take: true })
  })

  const theirs = { name: "Beispiel Beat", phone: "061 222 22 22", none: false, ask: true, at: "2026-12-01T19:12:00", rev: "r1" }

  it("shows both contacts with the time of the other one, and answers for the question on screen", async () => {
    show(card({ contact: "Probe Carla", contactPhone: "", kpFrontLink: { ...LINK, contact_question: theirs } }))
    const question = screen.getByTestId("kp-front-question")
    expect(question).toHaveTextContent("Hier: Probe Carla")
    expect(question).toHaveTextContent("In KP Front: Beispiel Beat · 061 222 22 22 · 19:12")
    await userEvent.click(screen.getByRole("button", { name: "Diesen behalten" }))
    expect(answerKpFrontLink).toHaveBeenCalledWith("c1", { front_id: "f1", action: "contact", rev: "r1", take: false })
  })

  it.each([
    [false, "gelöscht"],
    [true, "Entfällt"],
  ])("names an emptied contact (none: %s) and goes pale without a connection", (none, word) => {
    const contact_question = { ...theirs, name: "", phone: "", none }
    show(card({ contact: "Probe Carla", kpFrontLink: { ...LINK, silent: true, contact_question } }))
    const there = screen.getByText(`In KP Front: ${word} · 19:12`)
    expect(there.parentElement).toHaveClass("opacity-60")
    expect(screen.getByRole("button", { name: "Hier auch löschen" })).toBeEnabled()
  })

  it("keeps both values in sight after they were kept apart, without a question, and takes the other one", async () => {
    const link = { ...LINK, contact_question: { ...theirs, ask: false }, address_differs: "Teststrasse 1", address_rev: "r2" }
    show(card({ contact: "Probe Carla", kpFrontLink: link }))
    expect(screen.queryByTestId("kp-front-question")).toBeNull()
    expect(screen.queryByTestId("kp-front-link-band")).toBeNull()
    expect(screen.getByText(/Beispiel Beat · 061 222 22 22/)).toBeInTheDocument()
    const [address, contact] = screen.getAllByRole("button", { name: "Übernehmen" })
    await userEvent.click(address)
    expect(answerKpFrontLink).toHaveBeenLastCalledWith("c1", { front_id: "f1", action: "address", rev: "r2", take: true })
    await userEvent.click(contact)
    expect(answerKpFrontLink).toHaveBeenLastCalledWith("c1", { front_id: "f1", action: "contact", rev: "r1", take: true })
  })

  it("says where the contact is from, and when only if that is known", () => {
    const from = card({ contact: "Muster Anna", kpFrontLink: { ...LINK, contact_from_front: true, contact_from_front_at: "2026-12-01T19:20:00" } })
    const { rerender } = renderWithIntl(<ContactFromFront operation={from} />)
    expect(screen.getByText("aus KP Front · 19:20")).toBeInTheDocument()
    rerender(<ContactFromFront operation={{ ...from, kpFrontLink: { ...LINK, contact_from_front: true } }} />)
    expect(screen.getByText("aus KP Front")).toBeInTheDocument()
  })

  it("says when a photo was taken, and how far a pin is away that was kept", () => {
    const photos = [{ incident_id: "c1", filename: "p.jpg", at: "2026-12-01T18:05:00" }]
    show(card({ kpFrontLink: { ...LINK, photos, address_differs: "Teststrasse 1", pin_differs_m: 222 } }))
    expect(screen.getByText("18:05")).toBeInTheDocument()
    expect(screen.getByText("Gleiche Adresse, Kartenpunkt 222 m entfernt")).toBeInTheDocument()
  })
})
