'use client'

import * as React from 'react'
import * as SheetPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'

import { cn } from '@/lib/utils'
import { ignoreToastLayer } from '@/lib/toast-layer'
import { openHoleOver } from '@/lib/backdrop-hole'
import { OVERLAY_CLASS } from '@/components/ui/overlay'
import { CloseLabel, CORNER_CLOSE_CLASS } from '@/components/ui/dialog'
import { ReturnFocus } from '@/components/ui/return-focus'
import { useSurfaceStepHost } from '@/components/ui/surface-step'
import { registerBottomSheet, scheduleSheetTop } from '@/lib/viewport-insets'
import {
  HANDLE_SELECTOR,
  NO_DRAG_SELECTOR,
  SNAP_MS,
  anyScrolled,
  canStartSwipe,
  dragOffset,
  releaseVelocity,
  shouldDismiss,
  swipeIntent,
} from '@/lib/sheet-swipe'

/** Whether the open Sheet is modal – SheetContent picks its motion by it (see there). */
const SheetModalContext = React.createContext(true)
/** The Sheet's `open` prop – the non-modal backdrop fades by it (an uncontrolled Sheet: open). */
const SheetOpenContext = React.createContext(true)

function Sheet({ modal = true, ...props }: React.ComponentProps<typeof SheetPrimitive.Root>) {
  return (
    <SheetModalContext.Provider value={modal}>
      <SheetOpenContext.Provider value={props.open ?? true}>
        <SheetPrimitive.Root data-slot="sheet" modal={modal} {...props} />
      </SheetOpenContext.Provider>
    </SheetModalContext.Provider>
  )
}

/** Non-modal backdrops on screen right now (closing ones included). */
let mountedNonModalBackdrops = 0

/**
 * The backdrop of a non-modal sheet (a plain div – Radix draws no overlay for those).
 *
 * It fades with the panel (globals.css «Panel motion»), except when it arrives while another
 * one is still up: a SWITCH, footer pill to footer pill. The board is dimmed already, so a
 * fade from clear would blink it; the closing sheet and its backdrop leave at once instead
 * (globals.css), and the new panel rises over a backdrop that never moved.
 */
function NonModalBackdrop({ className, style, ref, passThrough }: {
  className: string
  style?: React.CSSProperties
  /** Radix's Presence watches this node's animation to know when the exit fade is over. */
  ref?: React.Ref<HTMLDivElement>
  /** Selector of what may still be grabbed through the backdrop (lib/backdrop-hole.ts). */
  passThrough?: string
}) {
  const open = React.useContext(SheetOpenContext)
  // Read once per open: this div mounts with every opening (Radix's Portal) and leaves after it.
  const [bySwitch] = React.useState(() => mountedNonModalBackdrops > 0)
  React.useLayoutEffect(() => {
    mountedNonModalBackdrops++
    return () => {
      mountedNonModalBackdrops--
    }
  }, [])
  // Mounts with every opening and leaves after it, like the div: the hole lives exactly as long.
  const setRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      if (typeof ref === 'function') ref(node)
      else if (ref) ref.current = node
      const close = node && passThrough ? openHoleOver(node, passThrough) : undefined
      return () => {
        close?.()
        if (typeof ref === 'function') ref(null)
        else if (ref) ref.current = null
      }
    },
    [ref, passThrough],
  )
  return (
    <div
      ref={setRef}
      data-slot="sheet-overlay"
      data-nonmodal=""
      data-state={open ? 'open' : 'closed'}
      data-arrival={bySwitch ? 'switch' : undefined}
      className={className}
      style={style}
    />
  )
}

/**
 * The clip a docked bottom sheet (a desktop footer sheet, the Aufträge sheet) rises inside: a
 * fixed box from the top of the screen down to the sheet's resting edge (the top of the footer
 * toolbar), left of the notification sidebar. `contain: paint` makes it the sheet's containing
 * block and clips everything past that edge, so the sheet moves only by `translate`
 * (globals.css «Panel motion») and the clip itself never moves.
 *
 * The clip used to be an animated `clip-path` on the sheet, next to the animated `translate`.
 * The browser runs the translate on the compositor and the clip-path on the main thread, so
 * while the main thread was busy (the board re-rendering on open/close) the sheet already stood
 * at its end position with the clip of an earlier frame: for one frame its head («Links & QR»)
 * was drawn over the toolbar (recording, 19.11.2026). A static box clip cannot fall behind.
 *
 * Radix's Portal watches THIS node for the exit (it is the Portal's child): `data-state=closed`
 * runs a hold animation of the panel's length (globals.css), so the sheet inside can sink before
 * both unmount. Takes no pointer events itself; the sheet inside takes them.
 */
