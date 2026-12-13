"use client"

import { useEffect, useState } from "react"

/**
 * Hoch cards out of sight in one board column (astra hunt kp-rueck-9, owner pick «Mark beside
 * the count», 13.12.2026). With 20 cards in «Eingegangen» only six show; a Hoch card at the
 * bottom was found only by scrolling. The column header shows «▲ n» for them
 * (droppable-column.tsx); a click jumps to the next one.
 *
 * A card counts as seen while its title row shows: the address and the priority mark.
 */

/** The top of a card that must be inside the column's view: its title row. */
export const TITLE_ROW_PX = 40

export interface HiddenCards {
  /** Above the view, in column order – the nearest is the last. */
  above: string[]
  /** Below the view, in column order – the nearest is the first. */
  below: string[]
}

const NONE: HiddenCards = { above: [], below: [] }

/** Which cards' title rows are outside the view `[top, bottom]` (viewport pixels). */
export function hiddenOutside(
  cards: ReadonlyArray<{ id: string; top: number }>,
  view: { top: number; bottom: number },
): HiddenCards {
  return {
    above: cards.filter((card) => card.top < view.top).map((card) => card.id),
    below: cards.filter((card) => card.top + TITLE_ROW_PX > view.bottom).map((card) => card.id),
  }
}

/** The card a click on the mark goes to: the next one down, else the nearest one up. */
export function nextHidden({ above, below }: HiddenCards): string | undefined {
  return below[0] ?? above.at(-1)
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
      const cards = wanted.flatMap((id) => {
        const card = scroller.querySelector<HTMLElement>(`[data-incident-id="${id}"]`)
        return card ? [{ id, top: card.getBoundingClientRect().top }] : []
      })
      const next = hiddenOutside(cards, { top: box.top, bottom: box.bottom })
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
