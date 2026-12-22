"use client"

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react"
import { Sheet, SheetContent } from "@/components/ui/sheet"
import { useIsMobile } from "@/components/ui/use-mobile"
import { surfaceShowsStep } from "@/components/ui/surface-step"
import { cn } from "@/lib/utils"

/**
 * Live height of the page's footer toolbar, as a CSS length for
 * `overlayOffset`. The footer's height depends on its content and padding
 * (and can change with viewport width), so a hard-coded offset lets docked
 * sheets slide underneath it and clip — measure instead. Measured before the
 * sheet's first paint (layout effect): the sheet rises from behind the footer's
 * top edge and is clipped there, so a first frame at a guessed offset would show.
 * `undefined` on a page without a footer (/feld): there the sheet stands on the screen's edge.
 */
export function useFooterOffset(active: boolean): string | undefined {
  const [offset, setOffset] = useState<string>()
  useLayoutEffect(() => {
    if (!active) return
    const measure = () => {
      const footer = document.querySelector("footer")
      setOffset(footer ? `${Math.ceil(footer.getBoundingClientRect().height)}px` : undefined)
    }
    measure()
    window.addEventListener("resize", measure)
    return () => window.removeEventListener("resize", measure)
  }, [active])
  return offset
}

/**
 * Marks portalled content that belongs to an open footer sheet.
 *
 * Same problem `lib/toast-layer.ts` solves for toasts: a suggestion list or a
 * picker rendered by something *inside* the sheet lands at the end of `<body>`,
 * so every "did that click land outside?" test says yes and the sheet dismisses
 * itself — taking the half-filled form with it. Put this on the portalled
 * content and the sheet counts it as its own.
 *
 * Only needed for NON-modal layers. A modal one (a Radix dialog) locks the
 * body's pointer events, which the sheet already reads as "not mine" — see
 * `isAboveModalLayer`.
 */
export const SHEET_LAYER_ATTR = "data-sheet-layer"

/**
 * Is a modal layer stacked above us right now?
 *
 * Radix sets `pointer-events: none` on `<body>` for the duration of a modal
 * layer and uses that same flag internally to stop the layers underneath
 * reacting to outside interactions. The footer sheet's own document listener
 * (below) is hand-rolled, so it has to make the same check itself — otherwise
 * dropping a pin on the map picker, or clicking its backdrop, closes the sheet
 * the picker was opened from.
 */
function isAboveModalLayer(): boolean {
  return document.body.style.pointerEvents === "none"
}

/**
 * Everything a click can land on without meaning "dismiss the sheet": the
 * panel itself, the footer toolbar it docks above (which stays live — that is
 * the whole point of the non-modal shape), and any portalled layer tagged as
 * belonging to it.
 *
 * `Element`, not `HTMLElement`: the icons inside a suggestion row are `<svg>`
 * nodes. Both support `closest`, so this still walks up to the container.
 */
function isOwnLayer(target: Element): boolean {
  return Boolean(
    target.closest('[data-slot="sheet-content"]') ||
      target.closest(`[${SHEET_LAYER_ATTR}]`) ||
      target.closest("footer"),
  )
}

interface FooterSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
  className?: string
  style?: CSSProperties
  /**
   * Desktop-only extra guard: return true to KEEP the sheet open when an
   * outside interaction targets `target` (e.g. a nested dialog is open). The
   * footer toolbar is always guarded — this is for additional cases.
   */
  shouldPreventClose?: (target: HTMLElement) => boolean
  ref?: Ref<HTMLDivElement>
  /** The sheet's name as a work surface: a picker opened from it (the Fahrer of a vehicle, the
   *  enlarged QR) replaces its content as a step instead of opening a dialog over it. Desk only. */
  surface?: string
}

/**
 * A bottom-docked "footer sheet" — the command post's secondary panels
 * (Fahrzeugstatus, Druckoptionen, QR-Freigaben) that dock above the footer
 * toolbar on desktop but become normal modal bottom-sheets on mobile.
 *
 * Encapsulates the mobile/desktop branching that had been retyped in every
 * footer sheet: on desktop it's a non-modal sheet offset by the measured
 * footer height with no close button, and clicks on the footer toolbar don't dismiss
 * it; on mobile it's a plain modal sheet. A page without a footer (/feld on a tablet or a
 * sideways phone) has no button to close it again, so there the sheet shows its ✕. Pass `shouldPreventClose` for the
 * one-off "a nested dialog is open" cases.
 */
