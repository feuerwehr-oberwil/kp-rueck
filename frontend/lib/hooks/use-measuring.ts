import { useEffect, useState } from "react"
import type { Map as MlMap } from "maplibre-gl"

/** `[lng, lat]`, MapLibre's order. */
type Point = [number, number]

/** A pointer that moved further than this (px) dragged the map. */
const CLICK_SLOP = 5

export interface Measuring {
  active: boolean
  points: readonly Point[]
  toggle: () => void
  undo: () => void
}

/**
 * The measuring of one map: its points and the clicks that set them (`components/map/map-measure.tsx`).
 *
 * While it runs, a click anywhere on the map sets a point – on a pin too, which then selects
 * nothing. So it listens before the markers do (capture) and keeps the click. A drag still moves
 * the map. Escape, or `toggle`, ends it and takes the line away.
 */
export function useMeasuring(map: MlMap | null): Measuring {
  const [active, setActive] = useState(false)
  const [points, setPoints] = useState<readonly Point[]>([])

  useEffect(() => {
    if (!map || !active) return
    const surface = map.getCanvasContainer()
    let down: { x: number; y: number } | null = null
    const press = (event: PointerEvent) => void (down = { x: event.clientX, y: event.clientY })
    const click = (event: MouseEvent) => {
      event.stopPropagation()
      event.preventDefault()
      // The second click of a double click sets no second point on the same spot.
      if (event.detail > 1) return
      if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > CLICK_SLOP) return
      const box = surface.getBoundingClientRect()
      const at = map.unproject([event.clientX - box.left, event.clientY - box.top])
      setPoints((before) => [...before, [at.lng, at.lat]])
    }
    const swallow = (event: MouseEvent) => event.stopPropagation()
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.stopPropagation()
      setActive(false)
      setPoints([])
    }
    const canvas = map.getCanvas()
    const cursor = canvas.style.cursor
    canvas.style.cursor = "crosshair"
    surface.addEventListener("pointerdown", press, true)
    surface.addEventListener("click", click, true)
    surface.addEventListener("dblclick", swallow, true)
    window.addEventListener("keydown", key, true)
    return () => {
      canvas.style.cursor = cursor
      surface.removeEventListener("pointerdown", press, true)
      surface.removeEventListener("click", click, true)
      surface.removeEventListener("dblclick", swallow, true)
      window.removeEventListener("keydown", key, true)
    }
  }, [map, active])

  return {
    active,
    points,
    toggle: () => {
      setActive((on) => !on)
      setPoints([])
    },
    undo: () => setPoints((before) => before.slice(0, -1)),
  }
}
