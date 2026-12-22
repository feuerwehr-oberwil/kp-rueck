import { afterEach, describe, expect, it, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import de from "@/messages/de.json"

const auth = vi.hoisted(() => ({
  user: { username: "editor", display_name: "Maja Berger", role: "editor" },
  isEditor: true,
  logout: vi.fn(async () => {}),
}))
vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => auth }))
const push = vi.hoisted(() => vi.fn())
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }))

import { useLogout } from "./use-logout"
import { fieldSaveScope, noteFieldEdit, resetFieldSaveForTests, setFieldSaveScope } from "@/lib/field-save"
import { AccountBlock } from "@/components/auth/account-block"

function Harness() {
  const { requestLogout, logoutDialog } = useLogout()
  return (
    <>
      <AccountBlock />
      <button onClick={requestLogout}>Abmelden</button>
      {logoutDialog}
    </>
  )
}
const renderIt = () =>
  render(
    <NextIntlClientProvider locale="de" messages={de} timeZone="Europe/Zurich">
      <Harness />
    </NextIntlClientProvider>,
  )

describe("account block + logout", () => {
  afterEach(() => act(resetFieldSaveForTests))

  it("names the person (display name, login name beside it) with the role", () => {
    renderIt()
    expect(screen.getByText("Maja Berger")).toBeInTheDocument()
    expect(screen.getByText("@editor")).toBeInTheDocument()
    expect(screen.getByText("Bearbeiter")).toBeInTheDocument()
    expect(screen.getByLabelText("Angemeldet als Maja Berger")).toBeInTheDocument()
  })

  it("«Abmelden» asks once, then logs out and lands on /login", async () => {
    renderIt()
    await userEvent.click(screen.getByRole("button", { name: "Abmelden" }))
    expect(screen.getByText("Abmelden?")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Abbrechen" })).toHaveFocus()
    expect(auth.logout).not.toHaveBeenCalled()
    await userEvent.click(screen.getAllByRole("button", { name: "Abmelden" }).at(-1)!)
    expect(auth.logout).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith("/login")
  })

  it("names the texts the sign-out loses, and Enter does not sign out", async () => {
    auth.logout.mockClear()
    setFieldSaveScope(fieldSaveScope("user-a", "event-1"))
    noteFieldEdit("inc-1", "notes", "Keller unter Wasser", "")
    renderIt()
    await userEvent.click(screen.getByRole("button", { name: "Abmelden" }))
    expect(screen.getByText("1 Text ist nicht gespeichert und geht verloren.")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Abbrechen" })).toHaveFocus()

    act(() => noteFieldEdit("inc-2", "notes", "Strom weg", ""))
    expect(screen.getByText("2 Texte sind nicht gespeichert und gehen verloren.")).toBeInTheDocument()
    await userEvent.keyboard("{Enter}")
    expect(auth.logout).not.toHaveBeenCalled()
  })
})