export function FooterSheet({ open, onOpenChange, children, className, style, shouldPreventClose, surface, ref }: FooterSheetProps) {
  const isMobile = useIsMobile()
  const footerOffset = useFooterOffset(open && !isMobile)

  /**
   * The click that closes the sheet must not also hit the board.
   *
   * A desktop footer sheet is deliberately NON-modal — the footer toolbar stays
   * usable and the board stays legible behind it — but non-modal also means
   * nothing absorbs the pointer, so the click that dismissed the sheet went
   * straight on to open whatever kanban card was underneath. One click, two
   * actions, and the second one was never asked for.
   *
   * It also does the closing. A non-modal Radix dialog leaves the page fully
   * live — the outside pointerdown was reaching the board and dismissing
   * nothing, so a click on a card opened the card AND left the sheet standing.
   * Now the same click closes the sheet and stops there.
   *
   * The listener lives for the component's whole life rather than only while
   * `open`: the closing happens on `pointerdown`, the `click` follows
   * afterwards, and an `open`-scoped listener would already be gone by then.
   */
  const swallowNextClick = useRef(false)
  const guard = useRef({ open, isMobile, shouldPreventClose, onOpenChange })
  guard.current = { open, isMobile, shouldPreventClose, onOpenChange }

  useEffect(() => {
    const isOutside = (target: HTMLElement | null) => {
      const { open: isOpen, isMobile: onPhone, shouldPreventClose: prevent } = guard.current
      if (!isOpen || onPhone || !target) return false
      if (isOwnLayer(target) || isAboveModalLayer()) return false
      if (prevent?.(target)) return false
      // A picker open as a step inside the sheet is answered with its own buttons.
      const content = document.querySelector('[data-slot="sheet-content"][data-docked]')
      if (content && surfaceShowsStep(content)) return false
      return true
    }

    // The swallow belongs to ONE gesture. The closing pointerdown usually lands on
    // the backdrop, which unmounts under the pointer — so the press and the release
    // hit different elements and the browser sends no click at all. A flag left
    // armed then ate the NEXT click: «Dienstzeiten» clicked to close, clicked again
    // to reopen, and nothing happened until a third click.
    const onPointerDown = (event: PointerEvent) => {
      swallowNextClick.current = false
      if (!isOutside(event.target as HTMLElement | null)) return
      swallowNextClick.current = true
      guard.current.onOpenChange(false)
    }
    const onPointerUp = () => {
      // A click, if one comes, is dispatched right after this release, in the same task.
      if (swallowNextClick.current) setTimeout(() => (swallowNextClick.current = false), 0)
    }
    const onClick = (event: MouseEvent) => {
      if (!swallowNextClick.current) return
      swallowNextClick.current = false
      event.preventDefault()
      event.stopPropagation()
    }

    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("pointerup", onPointerUp, true)
    document.addEventListener("click", onClick, true)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("pointerup", onPointerUp, true)
      document.removeEventListener("click", onClick, true)
    }
  }, [])

  return (
    <Sheet modal={isMobile} open={open} onOpenChange={onOpenChange}>
      <SheetContent
        ref={ref}
        side="bottom"
        // The last measured offset outlives a turn to portrait, where the sheet is a phone sheet.
        hideCloseButton={!isMobile && !!footerOffset}
        overlayOffset={isMobile ? undefined : footerOffset}
        // Desktop: stop at the notification sidebar's edge instead of sliding
        // underneath it. The sidebar publishes its width as a root CSS var
        // while open (persistent-notification-sidebar.tsx); 0px otherwise, so
        // this is a no-op when the sidebar is closed. Backdrop follows too, so
        // the sidebar is neither dimmed nor covered — side by side, sane z.
        rightInset={isMobile ? undefined : "var(--notification-sidebar-width, 0px)"}
        nonModal={!isMobile}
        surface={isMobile ? undefined : surface}
        // Every footer sheet pads its content px-6 py-4 and its header is the title line in it:
        // on a phone the ✕'s plate mirrors that title, 24px in, on its line, and the header
        // (already 24px in) keeps the plate + 8px clear (globals.css).
        className={cn(isMobile && "[--close-centre:30px] [--close-edge:1.5rem] [--head-clear:2.75rem]", className)}
        style={style}
        onInteractOutside={
          isMobile
            ? undefined
            : (e) => {
                const target = e.target as HTMLElement
                if (isOwnLayer(target) || isAboveModalLayer() || shouldPreventClose?.(target)) {
                  e.preventDefault()
                }
              }
        }
      >
        {children}
      </SheetContent>
    </Sheet>
  )
}
