import { haversineKm } from '@/lib/utils/route-geo'

/** The length of a line of `[lng, lat]` points in metres. */
export function pathMeters(points: readonly (readonly [number, number])[]): number {
  return points.slice(1).reduce((sum, [lng, lat], i) => sum + haversineKm([points[i][1], points[i][0]], [lat, lng]) * 1000, 0)
}

/** «112 m», «1,24 km»: a measured length to the metre, for hoses – not `formatDistance`'s estimate. */
export function formatMeasured(meters: number): string {
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(2).replace('.', ',')} km`
}
