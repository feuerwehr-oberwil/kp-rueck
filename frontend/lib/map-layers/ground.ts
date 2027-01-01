/** Which base map a map without internet draws: this server's own slice, or the station's tileserver. Pure. */

/** West, south, east, north. */
export type GeoBounds = readonly [number, number, number, number]

const contains = (outer: GeoBounds, inner: GeoBounds) =>
  inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3]

/**
 * The own copy as long as the view lies inside it. Further out the tileserver, where it covers the
 * view; else the own copy again, which then ends inside the view (`covered: false`).
 *
 * `own` is null without a copy. `tileserver` is null without one, its `bounds` are null when it
 * does not say what it covers – then it is taken at its word. Before the map stands there is no `view`.
 */
export function offlineGround(
  own: GeoBounds | null,
  tileserver: { bounds: GeoBounds | null } | null,
  view: GeoBounds | null,
): { from: 'own' | 'tileserver' | null; covered: boolean } {
  const covers = (bounds: GeoBounds | null) => !view || !bounds || contains(bounds, view)
  if (own && covers(own)) return { from: 'own', covered: true }
  if (tileserver && covers(tileserver.bounds)) return { from: 'tileserver', covered: true }
  return { from: own ? 'own' : tileserver ? 'tileserver' : null, covered: false }
}
