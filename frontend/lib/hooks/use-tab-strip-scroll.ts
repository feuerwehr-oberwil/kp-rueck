"use client"

import { type CSSProperties, type RefObject, useEffect, useLayoutEffect, useState } from "react"

/** Width of the edge fade, and the margin a revealed tab keeps from it. */
export const TAB_STRIP_FADE_PX = 24

/**
 * The `scrollLeft` that shows a tab spanning `left`–`right` (content coordinates) whole,
 * `margin` clear of the edges, moving as little as possible. The browser clamps the result,
 * so the first tab lands on 0 and the last on the end, where no fade is drawn.
 */
export function revealScrollLeft(
  span: { left: number; right: number },
  view: { scrollLeft: number; clientWidth: number },
  margin: number,
): number {
  if (span.left - margin < view.scrollLeft) return span.left - margin
  if (span.right + margin > view.scrollLeft + view.clientWidth) return span.right + margin - view.clientWidth
  return view.scrollLeft
}

/**
 * A tab strip that is narrower than its labels (the 420px side panel in French: «Vue
 * d’ensemble · Reconnaissance · Terrain · Chronologie»). The strip scrolls sideways; this
 * keeps the active tab in full view whenever `active` changes, and fades an edge while
 * more tabs wait past it. Where everything fits, nothing scrolls and nothing fades.
 *
 * Give the returned `style` to the scrolling `TabsList`, which needs `overflow-x-auto` and
 * `relative` (the tabs' `offsetLeft` is measured against it).
 */
export function useTabStripScroll(listRef: RefObject<HTMLElement | null>, active: string): CSSProperties | undefined {
  const [edges, setEdges] = useState({ start: false, end: false })

  useLayoutEffect(() => {
    const list = listRef.current
    const tab = list?.querySelector<HTMLElement>('[role="tab"][data-state="active"]')
    if (!list || !tab) return
    list.scrollLeft = revealScrollLeft(
      { left: tab.offsetLeft, right: tab.offsetLeft + tab.offsetWidth },
      list,
      TAB_STRIP_FADE_PX,
    )
  }, [listRef, active])

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const update = () => {
      const start = list.scrollLeft > 1
      const end = list.scrollLeft + list.clientWidth < list.scrollWidth - 1
      setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }))
    }
    update()
    list.addEventListener("scroll", update, { passive: true })
    // The tabs too: a label that grows (the Feld tab's «· Rapport») widens the content, not the list.
    const resize = new ResizeObserver(update)
    resize.observe(list)
    for (const child of list.children) resize.observe(child)
    return () => {
      list.removeEventListener("scroll", update)
      resize.disconnect()
    }
  }, [listRef])

  if (!edges.start && !edges.end) return undefined
  const from = edges.start ? `transparent, #000 ${TAB_STRIP_FADE_PX}px` : "#000"
  const to = edges.end ? `#000 calc(100% - ${TAB_STRIP_FADE_PX}px), transparent` : "#000"
  const mask = `linear-gradient(to right, ${from}, ${to})`
  return { maskImage: mask, WebkitMaskImage: mask }
}
