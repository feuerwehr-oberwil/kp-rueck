import { isRecord, readJson, writeJson } from '@/lib/utils/safe-storage'

/**
 * One reference per order at KP Alarm: the same order again rings nobody twice. It is kept on the
 * device until the server answered, up to a day – also over a reload, where nobody knows any more
 * that the first try is still open.
 */
const RETRY_MS = 24 * 3_600_000
const UNANSWERED = 'kp-alarm-orders'

type Tried = Record<string, { ref: string; at: number }>

/** Holds them where the storage of the device is full or closed: an alarm goes out all the same. */
let here: Tried = {}

const isTried = (value: unknown): value is Tried =>
  isRecord(value) && Object.values(value).every((o) => isRecord(o) && typeof o.ref === 'string' && typeof o.at === 'number')

const unanswered = (): Tried =>
  Object.fromEntries(
    Object.entries({ ...readJson(UNANSWERED, isTried, {}), ...here }).filter(([, o]) => Date.now() - o.at < RETRY_MS),
  )

function keep(orders: Tried): void {
  here = orders
  writeJson(UNANSWERED, orders)
}

/** The reference of this order (`key` = everything that makes it this one): the open one, or a new one. */
export function alarmOrderRef(key: string): string {
  const orders = unanswered()
  // getRandomValues: also on a station's plain-http network, where randomUUID is missing
  const order = orders[key] ?? {
    ref: Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''),
    at: Date.now(),
  }
  keep({ ...orders, [key]: order })
  return order.ref
}

/** The server answered: the next order with these words is a new alarm. */
export function alarmOrderAnswered(key: string): void {
  const { [key]: _, ...others } = unanswered()
  keep(others)
}
