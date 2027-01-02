/**
 * This tab's name for the pushes its own writes cause.
 *
 * The Appell shows every edit at once and saves in the background. The server still tells every
 * screen about the change, this one included – and a screen that reloads on its own echo reads
 * the whole roll-call and the board's lists again for a change it already shows. So the Appell
 * sends `TAB_ORIGIN` with its writes (`X-KP-Origin`), the push carries it back, and this tab
 * skips it (`isOwnPush`). Every other screen reloads as for any push.
 *
 * A tab that skips its echo owes the board one load when the Appell closes: the board's lists did
 * not follow the edits (`useAppell`).
 *
 * The skip holds only while every write of the visit was answered. After a write without an
 * answer the page does not know what the server has, so from then on no echo is skipped
 * (`skipOwnEcho(false)`); the next visit of the Appell starts with the skip again.
 */

const random = () => Math.random().toString(36).slice(2, 10)

/** New with every page load: two tabs of one browser are two origins. */
export const TAB_ORIGIN = `tab-${random()}${random()}`

let skipping = true

/** The Appell: on at the start of a visit, off once a write got no answer. */
export function skipOwnEcho(on: boolean): void {
  skipping = on
}

/** Is this push the echo of a write this tab sent with `TAB_ORIGIN`, and may it be skipped? */
export function isOwnPush(payload: unknown): boolean {
  if (!skipping || typeof payload !== 'object' || payload === null || !('data' in payload)) return false
  const { data } = payload
  return typeof data === 'object' && data !== null && 'origin' in data && data.origin === TAB_ORIGIN
}
