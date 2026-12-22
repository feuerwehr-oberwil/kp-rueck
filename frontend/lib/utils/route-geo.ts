/**
 * Pure geo helpers shared by the Auftrag routing hook and the
 * `group-routes.tsx` overlay. Kept in its own module so `use-route-planning.ts`
 * (which runs in SSR-reachable client components) never pulls in the map engine.
 */

import type { Operation } from "@/lib/contexts/operations-context"

export type LocatedOperation = Operation & { coordinates: [number, number] }

export function isLocated(op: Operation | undefined): op is LocatedOperation {
  if (!op) return false
  if (!Array.isArray(op.coordinates)) return false
  const [lat, lng] = op.coordinates
  return Number.isFinite(lat) && Number.isFinite(lng)
}

/** «400 m» below ~1 km, «1,2 km» above – rounded so it reads as an estimate, not a
 *  measurement (it is straight-line, not driving distance). The caller sets «≈» before it. */
export function formatDistance(meters: number): string {
  if (meters < 950) return `${Math.max(50, Math.round(meters / 50) * 50)} m`
  return `${(meters / 1000).toFixed(1).replace(".", ",")} km`
}

/** Great-circle distance in kilometres between two `[lat, lng]` – the app's one haversine. */
export function haversineKm(a: [number, number], b: [number, number]): number {
  const R = 6371
  const dLat = ((b[0] - a[0]) * Math.PI) / 180
  const dLng = ((b[1] - a[1]) * Math.PI) / 180
  const s =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((a[0] * Math.PI) / 180) * Math.cos((b[0] * Math.PI) / 180) * Math.sin(dLng / 2) * Math.sin(dLng / 2)
  return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s))
}
