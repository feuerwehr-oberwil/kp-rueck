"use client"

import { useEffect, useRef, type RefObject } from "react"

/** The part of a MapLibre map this hook drives. */
interface PixelRatioMap {
  setPixelRatio(ratio: number): void
}

/**
 * Keeps a map sharp that a CSS transform enlarges `enlarged` times (the wall map): its canvas gets
 * that many more pixels, again after the window changes size or screen. A map that was never
 * enlarged is left alone – a fixed ratio would stop MapLibre from following the screen's own.
 *
 * `instance` changes with every new map in `mapRef` (null while there is none).
 */
export function useEnlargedCanvas(mapRef: RefObject<PixelRatioMap | null>, instance: number | null, enlarged: number): void {
  const touched = useRef(false)
  useEffect(() => {
    if (instance === null || (enlarged === 1 && !touched.current)) return
    touched.current = true
    const apply = () => mapRef.current?.setPixelRatio(window.devicePixelRatio * enlarged)
    apply()
    window.addEventListener("resize", apply)
    return () => window.removeEventListener("resize", apply)
  }, [mapRef, instance, enlarged])
}
