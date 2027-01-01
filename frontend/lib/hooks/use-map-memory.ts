"use client"

/** The hooks behind what the Lagekarte remembers – the stores and the rules are `lib/map-memory.ts`. */

import { useEffect, useRef, useState, type RefObject } from "react"
import type { Map as MlMap } from "maplibre-gl"
import { useEffectEvent } from "@/lib/hooks/use-effect-event"
import {
  EMPTY_MAP_SESSION,
  mapHrefKeepingView,
  readMapSession,
  writeMapCamera,
  writeMapSession,
  type MapCamera,
  type MapRailEditor,
  type MapSession,
} from "@/lib/map-memory"
import { isBoolean, readJson, writeJson } from "@/lib/utils/safe-storage"

type CameraMap = Pick<MlMap, "on" | "off" | "getCenter" | "getZoom">

const cameraOf = (map: CameraMap): MapCamera => {
  const { lng, lat } = map.getCenter()
  return { longitude: lng, latitude: lat, zoom: map.getZoom() }
}

const sameCamera = (a: MapCamera, b: MapCamera) =>
  a.longitude === b.longitude && a.latitude === b.latitude && a.zoom === b.zoom

/**
 * Remembers zoom and position per Ereignis on this device (`cameraKey`), so the next visit opens
 * where this one ended. Written at the end of a move, when:
 *
 * - the view changed – a resize ends in `moveend` too, and a window that only changed its size
 *   must not overwrite the view a newer window stored;
 * - and the opening view is decided (`settled`, shared with `useFitBoundsOnce`) or the move is the
 *   operator's own. The default view of a map still waiting for its Einsätze is not a view to
 *   remember: stored, it would cancel the first fit.
 *
 * Call it before `useFitBoundsOnce`, so the listener hears the fit. Without a key (the wall
 * screen) nothing is remembered.
 */
export function useRememberCamera(map: CameraMap | null, cameraKey: string | undefined, settled: RefObject<boolean>) {
  useEffect(() => {
    if (!map || !cameraKey) return
    let last = cameraOf(map)
    const remember = (event: { originalEvent?: unknown }) => {
      const camera = cameraOf(map)
      if (sameCamera(camera, last)) return
      last = camera
      if (settled.current || event.originalEvent) writeMapCamera(cameraKey, camera)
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
 * `restore` gets what the tab left on the Ereignis: at the first read only when there is
 * something, on a change of Ereignis always (the empty session then clears what the Ereignis
 * before had open). Once per Ereignis, by a ref: entering an editor twice would lose the
 * colouring it goes back to. Nothing is written before that read – the closed editor of a fresh
 * mount would overwrite the open one. `eventId` undefined = not ready: nothing is read or written.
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
    const switched = readFor.current !== null
    readFor.current = eventId
    const session = readMapSession(eventId)
    if (session || switched) restoreLatest(session ?? EMPTY_MAP_SESSION)
    setRestoredFor(eventId)
  }, [eventId])
  useEffect(() => {
    if (!eventId || restoredFor !== eventId) return
    writeMapSession(eventId, { editor, searchQuery })
  }, [eventId, restoredFor, editor, searchQuery])
}

/**
 * An «auf Karte» link (`/map?highlight=<id>`) is spent once the map has flown to its Einsatz
 * (`spentId`, null before): the address becomes the keeping one, so a reload keeps the Einsatz
 * selected and opens on the remembered view instead of flying again.
 */
export function useSpentMapLink(spentId: string | null) {
  useEffect(() => {
    if (spentId) window.history.replaceState(null, "", mapHrefKeepingView(spentId))
  }, [spentId])
}
