import { act, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AuthProvider, useAuth } from "./auth-context"

// --- Mocks ------------------------------------------------------------------

const client = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  localLogin: vi.fn(),
  login: vi.fn(),
  microsoftLogin: vi.fn(),
  logout: vi.fn(),
  refreshToken: vi.fn(),
}))

vi.mock("../auth-client", () => client)
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))
vi.mock("../i18n-messages", () => ({ translateOutsideReact: (key: string) => key }))

const EDITOR = { id: "u1", username: "someone", role: "editor" as const }
const STATION = { id: "u2", username: "station-notebook", role: "editor" as const }

const mount = () => renderHook(() => useAuth(), { wrapper: AuthProvider })

beforeEach(() => {
  vi.clearAllMocks()
  client.logout.mockResolvedValue(undefined)
  client.refreshToken.mockResolvedValue(null)
})

// --- The silent local login -------------------------------------------------
//
// On the one machine the stack runs on, opening the board must not show a password prompt;
// everywhere else nothing may change. The mechanism is one attempt per page load — these
// tests are about "once" as much as about "at all".

describe("passwordless local login on mount", () => {
  it("is not attempted when there already is a session", async () => {
    client.getCurrentUser.mockResolvedValue(EDITOR)

    const { result } = mount()

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.user).toEqual(EDITOR)
    expect(client.localLogin).not.toHaveBeenCalled()
  })

  it("signs the station machine in before anyone sees a login form", async () => {
    client.getCurrentUser.mockResolvedValue(null)
    client.localLogin.mockResolvedValue(STATION)

    const { result } = mount()

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.user).toEqual(STATION)
    expect(result.current.isEditor).toBe(true)
    expect(client.localLogin).toHaveBeenCalledTimes(1)
  })

  it("leaves every other client signed out, with one attempt and no retry", async () => {
    client.getCurrentUser.mockResolvedValue(null)
    // 404 (not configured) and 403 (not this machine) both arrive here as null.
    client.localLogin.mockResolvedValue(null)

    const { result } = mount()

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.user).toBeNull()
    expect(client.localLogin).toHaveBeenCalledTimes(1)
  })

  it("keeps «no answer» apart from «signed out», and asks again until the server says who it is", async () => {
    client.getCurrentUser.mockRejectedValueOnce(new Error("502")).mockResolvedValue(EDITOR)

    const { result } = mount()

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.user).toBeNull()
    expect(result.current.sessionUnknown).toBe(true)
    // The one local attempt is not spent on a server that does not answer.
    expect(client.localLogin).not.toHaveBeenCalled()

    await act(async () => void await result.current.recheckSession())
    expect(result.current.user).toEqual(EDITOR)
    expect(result.current.sessionUnknown).toBe(false)
  })

  it("renews a login that outlived its access token, before any form or local login", async () => {
    client.getCurrentUser.mockResolvedValue(null)
    client.refreshToken.mockResolvedValue(EDITOR)

    const { result } = mount()

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.user).toEqual(EDITOR)
    expect(client.localLogin).not.toHaveBeenCalled()
  })

  it("does not call a login ended when its renewal got no answer", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    client.getCurrentUser.mockResolvedValue(null)
    client.refreshToken.mockRejectedValue(new Error("502"))

    const { result } = mount()

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.sessionUnknown).toBe(true)
    expect(client.localLogin).not.toHaveBeenCalled()
  })

  it("does not sign back in when the operator signs out", async () => {
    // The point of tying the attempt to the mount: this provider sits in the root layout and
    // does not re-mount on client navigation, so «Abmelden» → /login stays signed out until
    // somebody reloads the page. Anything else is a logout button that cannot log out.
    client.getCurrentUser.mockResolvedValue(null)
    client.localLogin.mockResolvedValue(STATION)

    const { result } = mount()
    await waitFor(() => expect(result.current.user).toEqual(STATION))

    await act(async () => {
      await result.current.logout()
    })

    expect(result.current.user).toBeNull()
    expect(client.localLogin).toHaveBeenCalledTimes(1)
    // The next login starts at its home; a login makes the next ended session an ended one again.
    expect(result.current.signedOut).toBe(true)
    client.login.mockResolvedValue(EDITOR)
    await act(async () => void await result.current.login("someone", "secret"))
    expect(result.current.signedOut).toBe(false)
  })
})

describe("the renewal of the login", () => {
  const RENEWAL = 450 * 60 * 1000

  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const signedIn = async () => {
    client.getCurrentUser.mockResolvedValue(EDITOR)
    const { result } = mount()
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(result.current.user).toEqual(EDITOR)
    return result
  }

  it("keeps the person signed in through a fault and asks again a minute later", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    client.refreshToken.mockRejectedValueOnce(new Error("502")).mockResolvedValue({ ...EDITOR })
    const result = await signedIn()

    await act(() => vi.advanceTimersByTimeAsync(RENEWAL))
    expect(client.refreshToken).toHaveBeenCalledTimes(1)
    expect(result.current.user).toEqual(EDITOR)

    await act(() => vi.advanceTimersByTimeAsync(60 * 1000))
    expect(client.refreshToken).toHaveBeenCalledTimes(2)
    expect(result.current.user).toEqual(EDITOR)

    // Renewed: the next one is due a full interval later.
    await act(() => vi.advanceTimersByTimeAsync(RENEWAL - 1000))
    expect(client.refreshToken).toHaveBeenCalledTimes(2)
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(client.refreshToken).toHaveBeenCalledTimes(3)
  })

  it("signs out when the server refuses it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    client.refreshToken.mockResolvedValue(null)
    const result = await signedIn()

    await act(() => vi.advanceTimersByTimeAsync(RENEWAL))
    expect(result.current.user).toBeNull()
  })
})
