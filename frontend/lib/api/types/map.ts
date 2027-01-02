/**
 * Things drawn on the Lagekarte that are not Einsätze: the Sperrungen (block 31 C).
 */

import type { FeatureCollectionData } from '@/lib/map-view'
import type { In, Out } from '../wire'

/** A «Sperrung / Gefahr»: one point with a short text, per Ereignis. */
export type ApiClosure = Out<'ClosureResponse'>

export type ApiClosureCreate = In<'ClosureCreate'>

/** The layers of KP Front this board may show (`lib/map-layers`). */
export type ApiMapLayers = Out<'MapLayersOut'>
export type ApiMapLayer = Out<'MapLayerOut'>
/** One layer as GeoJSON, with the version and date of the copy it came from. */
export type ApiMapLayerData = FeatureCollectionData & { version: number; updated_at: string }
/** This server's own copy of the swisstopo map. */
export type ApiOwnMap = Out<'OwnMapOut'>
export type ApiOwnMapCopy = Out<'OwnMapCopyOut'>
