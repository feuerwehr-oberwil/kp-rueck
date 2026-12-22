'use client'

import * as React from 'react'
import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog'
import type { VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/utils'
import { buttonVariants } from '@/components/ui/button'
import { OVERLAY_CLASS } from '@/components/ui/overlay'
import { ReturnFocus } from '@/components/ui/return-focus'
import { RootFlag } from '@/components/ui/root-flag'
import { dialogFrameClass, type DialogSize } from '@/components/ui/dialog-frame'

function AlertDialog({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Root>) {
  return <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />
}

function AlertDialogTrigger({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Trigger>) {
  return (
    <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />
  )
}

function AlertDialogPortal({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Portal>) {
  return (
    <AlertDialogPrimitive.Portal data-slot="alert-dialog-portal" {...props} />
  )
}

function AlertDialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Overlay>) {
  return (
    <AlertDialogPrimitive.Overlay
      data-slot="alert-dialog-overlay"
      className={cn(
        // NO exit animation — see the note in dialog.tsx. Radix's AlertDialog
        // overlay IS `DialogPrimitive.Overlay` (react-alert-dialog just re-exports
        // it), so it carries the same unconditional inline `pointer-events: auto`
        // and lingered exactly the same way: measured `closed`, 1280x720, inline
        // and computed `pointer-events: auto`, `animationName: exit`. Worse here,
        // because a confirm usually opens on top of a modal, so the closed
        // Content is inline-`auto` too.
        'data-[state=open]:animate-in data-[state=open]:fade-in-0 fixed inset-0 z-overlay',
        OVERLAY_CLASS,
        className,
      )}
      {...props}
    >
      <RootFlag name="data-modal" />
    </AlertDialogPrimitive.Overlay>
  )
}

/** A question window. `size` as in dialog.tsx (dialog-frame.ts) – S unless the question
 *  carries a form-sized body. Never a width or position through `className`. */
function AlertDialogContent({
  className,
  size = 'sm',
  children,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Content> & { size?: DialogSize }) {
  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <AlertDialogPrimitive.Content
        data-slot="alert-dialog-content"
        data-size={size}
        className={cn(
          // Content leaves with the overlay, for the same two reasons as in
          // dialog.tsx: it is a click sink of its own, and a backdrop that
          // disappears while the panel is still fading reads as a bug.
          // The `minmax(0,1fr)` column keeps long lines inside – see dialog.tsx.
          'bg-background data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 z-overlay grid grid-cols-[minmax(0,1fr)] gap-4 rounded-lg border p-6 shadow-lg duration-200',
          dialogFrameClass(size),
          className,
        )}
        {...props}
      >
        {children}
        <ReturnFocus />
      </AlertDialogPrimitive.Content>
    </AlertDialogPortal>
  )
}

function AlertDialogHeader({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn('flex flex-col gap-2 text-center sm:text-left', className)}
      {...props}
    />
  )
}

/** The button row. It WRAPS when three long answers do not fit: a footer that
 *  cannot wrap sets the dialog grid's min-content, and the whole dialog –
 *  header text included – ran past its own right edge (the Reko gate, 2026-10). */
function AlertDialogFooter({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn(
        'flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end',
        className,
      )}
      {...props}
    />
  )
}

function AlertDialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Title>) {
  return (
    <AlertDialogPrimitive.Title
      data-slot="alert-dialog-title"
      className={cn('text-lg font-semibold', className)}
      {...props}
    />
  )
}

function AlertDialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Description>) {
  return (
    <AlertDialogPrimitive.Description
      data-slot="alert-dialog-description"
      className={cn('text-muted-foreground text-sm', className)}
      {...props}
    />
  )
}

type ButtonVariant = VariantProps<typeof buttonVariants>['variant']

// Pick the look with `variant`, never by stacking `buttonVariants(...)` in `className`: the
// merge keeps the base variant's `dark:` and text classes (dark text on the outline's dark fill).
function AlertDialogAction({
  className,
  variant = 'default',
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Action> & { variant?: ButtonVariant }) {
  return (
    <AlertDialogPrimitive.Action
      className={cn(buttonVariants({ variant }), className)}
      {...props}
    />
  )
}

function AlertDialogCancel({
  className,
  variant = 'outline',
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Cancel> & { variant?: ButtonVariant }) {
  return (
    <AlertDialogPrimitive.Cancel
      className={cn(buttonVariants({ variant }), className)}
      {...props}
    />
  )
}

export {
  AlertDialog,
  AlertDialogPortal,
  AlertDialogOverlay,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogAction,
  AlertDialogCancel,
}
