import { TriangleAlert } from 'lucide-react'
import { translateOutsideReact } from '@/lib/i18n-messages'
import { unmutedToast } from '@/lib/toast-lifetime'

/**
 * «Fahrer von TLF nicht geprüft» – the driver lookup after a vehicle landed on an Einsatz or
 * an Auftrag did not come back (mock pick 13.12., block 21). Without it the board said nothing
 * and the vehicle drove off with nobody checked.
 *
 * `checkAgain` is the whole check once more, lookup included: a driver set meanwhile opens no
 * prompt, and the prompt's «nobody drives it – release?» never fires for a vehicle that has one.
 *
 * Unmuted, with the amber glyph of a warning: a phone mutes `toast.warning`, and an editor
 * assigns vehicles from the phone sheet too.
 */
export function driverNotCheckedToast(vehicleName: string, checkAgain: () => Promise<void>) {
  unmutedToast(translateOutsideReact('notifications.operations.driverNotCheckedTitle', { vehicle: vehicleName }), {
    icon: <TriangleAlert aria-hidden="true" className="text-warning" />,
    description: translateOutsideReact('notifications.operations.driverNotCheckedDescription'),
    action: {
      label: translateOutsideReact('notifications.operations.driverNotCheckedAction'),
      onClick: () => void checkAgain(),
    },
  })
}
