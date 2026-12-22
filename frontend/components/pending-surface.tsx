'use client'

import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { LoadingStatus } from '@/components/ui/shell-loader'
import { isPaletteKey } from '@/lib/hooks/use-command-palette-open'
import { useReturnFocus } from '@/lib/hooks/use-return-focus'

/** The wait for a lazy surface's code, in the surface's own place (`lib/lazy-surface.tsx`). After a
 *  failed try it says so and offers the reload: a deploy may have replaced the code for good. */
export function PendingSurface({ failed }: { failed: boolean }) {
  const t = useTranslations('common')
  if (!failed) return <LoadingStatus size="surface" className="flex w-full py-8 text-sm">{t('loading')}</LoadingStatus>
  return (
    <div role="status" className="flex w-full flex-col items-center gap-3 py-8 text-sm">
      <p>{t('loadFailedRetrying')}</p>
      <Button variant="outline" onClick={() => window.location.reload()}>{t('update.reload')}</Button>
    </div>
  )
}

/** The same wait for a surface that opens over the page. It holds the keyboard from the first
 *  moment, so what is typed for the palette does not reach the board's shortcuts; Esc closes it.
 *  The control that opened it has the focus again before the surface itself opens, so that one can
 *  give it back in turn. Seen only when the code takes longer than a moment. */
export function PendingDialog({ failed, onClose }: { failed: boolean; onClose: () => void }) {
  const t = useTranslations('common')
  useReturnFocus()
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="fill-mode-backwards delay-300"
        overlayClassName="fill-mode-backwards delay-300"
        aria-describedby={undefined}
        // ⌘K stays live: it closes what it opened.
        onKeyDown={(event) => !isPaletteKey(event) && event.stopPropagation()}
      >
        <DialogTitle className="sr-only">{t('loading')}</DialogTitle>
        <PendingSurface failed={failed} />
      </DialogContent>
    </Dialog>
  )
}
