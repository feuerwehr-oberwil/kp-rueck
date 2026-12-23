import { useCallback, useEffect, useState, type RefObject } from "react"
import type { Map as MlMap } from "maplibre-gl"
import { incidentPinSize } from "@/lib/map-colors"
import {
  estimateLabelWidth,
  estimateNumberWidth,
  placeWallLabels,
  type LabelCandidate,
  type pickVisibleLabels,
  type WallLabel,
} from "@/lib/map-labels"
import type { ScreenBox } from "@/lib/map-vehicles"
import { useMapRelayout } from "@/lib/hooks/use-map-relayout"
import { REVEAL_MS } from "@/components/ui/reveal"
import { CLUSTER_BUBBLE_SIZE } from "./cluster-bubble"
import { LABEL_HEIGHT, LABEL_OFFSET_X } from "./incident-label"
import type { IncidentCluster } from "./use-pin-clusters"
import { pillBoxes, type PlacedPill } from "./use-vehicle-placement"

const NO_LABELS: ReadonlySet<string> = new Set()
// The incident dot at rest (IncidentPin), which no kept label may cover – 32px on either surface.
export const INCIDENT_DOT_SIZE = incidentPinSize(false, false)

/** A label pass over the screen: the phone's `pickVisibleLabels` (who may draw) or the desktop's
 *  `placeLabelSides` (who flips left). Both answer with a set of ids. */
type LabelPass = typeof pickVisibleLabels

/** One pin's label as the passes need it: where the pin is and what the bubble says. */
export interface LabelSource {
  /** The spot key (`lib/map-spots.ts`). */
  id: string
  latitude: number
  longitude: number
  text: string
  /** The number(s) in `text`, '' without one – all a wall label shows where it has no room. */
  number: string
  crewCounters: number
  priority: string | null | undefined
}

/** What a pass gets at the current view: the pins' places and widths, and the marks – count
 *  bubbles, vehicle pills where they stand – that no label may cover. */
function labelInput(map: MlMap, sources: LabelSource[], bubbles: IncidentCluster[], pills: PlacedPill[]) {
  const container = map.getContainer()
  const candidates = sources.map((source): LabelCandidate => {
    const point = map.project([source.longitude, source.latitude])
    return {
      id: source.id,
      x: point.x,
      y: point.y,
      width: estimateLabelWidth(source.text, source.crewCounters),
      priority: source.priority,
    }
  })
  const geometry = {
    labelOffsetX: LABEL_OFFSET_X,
    labelHeight: LABEL_HEIGHT,
    dotSize: INCIDENT_DOT_SIZE,
    viewport: { width: container.clientWidth, height: container.clientHeight },
    obstacles: [
      ...bubbles.map((bubble) => ({
        ...map.project([bubble.longitude, bubble.latitude]),
        width: CLUSTER_BUBBLE_SIZE,
        height: CLUSTER_BUBBLE_SIZE,
      })),
      ...pillBoxes(map, pills),
    ],
  }
  return { candidates, geometry }
}

const sameIds = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...b].every((id) => a.has(id))

/**
 * Runs a label pass (`lib/map-labels.ts`) at the current view – the phone's collision-checked
 * labels (mode `fit`) or the desktop's flipped sides (mode `all`). Recomputed when the map comes
 * to rest – the DOM labels ride along with their markers while it moves, so nothing jumps
 * mid-gesture. The count bubbles (`bubbles`) and the vehicle pills where they stand (`pills`,
 * after stepping aside) are marks no label may cover.
 */
export function useLabelPass(
  map: MlMap | null,
  active: boolean,
  pass: LabelPass,
  sources: LabelSource[],
  bubbles: IncidentCluster[],
  pills: PlacedPill[],
): ReadonlySet<string> {
  const [ids, setIds] = useState<ReadonlySet<string>>(NO_LABELS)
  useEffect(() => {
    if (!map || !active) return
    const compute = () => {
      const { candidates, geometry } = labelInput(map, sources, bubbles, pills)
      const next = pass(candidates, geometry)
      // Same answer, same object: the incident list is a new array on every poll (and every
      // render of the context), so a fresh Set each time would re-render forever.
      setIds((previous) => (sameIds(previous, next) ? previous : next))
    }
    compute()
    map.on("moveend", compute)
    return () => { map.off("moveend", compute) }
  }, [map, active, pass, sources, bubbles, pills])
  return active ? ids : NO_LABELS
}

const NO_WALL_LABELS: ReadonlyMap<string, WallLabel> = new Map()

/**
 * The wall map's pass (`placeWallLabels`): like `useLabelPass`, and the labels also keep clear of
 * what floats over the map (`chrome`, under `root`) – re-run when that changes, e.g. the legend
 * opens. Nobody stands at a wall to pan a label out from under it.
 */
export function useWallLabels(
  map: MlMap | null,
  active: boolean,
  sources: LabelSource[],
  bubbles: IncidentCluster[],
  pills: PlacedPill[],
  chrome: () => ScreenBox[],
  root: RefObject<HTMLElement | null>,
): ReadonlyMap<string, WallLabel> {
  const [labels, setLabels] = useState(NO_WALL_LABELS)
  const measure = useCallback(() => {
    if (!map) return
    const { candidates, geometry } = labelInput(map, sources, bubbles, pills)
    const withNumbers = candidates.map((c, i) => ({ ...c, shortWidth: estimateNumberWidth(sources[i].number) }))
    const next = placeWallLabels(withNumbers, { ...geometry, obstacles: [...geometry.obstacles, ...chrome()] })
    setLabels((previous) =>
      previous.size === next.size &&
      [...next].every(([id, label]) => previous.get(id)?.place === label.place && previous.get(id)?.short === label.short)
        ? previous
        : next,
    )
  }, [map, sources, bubbles, pills, chrome])
  useMapRelayout(active ? map : null, measure, { root, settleMs: REVEAL_MS + 50 })
  return active ? labels : NO_WALL_LABELS
}
