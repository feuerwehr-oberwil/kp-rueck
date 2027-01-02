import { useEffect, useState, type RefObject } from "react"
import type { Map as MlMap } from "maplibre-gl"
import { inView, type ClientBox, type LatLngPoint } from "@/lib/map-view"

/**
 * How many of `points` lie outside the visible map, where `covers` measures the boxes that lie
 * over it. Counted again whenever the map rests, and when something inside `root` (the map with
 * its chrome) comes, goes or ends its movement – a list that hangs outside `root` too. Keep `points`
 * and `covers` stable; a new `covers` counts again.
 */
export function useOutsideCount(
  map: MlMap | null,
  points: readonly LatLngPoint[],
  root: RefObject<HTMLElement | null>,
  covers: () => ClientBox[],
): number {
  const [count, setCount] = useState(0)
  useEffect(() => {
    const element = root.current
    if (!map || !element) return
    const recount = () => {
      const boxes = covers()
      setCount(points.filter((point) => !inView(map, point, boxes)).length)
    }
    // Markers come and go by the dozen in one frame: one count for all of them.
    let frame = 0
    const soon = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(recount)
    }
    const chrome = new MutationObserver(soon)
    chrome.observe(element, { childList: true, subtree: true })
    document.addEventListener("transitionend", soon)
    document.addEventListener("animationend", soon)
    recount()
    soon() // a list that has just opened gets its place after this effect
    map.on("moveend", recount)
    map.on("resize", recount)
    return () => {
      cancelAnimationFrame(frame)
      chrome.disconnect()
      document.removeEventListener("transitionend", soon)
      document.removeEventListener("animationend", soon)
      map.off("moveend", recount)
      map.off("resize", recount)
    }
  }, [map, points, root, covers])
  return count
}
