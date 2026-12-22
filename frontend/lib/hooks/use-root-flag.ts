import { useLayoutEffect } from 'react'

const mounted = new Map<string, number>()

/** Sets the attribute `name` on `<html>` while at least one caller is mounted (`<RootFlag>`). */
export function useRootFlag(name: string) {
  // Layout effect: the flag is there in the frame its element is first painted in.
  useLayoutEffect(() => {
    const count = (by: 1 | -1) => {
      const now = (mounted.get(name) ?? 0) + by
      mounted.set(name, now)
      document.documentElement.toggleAttribute(name, now > 0)
    }
    count(1)
    return () => count(-1)
  }, [name])
}