function EdgeFrame({ bottom, right, elevated, children, ref }: {
  bottom?: string
  right?: string
  elevated: boolean
  children: React.ReactNode
  ref?: React.Ref<HTMLDivElement>
}) {
  const open = React.useContext(SheetOpenContext)
  return (
    <div
      ref={ref}
      data-slot="sheet-edge-frame"
      data-state={open ? 'open' : 'closed'}
      className={cn('pointer-events-none fixed inset-0 [contain:paint]', elevated ? 'z-elevated' : 'z-overlay')}
      style={{ bottom, right }}
    >
      {children}
    </div>
  )
}

function SheetTrigger({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

function SheetOverlay({
  className,
  overlayOffset,
  rightInset,
  elevated,
  nonModal,
  passThrough,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Overlay> & {
  overlayOffset?: string
  /** CSS length keeping the overlay (and, via SheetContent, a bottom sheet)
   *  clear of a right-side panel — e.g. the open notification sidebar. */
  rightInset?: string
  elevated?: boolean
  nonModal?: boolean
  /** Non-modal only: what may be grabbed through the backdrop (lib/backdrop-hole.ts). */
  passThrough?: string
}) {
  // For non-modal sheets, use a simple div backdrop instead of Radix Overlay.
  //
  // It ABSORBS the pointer (`pointer-events-auto`), and its `bottom` stops at
  // the footer toolbar — which is the whole shape of a footer sheet: the
  // toolbar underneath stays live, everything the backdrop dims does not. It
  // used to be `pointer-events-none`, so the dimmed board still lit up its
  // hover states and handed clicks through to cards nobody was aiming at.
  // `passThrough` opens it over ONE element under the pointer (the Aufträge sheet: a board
  // card, to drag onto an Auftrag) – lib/backdrop-hole.ts.
  if (nonModal) {
    return (
      <NonModalBackdrop
        ref={props.ref}
        passThrough={passThrough}
        className={cn(
          'fixed inset-0',
          OVERLAY_CLASS,
          elevated ? 'z-elevated' : 'z-overlay',
          className,
        )}
        style={
          overlayOffset || rightInset
            ? {
                ...(overlayOffset ? { bottom: overlayOffset } : undefined),
                ...(rightInset ? { right: rightInset } : undefined),
              }
            : undefined
        }
      />
    )
  }

  return (
    <SheetPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn(
        // NO exit animation — see the note in dialog.tsx. Measured on a closed
        // mobile sheet: overlay `closed`, the full 375x667 viewport, inline and
        // computed `pointer-events: auto`, still mounted 300ms after dismissal.
        'data-[state=open]:animate-in data-[state=open]:fade-in-0 fixed inset-0',
        OVERLAY_CLASS,
        elevated ? 'z-elevated' : 'z-overlay',
        className,
      )}
      style={
        overlayOffset || rightInset
          ? {
              ...(overlayOffset ? { bottom: overlayOffset } : undefined),
              ...(rightInset ? { right: rightInset } : undefined),
            }
          : undefined
      }
      {...props}
    />
  )
}

/** Every vertical scroller from `from` up to AND including the sheet (lib/sheet-swipe.ts rule 1):
 *  a list nested in the body, the body itself, a sheet that scrolls itself. */
function scrollersWithin(from: Element | null, sheet: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = []
  for (let node = from; node; node = node.parentElement) {
    if (node instanceof HTMLElement) {
      const oy = getComputedStyle(node).overflowY
      if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight) out.push(node)
    }
    if (node === sheet) break
  }
  return out
}

/** Is the press inside a sideways scroller with room (a chip row)? Its first move is often a
 *  pixel down, and claiming it would kill the row's pan for the whole touch. */
function inSidewaysScroller(from: Element | null, sheet: HTMLElement): boolean {
  for (let node = from; node && node !== sheet; node = node.parentElement) {
    if (!(node instanceof HTMLElement)) continue
    const ox = getComputedStyle(node).overflowX
    if ((ox === 'auto' || ox === 'scroll') && node.scrollWidth > node.clientWidth) return true
  }
  return false
}

const scrollTops = (scrollers: HTMLElement[]) => scrollers.map((s) => s.scrollTop)

/** How long after the release the pull's own click can still arrive. */
const SWALLOW_MS = 400

/** After a pull that engaged, the click the press ends in (on the row it started on) is not a
 *  tap: swallow it once, in the capture phase, before the row hears it. Only a click inside the
 *  sheet, only within `SWALLOW_MS` of the release (event time, no timer), and only until the
 *  next press or key – a deliberate tap right after a snap-back is a tap. iOS often sends no
 *  click after a moved touch; a later screen-reader activation is then let through. Returns the
 *  disarm (the sheet's detach calls it). */
function swallowNextClick(sheet: HTMLElement, releasedAt: number): () => void {
  const swallow = (e: MouseEvent) => {
    // a click with no press behind it (`detail` 0: a script, a screen reader's activation) is
    // not the pull's
    if (e.detail === 0 || e.timeStamp - releasedAt > SWALLOW_MS) return done()
    if (!(e.target instanceof Node) || !sheet.contains(e.target)) return
    e.preventDefault()
    e.stopPropagation()
    done()
  }
  const done = () => {
    window.removeEventListener('click', swallow, true)
    window.removeEventListener('pointerdown', done, true)
    window.removeEventListener('keydown', done, true)
  }
  window.addEventListener('click', swallow, true)
  window.addEventListener('pointerdown', done, true)
  window.addEventListener('keydown', done, true)
  return done
}

/**
 * Swipe-to-dismiss on a phone bottom sheet — the DOM half of lib/sheet-swipe.ts (the rules are
 * documented there). Native touch listeners rather than pointer events: a pull that starts over
 * a scroller has to be able to claim the gesture (`preventDefault` on a non-passive touchmove)
 * before the browser turns it into an overscroll and cancels the pointer. Mouse users keep the ✕
 * and the backdrop. Returns the cleanup.
 */
function attachSwipe(el: HTMLElement, requestClose: () => void): () => void {
  type Drag = {
    id: number
    x0: number
    y0: number
    /** every scroller the press started inside (none on the header) */
    scrollers: HTMLElement[]
    engaged: boolean
    offset: number
    samples: { y: number; t: number }[]
  }
  let drag: Drag | null = null
  let disarmSwallow = () => {}
  let snapTimer: ReturnType<typeof setTimeout> | undefined
  const reducedMotion = () =>
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const settle = (animate: boolean) => {
    clearTimeout(snapTimer)
    el.style.transition = animate ? `transform ${SNAP_MS}ms ease-out` : 'none'
    el.style.transform = ''
    snapTimer = setTimeout(() => {
      el.style.transition = ''
      scheduleSheetTop()
    }, animate ? SNAP_MS : 0)
  }
  const touchOf = (e: TouchEvent, id: number) =>
    Array.from(e.changedTouches).find((t) => t.identifier === id) ?? null

  const onStart = (e: TouchEvent) => {
    if (e.touches.length !== 1) {
      if (drag?.engaged) settle(!reducedMotion())
      drag = null
      return
    }
    const target = e.target instanceof Element ? e.target : null
    const onHandle = !!target?.closest(HANDLE_SELECTOR)
    const scrollers = onHandle ? [] : scrollersWithin(target, el)
    const ok = canStartSwipe({
      onField: !!target?.closest(NO_DRAG_SELECTOR),
      onHandle,
      inSidewaysScroller: !onHandle && inSidewaysScroller(target, el),
      scrollTops: scrollTops(scrollers),
    })
    if (!ok) return
    const t = e.touches[0]
    drag = {
      id: t.identifier, x0: t.clientX, y0: t.clientY, scrollers, engaged: false, offset: 0,
      samples: [{ y: t.clientY, t: e.timeStamp }],
    }
  }

  const onMove = (e: TouchEvent) => {
    const d = drag
    if (!d) return
    const t = touchOf(e, d.id)
    if (!t) return
    const dx = t.clientX - d.x0
    const dy = t.clientY - d.y0
    if (!d.engaged) {
      const intent = swipeIntent(dx, dy)
      if (intent === 'reject') { drag = null; return }
      // a downward pull from the top of the content: claim it before the browser overscrolls
      if (dy > 0 && e.cancelable) e.preventDefault()
      if (intent === 'pending') return
      // the content may have moved under the finger since the press
      if (anyScrolled(scrollTops(d.scrollers))) { drag = null; return }
      d.engaged = true
      clearTimeout(snapTimer)
      el.style.transition = 'none'
    }
    if (e.cancelable) e.preventDefault()
    d.offset = dragOffset(dy)
    d.samples.push({ y: t.clientY, t: e.timeStamp })
    if (d.samples.length > 12) d.samples.shift()
    el.style.transform = `translateY(${d.offset}px)`
  }

  const onEnd = (e: TouchEvent) => {
    const d = drag
    if (!d || !touchOf(e, d.id)) return
    drag = null
    if (!d.engaged) return
    if (shouldDismiss(d.offset, releaseVelocity(d.samples))) {
      // straight back into place, then ask: a guarded `onOpenChange` (unsaved changes) may keep
      // the sheet open, and then it must be standing where it was
      settle(false)
      requestClose()
    } else {
      settle(!reducedMotion())
    }
    // The pull may have started on a row: the click it ends in is not a tap on that row. Armed
    // after `requestClose`, whose own click on the hidden close must go through.
    disarmSwallow()
    disarmSwallow = swallowNextClick(el, e.timeStamp)
  }

  const onCancel = (e: TouchEvent) => {
    const d = drag
    if (!d || !touchOf(e, d.id)) return
    drag = null
    if (d.engaged) settle(!reducedMotion())
  }

  el.addEventListener('touchstart', onStart, { passive: true })
  el.addEventListener('touchmove', onMove, { passive: false })
  el.addEventListener('touchend', onEnd)
  el.addEventListener('touchcancel', onCancel)
  return () => {
    clearTimeout(snapTimer)
    disarmSwallow()
    el.removeEventListener('touchstart', onStart)
    el.removeEventListener('touchmove', onMove)
    el.removeEventListener('touchend', onEnd)
    el.removeEventListener('touchcancel', onCancel)
  }
}

function SheetContent({
  className,
  children,
  side = 'right',
  hideCloseButton = false,
  overlayOffset,
  rightInset,
  elevated = false,
  nonModal = false,
  backdropPassThrough,
  swipeToClose = true,
  onInteractOutside,
  onOpenAutoFocus,
  onEscapeKeyDown,
  surface,
  style,
  ref,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & {
  /** Names a work surface (a footer sheet): a picker opened while it is on top opens inside
   *  it as a step, and Esc then goes back instead of closing (surface-step.tsx). */
  surface?: string
  side?: 'top' | 'right' | 'bottom' | 'left'
  hideCloseButton?: boolean
  overlayOffset?: string
  /** Keeps a bottom sheet AND its backdrop clear of a right-side panel (the
   *  open notification sidebar) so the two sit side by side instead of the
   *  sheet sliding underneath. CSS length; only applied to `side="bottom"`. */
  rightInset?: string
  elevated?: boolean
  nonModal?: boolean
  /** A non-modal sheet's backdrop lets the pointer through onto what this selector matches –
   *  the Aufträge sheet: a board card, to drag it onto an Auftrag (lib/backdrop-hole.ts). */
  backdropPassThrough?: string
  /**
   * Phone bottom sheets: a grip at the top and swipe-down-to-close (lib/sheet-swipe.ts). On by
   * default — it is what the shape promises. The close goes through Radix, i.e. through the
   * caller's `onOpenChange`, so a form guarding that (useUnsavedChangesWarning) asks instead of
   * closing. `false` for a surface that owns the vertical gesture itself.
   */
  swipeToClose?: boolean
}) {
  const isBottom = side === 'bottom'
  // A non-modal sheet on the bottom or right comes out from behind the edge it stands on and
  // goes back behind it, clipped there (globals.css «Panel motion»): a desktop footer sheet
  // rises from behind the toolbar instead of being drawn across it. It may leave with an exit
  // animation because nothing locks the page meanwhile and the closed panel takes no clicks.
  // A MODAL sheet keeps the enter-only slide: while its exit ran, Radix's body lock would still
  // be on and the backdrop gone (dialog.tsx), so it unmounts at once.
  const modal = React.useContext(SheetModalContext)
  const edgeClip = !modal && (side === 'bottom' || side === 'right')
  // A desktop footer sheet is docked above the toolbar (offset, non-modal): no keyboard to
  // stand on, no grip, no swipe — a mouse has the ✕ and the backdrop.
  const docked = isBottom && (!!overlayOffset || nonModal)
  const swipe = isBottom && !docked && swipeToClose
  const phoneSheet = isBottom && !docked

  // A phone sheet never raises the keyboard by itself: Radix would focus the first field, and
  // on a phone that is half the screen gone before the operator chose a field. Focus goes to
  // the sheet (keyboard users Tab on from there); a caller's own handler still wins.
  const handleOpenAutoFocus = React.useCallback(
    (event: Event) => {
      onOpenAutoFocus?.(event)
      if (!phoneSheet || event.defaultPrevented) return
      event.preventDefault()
      if (event.target instanceof HTMLElement) event.target.focus({ preventScroll: true })
    },
    [onOpenAutoFocus, phoneSheet],
  )
  const closeRef = React.useRef<HTMLButtonElement | null>(null)
  const step = useSurfaceStepHost(surface)

  // One callback ref does the per-mount work: Radix mounts the Content only while open, so
  // this is exactly «while the sheet is on screen».
  const attach = React.useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || !isBottom) return
      const unregister = registerBottomSheet(node)
      const detach = swipe ? attachSwipe(node, () => closeRef.current?.click()) : undefined
      return () => {
        detach?.()
        unregister()
      }
    },
    [isBottom, swipe],
  )
  const mergedRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      const cleanup = attach(node)
      if (typeof ref === 'function') ref(node)
      else if (ref) ref.current = node
      return () => {
        cleanup?.()
        if (typeof ref === 'function') ref(null)
        else if (ref) ref.current = null
      }
    },
    [attach, ref],
  )

  // An edge-clipped bottom sheet stands in an EdgeFrame that does the clip and the offsets;
  // inside it the sheet sits on the frame's bottom edge.
  const framed = edgeClip && isBottom
  const content = (
    <SheetPrimitive.Content
      ref={mergedRef}
      data-slot="sheet-content"
      data-side={side}
      data-docked={docked ? '' : undefined}
      data-swipe={swipe ? '' : undefined}
      data-edge-clip={edgeClip ? '' : undefined}
      // Dismissing a toast must never dismiss the slide-up behind it; any
      // other outside interaction still reaches the caller's own guard.
      onInteractOutside={ignoreToastLayer((event) => {
        if (step.stepOpen()) event.preventDefault()
        else onInteractOutside?.(event)
      })}
      onEscapeKeyDown={(event) => {
        if (!step.onEscapeKeyDown(event)) onEscapeKeyDown?.(event)
      }}
      onOpenAutoFocus={handleOpenAutoFocus}
      className={cn(
        // One duration and curve for every panel (`--motion-panel`). A modal sheet slides in
        // and has no slide-out: the closed Content was measured lingering over 375x587 with
        // `pointer-events: auto` for the full exit, and the panel has to leave with its
        // backdrop, or the board shows through under a still-sliding sheet. The edge-clipped
        // non-modal sheets animate both ways from globals.css instead of these classes. No
        // `transition` on top: the motion is the keyframes alone, nothing eases besides them.
        // In an EdgeFrame `fixed` places it in the frame (its containing block), and the frame
        // passes the pointer through, so the sheet takes it back.
        'bg-background fixed flex flex-col gap-4 shadow-lg',
        framed && 'pointer-events-auto',
        !edgeClip &&
          'data-[state=open]:animate-in data-[state=open]:duration-(--motion-panel) data-[state=open]:ease-(--ease-panel)',
        elevated ? 'z-elevated' : 'z-overlay',
        side === 'right' &&
          cn(!edgeClip && 'data-[state=open]:slide-in-from-right', 'inset-y-0 right-0 h-full w-3/4 border-l sm:max-w-sm'),
        side === 'left' &&
          'data-[state=open]:slide-in-from-left inset-y-0 left-0 h-full w-3/4 border-r sm:max-w-sm',
        side === 'top' &&
          'data-[state=open]:slide-in-from-top inset-x-0 top-0 h-auto border-b',
        side === 'bottom' &&
          cn(!edgeClip && 'data-[state=open]:slide-in-from-bottom', 'inset-x-0 bottom-0 h-auto border-t rounded-t-lg outline-none'),
        className,
      )}
      // Merge instead of letting a caller-provided `style` (even undefined,
      // spread via props) clobber the computed footer offset — that exact
      // clobbering made bottom sheets render flush to the viewport and clip
      // behind the footer toolbar.
      style={{
        ...(side === 'bottom' && overlayOffset && !framed ? { bottom: overlayOffset } : undefined),
        // An undocked bottom sheet sits on `bottom-0`; while a keyboard is up globals.css
        // moves it into the visible band (`top: --vv-top; height: --vv-height`), footer on
        // the keys. Not inline: an inline `bottom` would beat that rule. lib/viewport-insets.ts.
        ...(side === 'bottom' && rightInset && !framed ? { right: rightInset } : undefined),
        ...style,
      }}
      {...props}
    >
      {swipe && (
        <div
          data-slot="sheet-grip"
          aria-hidden="true"
          className="absolute inset-x-0 top-0 z-raised flex h-5 touch-none items-start justify-center pt-2"
        >
          <span className="bg-muted-foreground/30 h-1 w-10 rounded-full" />
        </div>
      )}
      {children}
      <ReturnFocus />
      {swipe && (
        // What the swipe presses: the close goes through Radix → the caller's onOpenChange.
        <SheetPrimitive.Close ref={closeRef} hidden tabIndex={-1} aria-hidden="true" data-slot="sheet-swipe-close" />
      )}
      {!hideCloseButton && (
        <SheetPrimitive.Close data-slot="sheet-close" className={CORNER_CLOSE_CLASS}>
          <X />
          <CloseLabel />
        </SheetPrimitive.Close>
      )}
      {step.slot}
    </SheetPrimitive.Content>
  )

  return (
    <SheetPortal>
      <SheetOverlay overlayOffset={overlayOffset} rightInset={rightInset} elevated={elevated} nonModal={nonModal} passThrough={backdropPassThrough} />
      {framed ? (
        <EdgeFrame bottom={overlayOffset} right={rightInset} elevated={elevated}>
          {content}
        </EdgeFrame>
      ) : (
        content
      )}
    </SheetPortal>
  )
}

