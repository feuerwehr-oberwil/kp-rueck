'use client'

/**
 * «Neue Adresse» under the title of a card: the alarm came again, or KP Front, and names another
 * place. `pin`: the address is the same, and only its point on the map moved.
 *
 * Nothing on the card changes until somebody answers: «Ändern» takes the address and moves the
 * map point, × keeps the old one. Every board sees the answer; a second, different one is refused
 * by the server (`new_address_changed`) and this board reads again. Amber = «schau hin».
 */

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { X } from 'lucide-react'
import { toast } from 'sonner'

import { AddressText } from '@/components/kanban/address-text'
import { Button } from '@/components/ui/button'
import { ShellLoader } from '@/components/ui/shell-loader'
import { apiClient } from '@/lib/api-client'
import { useOperations, type Operation } from '@/lib/contexts/operations-context'
import { WALL_TEXT_WRAP } from '@/lib/kanban-utils'
import { cn } from '@/lib/utils'

const stop = (event: { stopPropagation: () => void }) => event.stopPropagation()

interface NewAddressBandProps {
  newAddress: NonNullable<Operation['newAddress']>
  /** The two buttons, for a board that may answer. Without them the band is only read. */
  children?: React.ReactNode
  /** The address line; the wall sets its own, larger step. */
  addressClassName?: string
  className?: string
}

/** The band to read: wall, phone list, share link. The board's card: `NewAddressQuestion`. */
export function NewAddressBand({ newAddress, children, addressClassName, className }: NewAddressBandProps) {
  const t = useTranslations('kanban.newAddress')
  return (
    <div
      data-testid="new-address"
      className={cn(
        'flex items-center gap-1.5 rounded-md border border-warning/60 bg-warning/15 px-2.5 py-1.5 text-xs',
        className,
      )}
    >
      <p className="min-w-0 flex-1 leading-snug">
        <span className="block text-warning">{t(newAddress.pin ? 'pinTitle' : 'title')}</span>
        <span className={cn('block font-semibold text-foreground', WALL_TEXT_WRAP, addressClassName)}>
          <AddressText text={newAddress.label} />
        </span>
      </p>
      {children}
    </div>
  )
}

/** The band with «Ändern» and ×, on the board's card. */
export function NewAddressQuestion({ operationId, newAddress }: { operationId: string; newAddress: NonNullable<Operation['newAddress']> }) {
  const t = useTranslations('kanban.newAddress')
  const { refreshOperations } = useOperations()
  const [busy, setBusy] = useState(false)

  const answer = async (take: boolean) => {
    setBusy(true)
    try {
      await apiClient.answerNewAddress(operationId, newAddress.address, take)
    } catch (error) {
      toast.error(t('failed'), { description: error instanceof Error ? error.message : undefined })
    }
    // After a refusal too: the card then shows what the other board made of it.
    await refreshOperations().catch(() => {})
    setBusy(false)
  }

  return (
    // The card opens on a click and drags from anywhere: the band's own clicks are neither.
    <div onClick={stop} onPointerDown={stop} onMouseDown={stop}>
      <NewAddressBand newAddress={newAddress}>
        <Button
          type="button"
          size="xs"
          className="bg-warning font-semibold text-on-warning hover:bg-warning/90"
          disabled={busy}
          title={t(newAddress.pin ? 'pinTakeHint' : 'takeHint')}
          onClick={() => void answer(true)}
        >
          {busy && <ShellLoader className="size-3.5" />}
          {t('take')}
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="-mr-1.5"
          disabled={busy}
          aria-label={t(newAddress.pin ? 'pinKeep' : 'keep')}
          title={t(newAddress.pin ? 'pinKeep' : 'keep')}
          onClick={() => void answer(false)}
        >
          <X className="size-3.5" />
        </Button>
      </NewAddressBand>
    </div>
  )
}
