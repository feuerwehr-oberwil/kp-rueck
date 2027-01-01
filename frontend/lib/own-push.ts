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
 */

const random = () => Math.random().toString(36).slice(2, 10)

/** New with every page load: two tabs of one browser are two origins. */
export const TAB_ORIGIN = `tab-${random()}${random()}`

/** Is this push the echo of a write this tab sent with `TAB_ORIGIN`? */
export function isOwnPush(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null || !('data' in payload)) return false
  const { data } = payload
  return typeof data === 'object' && data !== null && 'origin' in data && data.origin === TAB_ORIGIN
}