/**
 * The head of a sheet, and below 768px the ONE head frame of a phone sheet (phone sweep 24.11.2026
 * #30, KP Front's `.ip-head`): the title 24px from the side and 16px from the top, no hairline under it,
 * the title at SheetTitle's own size. Its end keeps clear of the ✕ (globals.css), whose plate
 * stands 24px from the other edge. A phone sheet passes it no inset, border or title size: put
 * it straight into a `gap-0 p-0` SheetContent and let a `SheetBody` (`px-6`) scroll under it.
 */
function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-header"
      // globals.css keys the ✕'s place on it: a header with a className of its own is not the frame
      data-frame={className ? undefined : ''}
      // The frame below 768px; a desktop side sheet keeps its p-4. Only without a className: a
      // caller's `p-0` would not beat the `max-md:` variants.
      className={cn('flex flex-col gap-1.5 p-4', !className && 'max-md:px-6 max-md:pb-3', className)}
      {...props}
    />
  )
}

/**
 * The scrolling middle of a sheet with a fixed head and a footer that must stay on screen
 * (a form: «Abbrechen» / «Speichern» above the keyboard). Give the SheetContent a max height
 * (`modal-h-tall`) and `gap-0`; this takes what is left and scrolls.
 */
function SheetBody({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-body"
      // `relative`: sr-only labels inside are absolute and must be clipped with this scroller.
      className={cn('relative min-h-0 flex-1 overflow-y-auto overscroll-contain', className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn('mt-auto flex flex-col gap-2 p-4', className)}
      {...props}
    />
  )
}

/** A sheet's title. It wraps inside its head, never under the ✕: `break-words` splits a word
 *  that is wider than the line – an unbreakable address (owner, sign-off 24.11.2026). */
function SheetTitle({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn('text-foreground font-semibold break-words', className)}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn('text-muted-foreground text-sm', className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetBody,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
