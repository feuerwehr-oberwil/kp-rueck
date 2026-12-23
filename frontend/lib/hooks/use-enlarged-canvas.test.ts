import { renderHook } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { useEnlargedCanvas } from "./use-enlarged-canvas"

const setup = (instance: number | null, enlarged: number) => {
  const setPixelRatio = vi.fn()
  const mapRef = { current: { setPixelRatio } }
  const view = renderHook(({ i, k }) => useEnlargedCanvas(mapRef, i, k), { initialProps: { i: instance, k: enlarged } })
  return { setPixelRatio, rerender: (i: number | null, k: number) => view.rerender({ i, k }) }
}

it("leaves a map alone that is not enlarged", () => {
  expect(setup(0, 1).setPixelRatio).not.toHaveBeenCalled()
})

it("gives an enlarged map more pixels: once it is there, after a recovery and on another screen", () => {
  const { setPixelRatio, rerender } = setup(null, 1.5)
  expect(setPixelRatio).not.toHaveBeenCalled()
  rerender(0, 1.5)
  expect(setPixelRatio).toHaveBeenLastCalledWith(1.5)
  rerender(1, 1.5)
  expect(setPixelRatio).toHaveBeenCalledTimes(2)
  vi.stubGlobal("devicePixelRatio", 2)
  window.dispatchEvent(new Event("resize"))
  expect(setPixelRatio).toHaveBeenLastCalledWith(3)
  vi.unstubAllGlobals()
})

it("goes back to the screen's own ratio when the enlargement ends", () => {
  const { setPixelRatio, rerender } = setup(0, 2)
  rerender(0, 1)
  expect(setPixelRatio).toHaveBeenLastCalledWith(1)
})
