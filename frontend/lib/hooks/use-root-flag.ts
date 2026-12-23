import { useLayoutEffect, useSyncExternalStore } from 'react'

const mounted = new Map<string, number>()
const listeners = new Set<() => void>()

/** Sets the attribute `name` on `<html>` while at least one caller is mounted (`<RootFlag>`). */
export function useRootFlag(name: string) {
  // Layout effect: the flag is there in the frame its element is first painted in.
  useLayoutEffect(() => {
    const count = (by: 1 | -1) => {
      const now = (mounted.get(name) ?? 0) + by
      mounted.set(name, now)
      document.documentElement.toggleAttribute(name, now > 0)
      listeners.forEach((listener) => listener())
    }
    count(1)
    return () => count(-1)
  }, [name])
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Whether the flag is set, for a component that draws something else meanwhile. Where a style
 *  rule is enough, write `html[name] …` instead. */
export function useHasRootFlag(name: string): boolean {
  return useSyncExternalStore(subscribe, () => (mounted.get(name) ?? 0) > 0, () => false)
}
