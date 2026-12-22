'use client'

import { createElement, useEffect, useSyncExternalStore, type ComponentType, type FunctionComponent, type ReactNode } from 'react'
import { PendingDialog, PendingSurface } from '@/components/pending-surface'
import { afterFirstScreen } from '@/lib/first-screen'

/** How long a failed chunk waits for its next try. */
const RETRY_MS = 3_000

/** A surface in a chunk of its own, and the way to ask for that chunk early. `prefetch` resolves
 *  once the chunk is in, or once it failed and no mounted surface waits for it any more. */
export type LazySurface<P> = FunctionComponent<P> & { prefetch: () => Promise<void> }

interface LazySurfaceOptions<P> {
  /** True while the mounted surface shows nothing (a closed dialog): its chunk then waits for the
   *  first screen (`afterFirstScreen`). Without it, mounted means needed: fetched at once. */
  closed?: (props: P) => boolean
  /** Closes the open surface. For whatever opens OVER the page: until its chunk is in, a loading
   *  window stands in that holds the keyboard and closes with this. Without it, the wait is shown
   *  in the surface's own place. */
  close?: (props: P) => void
  /** Controls that belong to the place around the surface but stand in it (the side panel's ✕):
   *  shown over the wait too. */
  controls?: (props: P) => ReactNode
}

interface ChunkState<P> { component: ComponentType<P> | null; failed: boolean }

/**
 * A surface that is not on the first screen – a dialog, a sheet, the ⌘K palette – as a chunk of
 * its own. Use it like the static component: a mounted one is fetched by itself once the first
 * screen stands, or at once when it opens before that. All of them are listed in
 * `components/lazy-surfaces.ts`.
 *
 * `prefetch()` asks earlier: spread `prefetchOn(Surface.prefetch)` on the control that opens one
 * that is not mounted yet.
 *
 * Not `next/dynamic`: there, a chunk that fails to load throws into the page's error boundary, so
 * a connection that drops in the seconds after the start would take the board down. Here the page
 * stands, the wait says that it failed, and a mounted surface asks again until its chunk is in.
 */
export function lazySurface<P extends object>(
  load: () => Promise<ComponentType<P>>,
  { closed, close, controls }: LazySurfaceOptions<P> = {},
): LazySurface<P> {
  const initial: ChunkState<P> = { component: null, failed: false }
  let state = initial
  let loading: Promise<void> | null = null
  const listeners = new Set<() => void>()
  const setState = (next: ChunkState<P>) => {
    state = next
    listeners.forEach((listener) => listener())
  }

  // Asks again for as long as a mounted surface waits. Without one (a hover, then another page) it
  // stops, and the next to open the surface starts over.
  const fetchUntilIn = async () => {
    while (!state.component) {
      try {
        setState({ component: await load(), failed: false })
      } catch {
        setState({ component: null, failed: true })
        if (listeners.size > 0) await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
        if (listeners.size === 0) break
      }
    }
    loading = null
  }
  const prefetch = () => (loading ??= fetchUntilIn())
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  function Surface(props: P) {
    const { component, failed } = useSyncExternalStore(subscribe, () => state, () => initial)
    const waits = closed?.(props) ?? false
    useEffect(() => {
      if (waits) return afterFirstScreen(() => void prefetch())
      void prefetch()
    }, [waits])
    if (component) return createElement(component, props)
    if (waits) return null
    if (close) return <PendingDialog failed={failed} onClose={() => close(props)} />
    return (
      <>
        {controls && <div className="flex justify-end gap-1">{controls(props)}</div>}
        <PendingSurface failed={failed} />
      </>
    )
  }
  return Object.assign(Surface, { prefetch })
}

/** One dialog of a chunk that holds several: whether it is asked for, and its own «Abbrechen». */
export type AskedDialog = [open: unknown, cancel: () => void]

/** `closed` and `close` for such a chunk: it is needed while one of them is asked for, and Esc in the
 *  loading window cancels one at a time, the first of the list first. A dialog missing in the list
 *  would open with no sign of it while the chunk is on its way. */
export const severalDialogs = <P,>(asked: (props: P) => AskedDialog[]) => ({
  closed: (props: P) => !asked(props).some(([open]) => open),
  close: (props: P) => asked(props).find(([open]) => open)?.[1](),
})

/** Props for the control that opens a lazy surface or a page with a heavy chunk: asks for the code
 *  when the pointer reaches it (on a touch screen: when the finger lands) or the keyboard focuses
 *  it, ahead of the click. */
export function prefetchOn(prefetch: () => unknown) {
  const ask = () => void prefetch()
  return { onPointerEnter: ask, onFocus: ask }
}
