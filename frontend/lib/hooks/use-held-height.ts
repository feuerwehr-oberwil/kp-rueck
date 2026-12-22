"use client"

import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react"
import { readJson, writeJson } from "@/lib/utils/safe-storage"

const isHeight = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0

/**
 * Keeps a box as tall as this device last saw it filled, for as long as its content is still
 * read – so a sheet does not open at the height of its loader and then jump to full size.
 *
 * `ref` goes on the filled box, `style` on the box that stands in for it (the same element or its
 * loader). `loading`: the content is out for the first time, not a background re-read. A first
 * visit has no height to hold: the box is its content's. The box's own max-height still applies.
 */
export function useHeldHeight<T extends HTMLElement>(
  storageKey: string,
  loading: boolean,
): { ref: RefObject<T | null>; style: CSSProperties | undefined } {
  const ref = useRef<T>(null)
  const [held] = useState(() => readJson(storageKey, isHeight, undefined))
  const last = useRef(held)

  useEffect(() => {
    const height = ref.current?.offsetHeight
    if (loading || !height) return
    last.current = Math.min(height, window.innerHeight)
    writeJson(storageKey, last.current)
  }, [loading, storageKey])

  // `flexBasis` for a `flex-1` box in a column: its basis beats `height`, and it can still shrink.
  return { ref, style: loading && last.current ? { height: last.current, flexBasis: last.current } : undefined }
}
