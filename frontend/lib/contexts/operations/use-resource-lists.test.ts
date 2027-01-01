import { act, renderHook } from "@testing-library/react"
import { expect, it, vi } from "vitest"

const getAllPersonnel = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api-client", () => ({ apiClient: { getAllPersonnel }, NetworkError: { isNetworkError: () => false } }))

import { usePersonnelList } from "./use-resource-lists"

const E1 = "7920dc15-1f39-45f0-924a-ac144dafa878"
const E2 = "0b0d0c56-6b0e-4d59-9b8f-0d6b3f1c2a11"

it("a check-in that ends after a switch does not bring its Ereignis's roster to the next one", async () => {
  getAllPersonnel.mockImplementation(async ({ event_id }) => [
    { id: event_id, name: event_id, status: "available", tags: [], checked_in: true },
  ])
  const { result, rerender } = renderHook(({ id }) => usePersonnelList(id), { initialProps: { id: E1 } })
  const refreshFirst = result.current.refreshPersonnel
  await act(async () => void (await refreshFirst()))
  expect(result.current.personnel.map((p) => p.id)).toEqual([E1])

  rerender({ id: E2 })
  await act(async () => void (await result.current.refreshPersonnel()))
  await act(async () => void (await refreshFirst()))
  expect(result.current.personnel.map((p) => p.id)).toEqual([E2])
})

it("splits one roster read: checked in for the board, the rest for the pickers, nobody «nicht verfügbar»", async () => {
  getAllPersonnel.mockResolvedValue([
    { id: "here", name: "Hier", status: "available", tags: [], checked_in: true },
    { id: "home", name: "Daheim", status: "available", tags: [], checked_in: false },
    { id: "sick", name: "Krank", status: "unavailable", tags: [], checked_in: false },
  ])
  const { result } = renderHook(() => usePersonnelList(E1))

  await act(async () => void (await result.current.refreshPersonnel()))

  expect(getAllPersonnel).toHaveBeenLastCalledWith({ event_id: E1 })
  expect(result.current.personnel.map((p) => p.id)).toEqual(["here"])
  expect(result.current.notCheckedIn).toEqual([expect.objectContaining({ id: "home", notCheckedIn: true })])
})

it("writes neither list for the board load, which writes both with the snapshot it accepts", async () => {
  getAllPersonnel.mockResolvedValue([
    { id: "here", name: "Hier", status: "available", tags: [], checked_in: true },
    { id: "home", name: "Daheim", status: "available", tags: [], checked_in: false },
  ])
  const { result } = renderHook(() => usePersonnelList(E1))

  let read = { checkedIn: [] as { id: string }[], notCheckedIn: [] as { id: string }[] }
  await act(async () => void (read = await result.current.refreshPersonnel({ skipStateUpdate: true })))

  expect([read.checkedIn.map((p) => p.id), read.notCheckedIn.map((p) => p.id)]).toEqual([["here"], ["home"]])
  expect([result.current.personnel, result.current.notCheckedIn]).toEqual([[], []])
})
