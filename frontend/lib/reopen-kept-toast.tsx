import { Undo2 } from 'lucide-react'
import type { ApiKeptElsewhere } from '@/lib/api-client'
import { emitAppEvent } from '@/lib/app-events'
import { translateOutsideReact } from '@/lib/i18n-messages'
import { requestIncidentHighlight } from '@/lib/notification-highlight'
import { unmutedToast } from '@/lib/toast-lifetime'

/**
 * «Konsumstrasse 22 wieder offen – TLF bleibt bei Auftrag «Keller Süd» – nicht zurückgeholt.»
 * (mock pick 13.12., block 17). A reopen out of «Abgeschlossen» puts the crew back, except what
 * went to another Einsatz or Auftrag meanwhile (`kept_elsewhere` of the status / edit answer).
 * Without this the card simply came back short, with nothing saying why.
 *
 * One sentence per holder; the action goes to the first holder of this Ereignis («Zum Auftrag»
 * opens it in «Aufträge», «Zum Einsatz» rings its card). Both are the board's own events, so the
 * action is offered on the board only (a reopen on the Lagekarte names the holder, no button).
 * `onSameEreignis` guards the action itself: the toast stands for seconds, and after a switch to
 * another Ereignis its holder is on no board here. Unmuted: a phone editor reopens too, and a
 * card that came back short is not noise. Nothing kept → no toast.
 */
export function reopenKeptToast(place: string, kept: readonly ApiKeptElsewhere[], onSameEreignis: () => boolean) {
  if (kept.length === 0) return
  const byHolder = new Map<string, ApiKeptElsewhere[]>()
  for (const item of kept) {
    const key = `${item.holder_kind ?? ''}:${item.holder_id ?? ''}`
    byHolder.set(key, [...(byHolder.get(key) ?? []), item])
  }
  const sentences = [...byHolder.values()].map((items) => {
    const [{ holder_kind, holder_label }] = items
    const values = { names: items.map((item) => item.name).join(', '), count: items.length, holder: holder_label ?? '' }
    if (holder_kind === 'group') return translateOutsideReact('notifications.operations.reopenKeptAuftrag', values)
    if (holder_kind === 'incident') return translateOutsideReact('notifications.operations.reopenKeptEinsatz', values)
    return translateOutsideReact('notifications.operations.reopenKeptElsewhere', values)
  })
  const target = kept.find((item) => item.holder_kind && item.holder_id)
  const holderId = window.location.pathname === '/' ? target?.holder_id : undefined
  const action = !holderId
    ? undefined
    : target?.holder_kind === 'group'
      ? {
          label: translateOutsideReact('notifications.operations.reopenKeptToAuftrag'),
          onClick: () => onSameEreignis() && emitAppEvent('kp:open-auftraege', { groupId: holderId }),
        }
      : {
          label: translateOutsideReact('notifications.operations.reopenKeptToEinsatz'),
          onClick: () => onSameEreignis() && requestIncidentHighlight(holderId),
        }
  unmutedToast(translateOutsideReact('notifications.operations.reopenKeptTitle', { place }), {
    icon: <Undo2 aria-hidden="true" />,
    description: sentences.join(' '),
    action,
  })
}
