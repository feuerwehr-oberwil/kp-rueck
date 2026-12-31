import { act, renderHook } from "@testing-library/react"
import { expect, it, vi } from "vitest"

import { useMounted } from "./use-mounted"

it("says mounted once and never redraws its host again", () => {
  vi.useFakeTimers()
  const seen: boolean[] = []
  renderHook(() => seen.push(useMounted()))
  act(() => { vi.advanceTimersByTime(10_000) })
  expect(seen).toEqual([false, true])
  vi.useRealTimers()
})
