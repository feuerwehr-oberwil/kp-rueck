import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { queryWrapper } from "@/test-utils/query-wrapper"

const generateCheckInLink = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api-client", () => ({ apiClient: { generateCheckInLink } }))

import { useCheckInLink } from "./use-check-in-link"

const hookOf = (eventId: string | null) =>
  renderHook(({ id }) => useCheckInLink(id), { wrapper: queryWrapper(), initialProps: { id: eventId } })

describe("useCheckInLink", () => {
  beforeEach(() => {
    generateCheckInLink.mockReset().mockImplementation(async (id: string) => ({ link: `/check-in?token=${id}` }))
  })

  it("gives each Ereignis its own link, never the last one's under the next", async () => {
    const { result, rerender } = hookOf("e1")
    await waitFor(() => expect(result.current.data).toBe(`${window.location.origin}/check-in?token=e1`))
    rerender({ id: "e2" })
    expect(result.current.data).toBeUndefined()
    await waitFor(() => expect(result.current.data).toContain("token=e2"))
  })

  it("asks for none without an Ereignis, and again after a failure only when told to", async () => {
    generateCheckInLink.mockRejectedValueOnce(new Error("502"))
    const { result, rerender } = hookOf(null)
    expect(generateCheckInLink).not.toHaveBeenCalled()
    rerender({ id: "e1" })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(generateCheckInLink).toHaveBeenCalledTimes(1)
    await act(async () => void (await result.current.refetch()))
    await waitFor(() => expect(result.current.data).toContain("token=e1"))
  })
})
