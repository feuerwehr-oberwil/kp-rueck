"use client"

import { useEffect, useState } from "react"

/**
 * Hoch cards out of sight in one board column (astra hunt kp-rueck-9, owner pick «Mark beside
 * the count», 13.12.2026). With 20 cards in «Eingegangen» only six show; a Hoch card at the
 * bottom was found only by scrolling. The column header shows «▲ n» for them
 * (droppable-column.tsx); a click jumps to the next one.
 *
 * A card counts as seen while its heading shows whole: number and address
 * (`data-card-title`, draggable-operation.tsx; the priority mark stands beside it).
 */

export interface HiddenCards {
  /** Above the view, in column order – the nearest is the last. */
  above: string[]
  /** Below the view, in column order – the nearest is the first. */
  below: string[]
}

/** Which way the last jump went – the next one keeps it while there is more that way. */
export type JumpDirection = "down" | "up"

const NONE: HiddenCards = { above: [], below: [] }

/** Which cards' title rows `[top, bottom]` are not whole inside the view (viewport pixels). */
export function hiddenOutside(
  titles: ReadonlyArray<{ id: string; top: number; bottom: number }>,
  view: { top: number; bottom: number },
): HiddenCards {
  return {
    above: titles.filter((title) => title.top < view.top).map((title) => title.id),
    below: titles.filter((title) => title.top >= view.top && title.bottom > view.bottom).map((title) => title.id),
  }
}

/**
 * The card a click on the mark goes to, and which way that is: the nearest one in the
 * direction of the last jump, else the nearest one the other way. Keeping the direction walks
 * every hidden card – starting over from «down» each time, three spread Hoch cards with the
 * last one in view made the clicks swap between the other two (Sol review).
 * `skip`: the cards jumps are still scrolling to – clicks before they land go on to the
 * next card each time, not back to one already on its way.
 */
export function nextHidden(
  { above, below }: HiddenCards,
  direction: JumpDirection = "down",
  skip: ReadonlySet<string> = new Set(),
): { id: string; direction: JumpDirection } | undefined {
  const down = below.find((id) => !skip.has(id))
  const up = above.findLast((id) => !skip.has(id))
  if (direction === "up" && up) return { id: up, direction: "up" }
  if (down) return { id: down, direction: "down" }
  return up ? { id: up, direction: "up" } : undefined
}

const same = (a: HiddenCards, b: HiddenCards) =>
  a.above.join() === b.above.join() && a.below.join() === b.below.join()

/**
 * Watches the column body `scroller` and says which of `ids` (in column order) sit outside
 * it. Measures again on scroll, on resize and when cards come, go or change size.
 */
export function useHiddenCards(scroller: HTMLElement | null, ids: readonly string[]): HiddenCards {
  const [hidden, setHidden] = useState<HiddenCards>(NONE)
  const key = ids.join()

  useEffect(() => {
    if (!scroller || !key) {
      setHidden(NONE)
      return
    }
    const wanted = key.split(",")
    let frame = 0
    const update = () => {
      frame = 0
      const box = scroller.getBoundingClientRect()
      const titles = wanted.flatMap((id) => {
        const card = scroller.querySelector<HTMLElement>(`[data-incident-id="${id}"]`)
        if (!card) return []
        const { top, bottom } = (card.querySelector<HTMLElement>("[data-card-title]") ?? card).getBoundingClientRect()
        return [{ id, top, bottom }]
      })
      const next = hiddenOutside(titles, { top: box.top, bottom: box.bottom })
      setHidden((prev) => (same(prev, next) ? prev : next))
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }

    schedule()
    scroller.addEventListener("scroll", schedule, { passive: true })
    const resize = new ResizeObserver(schedule)
    resize.observe(scroller)
    // A card above growing (a crew chip added) pushes the rest down without a scroll –
    // so every card is watched, also those that arrive later (observing twice is a no-op).
    const watchCards = () => {
      for (const card of scroller.querySelectorAll("[data-incident-id]")) resize.observe(card)
    }
    watchCards()
    const mutations = new MutationObserver(() => {
      watchCards()
      schedule()
    })
    mutations.observe(scroller, { childList: true, subtree: true })
    return () => {
      if (frame) cancelAnimationFrame(frame)
      scroller.removeEventListener("scroll", schedule)
      resize.disconnect()
      mutations.disconnect()
    }
  }, [scroller, key])

  return key ? hidden : NONE
}
