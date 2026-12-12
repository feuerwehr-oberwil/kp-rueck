'use client'

import * as React from 'react'
import * as ProgressPrimitive from '@radix-ui/react-progress'

import { cn } from '@/lib/utils'

// The thin shadcn bar over Radix Progress: `value` is a percent – it fills the bar and is
// announced, clamped to 0–100 so the bar and the screen reader always say the same.
// No `max`: a second scale is a way for the two to disagree.
function Progress({
  className,
  value,
  ...props
}: Omit<React.ComponentProps<typeof ProgressPrimitive.Root>, 'max'>) {
  const percent = value == null ? null : Math.min(100, Math.max(0, value))
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      className={cn(
        'bg-muted relative h-2 w-full overflow-hidden rounded-full',
        className,
      )}
      // Radix reads the value for aria-valuenow / aria-valuetext; without it a screen reader
      // hears a progress bar with no progress.
      value={percent}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className="bg-foreground/60 h-full w-full flex-1 transition-all"
        style={{ transform: `translateX(-${100 - (percent ?? 0)}%)` }}
      />
    </ProgressPrimitive.Root>
  )
}

export { Progress }
