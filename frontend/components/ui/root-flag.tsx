'use client'

import { useRootFlag } from '@/lib/hooks/use-root-flag'

/**
 * Marks `<html>` while the element it stands in is on the page, for a style rule that asks «is
 * there one of these anywhere?». Write `html[data-modal] footer`, not `body:has(…) footer`: with
 * that, any element coming or going makes the browser work out the style of the whole page again
 * (docs/FRONTEND.md, «First paint»).
 */
export function RootFlag({ name }: { name: 'data-modal' | 'data-demo' }) {
  useRootFlag(name)
  return null
}
