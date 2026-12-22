'use client'

import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { cn } from '@/lib/utils'
import { ignoreToastLayer } from '@/lib/toast-layer'
import { OVERLAY_CLASS } from '@/components/ui/overlay'
import { ReturnFocus } from '@/components/ui/return-focus'
import { RootFlag } from '@/components/ui/root-flag'
import { dialogFrameClass, type DialogSize } from '@/components/ui/dialog-frame'
import { useSurfaceStepHost } from '@/components/ui/surface-step'

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

/** The corner ✕ of DialogContent and SheetContent: a ghost square, 32px (44px under the touch
 *  rule), glyph centred. Where it stands is globals.css's (`--close-edge`, `--close-centre`), so
 *  the glyph ends on the content edge and sits on the title line whatever the box size. On a
 *  phone SHEET globals.css draws it as KP Front's `.ip-x`: an 18px glyph on a 36px muted plate
 *  inside the 44px box, the plate ending on the edge. */
export const CORNER_CLOSE_CLASS =
  "ring-offset-background focus:ring-ring hover:bg-muted hover:text-foreground absolute grid size-8 place-items-center rounded-md transition-colors cursor-pointer focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0"

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        // NO exit animation, deliberately — the same defect popover.tsx carries a
        // note about, and here it is worse. Radix's `Presence` keeps the closed
        // Overlay mounted until its `animate-out` has run, and Radix writes an
        // unconditional inline `pointer-events: auto` onto the overlay
        // (react-dialog dist/index.mjs: `style: { pointerEvents: 'auto', ... }`),
        // so for ~150ms after every dialog close a `fixed inset-0` layer — the
        // full 1280x720 viewport, measured — sat over the whole app and ate the
        // operator's next click. A `data-[state=closed]:pointer-events-none`
        // class does NOT help: the inline style wins. Dropping the exit keyframes
        // makes `animationName` resolve to `none`, so Presence unmounts
        // synchronously and the dead layer never exists.
        'data-[state=open]:animate-in data-[state=open]:fade-in-0 fixed inset-0 z-overlay',
        OVERLAY_CLASS,
        className,
      )}
      {...props}
    >
      {/* The footer toolbar goes under it (globals.css). Inside, so a non-modal dialog, which
          has no overlay, sets nothing. */}
      <RootFlag name="data-modal" />
    </DialogPrimitive.Overlay>
  )
}

/** The corner ✕'s accessible name, «Schliessen» / «Fermer» – shared with sheet.tsx. */
export function CloseLabel() {
  const t = useTranslations('kanban.common')
  return <span className="sr-only">{t('close')}</span>
}

/**
 * A window. `size` is one of the sizes (S question/picker – the default, M form, C two-choice, L work
 * surface; dialog-frame.ts) and also decides WHERE it opens: S/M/C hang from a fixed line and
 * grow down, L fills the board. Never give it a width or a position through `className`.
 * `surface` names a work surface: a picker opened while it is on top opens inside it as a
 * step (surface-step.tsx), and Esc then goes back instead of closing.
 */
function DialogContent({
  className,
  children,
  showCloseButton = true,
  overlayClassName,
  onInteractOutside,
  onEscapeKeyDown,
  size = 'sm',
  surface,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
  overlayClassName?: string
  size?: DialogSize
  surface?: string
}) {
  const step = useSurfaceStepHost(surface, { wide: size === 'lg' })
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        data-size={size}
        // Dismissing a toast must never dismiss the dialog behind it, nor a click beside it
        // the surface under an open step.
        onInteractOutside={ignoreToastLayer((event) => {
          if (step.stepOpen()) event.preventDefault()
          else onInteractOutside?.(event)
        })}
        onEscapeKeyDown={(event) => {
          if (!step.onEscapeKeyDown(event)) onEscapeKeyDown?.(event)
        }}
        className={cn(
          // The Content loses its exit animation too, for both reasons: it is a
          // click sink in its own right (a closed modal still owned the centre of
          // the screen in the measurement above), and overlay and content have to
          // leave together — a backdrop that vanishes while the panel is still
          // fading would read as a bug. Enter animations stay on both.
          // `grid-cols-[minmax(0,1fr)]`: the implicit `auto` column grew to the widest nowrap
          // line inside (a `truncate` detail), so the body ran past the dialog's right edge
          // («Ereignis archivieren?», 08.11.). Same in alert-dialog.tsx.
          'bg-background data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 z-overlay grid grid-cols-[minmax(0,1fr)] gap-4 rounded-lg border p-6 shadow-2xl ring-1 ring-white/10 duration-200',
          dialogFrameClass(size),
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="dialog-close" className={CORNER_CLOSE_CLASS}>
            <X />
            <CloseLabel />
          </DialogPrimitive.Close>
        )}
        {step.slot}
        <ReturnFocus />
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex flex-col gap-2 text-center sm:text-left', className)}
      {...props}
    />
  )
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        'flex flex-col-reverse gap-2 sm:flex-row sm:justify-end',
        className,
      )}
      {...props}
    />
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('text-lg leading-none font-semibold', className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('text-muted-foreground text-sm', className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
