"use client"

import { useSyncExternalStore } from "react"

/**
 * How much larger the wall map (`/display/map`) is drawn on a window of this size: 1 up to a
 * laptop, 1.5 on a 1920 px wall (labels 18 px), 2 at 2560 px (24 px) – read from across a room.
 * In quarter steps, so dragging a window's edge does not rebuild the map's tiles on every frame.
 * 640, not 720: a 1080p wall that still shows the browser's own bars gets the full 1.5.
 */
export function wallScale(width: number, height: number): number {
  return Math.max(1, Math.round(Math.min(width / 1280, height / 640) * 4) / 4)
}

const subscribe = (onChange: () => void) => {
  window.addEventListener("resize", onChange)
  return () => window.removeEventListener("resize", onChange)
}

/** `wallScale` of the window, live. */
export function useWallScale(): number {
  return useSyncExternalStore(subscribe, () => wallScale(window.innerWidth, window.innerHeight), () => 1)
}
