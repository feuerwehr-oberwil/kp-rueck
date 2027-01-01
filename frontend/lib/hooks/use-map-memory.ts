"use client"

/** The hooks behind what the Lagekarte remembers – the stores and the rules are `lib/map-memory.ts`. */

import { useEffect, useRef, useState, type RefObject } from "react"
import type { Map as MlMap } from "maplibre-gl"
import { useEffectEvent } from "@/lib/hooks/use-effect-event"
import {
  mapHrefKeepingView,
  readMapSession,
  writeMapCamera,
  writeMapSession,
  type MapRailEditor,
  type MapSession,
} from "@/lib/map-memory"
import { isBoolean, readJson, writeJson } from "@/lib/utils/safe-storage"

/**
 * Remembers zoom and position per Ereignis on this device (`cameraKey`), so the next visit opens
 * where this one ended. Nothing is written before the opening view is decided (`settled`, from
 * `useFitBoundsOnce`): the default view of a map still waiting for its Einsätze would otherwise
 * count as remembered and cancel the first fit. Without a key (the wall screen) nothing is
 * remembered.
 */
export function useRememberCamera(
  map: Pick<MlMap, "on" | "off" | "getCenter" | "getZoom"> | null,
  cameraKey: string | undefined,
  settled: RefObject<boolean>,
) {
  useEffect(() => {
    if (!map || !cameraKey) return
    const remember = () => {
      if (!settled.current) return
      const { lng, lat } = map.getCenter()
      writeMapCamera(cameraKey, { longitude: lng, latitude: lat, zoom: map.getZoom() })
    }
    map.on("moveend", remember)
    return () => {
      map.off("moveend", remember)
    }
  }, [map, cameraKey, settled])
}

export const LEGEND_OPEN_STORAGE_KEY = "kp-map-legendOpen"

/**
 * The legend's open state: null until somebody decided (the legend then follows its default).
 * With `remember`, the operator's own press (`chooseOpen`) is stored on this device and read back
 * after mount; `setOpen` is for a layer that opens the legend and is never stored.
 */
export function useLegendOpen(remember: boolean) {
  const [open, setOpen] = useState<boolean | null>(null)
  useEffect(() => {
    if (!remember) return
    const saved = readJson(LEGEND_OPEN_STORAGE_KEY, isBoolean, null)
    if (saved !== null) setOpen(saved)
  }, [remember])
  const chooseOpen = (next: boolean) => {
    setOpen(next)
    if (remember) writeJson(LEGEND_OPEN_STORAGE_KEY, next)
  }
  return { open, setOpen, chooseOpen }
}

/**
 * The Lagekarte's open rail editor and search text, for this browser session and per Ereignis.
 * `restore` gets what the tab left, once per Ereignis (by a ref: entering an editor twice would
 * lose the colouring it goes back to). Nothing is written before that read – the closed editor of
 * a fresh mount would overwrite the open one.
 */
export function useMapSession(
  eventId: string | undefined,
  editor: MapRailEditor | null,
  searchQuery: string,
  restore: (session: MapSession) => void,
) {
  const readFor = useRef<string | null>(null)
  const [restoredFor, setRestoredFor] = useState<string | null>(null)
  const restoreLatest = useEffectEvent(restore)
  useEffect(() => {
    if (!eventId || readFor.current === eventId) return
    readFor.current = eventId
    const session = readMapSession(eventId)
    if (session) restoreLatest(session)
    setRestoredFor(eventId)
  }, [eventId])
  useEffect(() => {
    if (!eventId || restoredFor !== eventId) return
    writeMapSession({ eventId, editor, searchQuery })
  }, [eventId, restoredFor, editor, searchQuery])
}

/**
 * An «auf Karte» link (`/map?highlight=<id>`) is spent once it is read: the address becomes the
 * keeping one, so a reload keeps the Einsatz selected and opens on the remembered view instead
 * of flying again.
 */
export function useSpentMapLink(highlightId: string | null, keepsView: boolean) {
  useEffect(() => {
    if (highlightId && !keepsView) window.history.replaceState(null, "", mapHrefKeepingView(highlightId))
  }, [highlightId, keepsView])
}
