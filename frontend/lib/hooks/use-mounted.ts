"use client"

import { useEffect, useState } from "react"

/**
 * False on the server and while hydrating, true from the first effect on: for rendering that
 * must match the server's first. It renders its host once and never again – `useCurrentTime`
 * also says «mounted», but its tick redraws the host each second, and a board that takes longer
 * than that to draw starts over on every tick and never appears.
 */
export function useMounted(): boolean {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  return mounted
}
