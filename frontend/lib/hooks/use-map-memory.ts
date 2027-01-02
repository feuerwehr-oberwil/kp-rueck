"use client"

/** The hooks behind what the Lagekarte remembers – the stores and the rules are `lib/map-memory.ts`. */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react"
import type { Map as MlMap } from "maplibre-gl"
import { useEffectEvent } from "@/lib/hooks/use-effect-event"
import {
  keepsMapView,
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
 *
 * - A «Färben nach» dimension is unreadable without its key, so a change to one that the operator
 *   makes live opens the legend. Not the mount, and not a change that arrives while the page
 *   still restores its remembered view (`viewRestored` false before the change): a remembered
 *   colouring, route overlay or editor would reopen a legend they closed, on every visit.
 * - With `remember`, the operator's own press (`chooseOpen`) is stored on this device and read
 *   back after mount.
 * - `setOpen` is for a layer that opens the legend; it is never stored.
 */
export function useLegendOpen(remember: boolean, colorBy: string, viewRestored = true) {
  const [open, setOpen] = useState<boolean | null>(null)
  const previous = useRef({ colorBy, viewRestored })
  useEffect(() => {
    const before = previous.current
    previous.current = { colorBy, viewRestored }
    if (before.viewRestored && before.colorBy !== colorBy && colorBy !== "priority") setOpen(true)
  }, [colorBy, viewRestored])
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
 * `restore` gets what the tab left on the Ereignis, once per Ereignis (by a ref: entering an
 * editor twice would lose the colouring it goes back to); `firstRead` is true for the Ereignis the
 * page opened on. Nothing is written before that read – the closed editor of a fresh mount would
 * overwrite the open one. `eventId` undefined = not ready: nothing is read or written.
 * Answers whether this Ereignis was read.
 */
export function useMapSession(
  eventId: string | undefined,
  editor: MapRailEditor | null,
  searchQuery: string,
  restore: (session: MapSession, firstRead: boolean) => void,
) {
  const readFor = useRef<string | null>(null)
  const [restoredFor, setRestoredFor] = useState<string | null>(null)
  const restoreLatest = useEffectEvent(restore)
  useEffect(() => {
    if (!eventId || readFor.current === eventId) return
    const firstRead = readFor.current === null
    readFor.current = eventId
    const session = readMapSession(eventId)
    if (session) restoreLatest(session, firstRead)
    setRestoredFor(eventId)
  }, [eventId])
  useEffect(() => {
    if (!eventId || restoredFor !== eventId) return
    writeMapSession(eventId, { editor, searchQuery })
  }, [eventId, restoredFor, editor, searchQuery])
  return !!eventId && restoredFor === eventId
}

/**
 * The Lagekarte's selected Einsatz and what the camera does about it. Every navigation to the
 * page carries its own intent in the address (`lib/map-memory.ts`), read when the address changes:
 *
 * - `?highlight=<id>` («auf Karte» on one Einsatz): selected, and the map brings it into view – also
 *   when it is selected already (`panTrigger`). A pin in view needs no move (`usePanToSelected`);
 * - `?highlight=<id>&view=keep` (the header link «Karte», `G M`): selected, and the map stays
 *   (`quietSelectionId`) for as long as that Einsatz stays selected;
 * - no `highlight` (Back to the plain page): the selection stays, and a flight an earlier link
 *   still waits for – its Einsatz not on the map yet – does not happen.
 *
 * `flyToSelected` asks for a flight to the selection as it is.
 */
export function useMapSelection(searchParams: { get(name: string): string | null; toString(): string }) {
  const highlightId = searchParams.get("highlight")
  const keepsView = keepsMapView(searchParams)
  const [selectedIncidentId, setSelectedIncidentId] = useState(highlightId)
  const [quietSelectionId, setQuietSelectionId] = useState(keepsView ? highlightId : null)
  const [panTrigger, setPanTrigger] = useState(0)
  // Set during render, React's pattern for state that follows another value: selection and
  // intent change in one step.
  const address = searchParams.toString()
  const [readAddress, setReadAddress] = useState(address)
  if (readAddress !== address) {
    setReadAddress(address)
    if (highlightId) {
      setSelectedIncidentId(highlightId)
      setQuietSelectionId(keepsView ? highlightId : null)
      if (!keepsView) setPanTrigger((count) => count + 1)
    } else setQuietSelectionId(selectedIncidentId)
  } else if (quietSelectionId && selectedIncidentId !== quietSelectionId) setQuietSelectionId(null)
  const flyToSelected = useCallback(() => {
    setQuietSelectionId(null)
    setPanTrigger((count) => count + 1)
  }, [])
  return { selectedIncidentId, setSelectedIncidentId, quietSelectionId, panTrigger, flyToSelected }
}
