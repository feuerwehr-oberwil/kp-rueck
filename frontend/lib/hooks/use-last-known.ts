"use client"

import { useEffect, useMemo, useSyncExternalStore } from "react"
import { readItem, readJson, writeItem } from "@/lib/utils/safe-storage"

/** Only this tab's own answers matter, and those come in through `known`. */
const neverChanges = () => () => {}

/**
 * The answer a page is still waiting for, as this device last heard it.
 *
 * For LAYOUT that depends on a read: which buttons a row will have, how many rows a list. Pass
 * `undefined` while the read is out and the value once it is in; until then the hook returns the
 * value of the last visit (or undefined on a first one), so the page can keep the room of what is
 * coming instead of growing under the operator's hand. Draw it `invisible`, never as if it were
 * the live answer.
 *
 * The stored value is there on the first client render; only the hydrating one starts without it.
 * `isValid` must be stable (a module-level guard).
 */
export function useLastKnown<T>(
  storageKey: string,
  known: T | undefined,
  isValid: (value: unknown) => value is T,
): T | undefined {
  const stored = useSyncExternalStore(neverChanges, () => readItem(storageKey), () => null)
  const last = useMemo(
    () => (stored === null ? undefined : readJson(storageKey, isValid, undefined)),
    [stored, storageKey, isValid],
  )

  // By content: callers build the value on every render.
  const serialised = known === undefined ? undefined : JSON.stringify(known)
  useEffect(() => {
    if (serialised !== undefined) writeItem(storageKey, serialised)
  }, [storageKey, serialised])

  return known ?? last
}
