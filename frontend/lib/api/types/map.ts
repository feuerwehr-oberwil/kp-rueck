/**
 * Things drawn on the Lagekarte that are not Einsätze: the Sperrungen (block 31 C).
 */

import type { In, Out } from '../wire'

/** A «Sperrung / Gefahr»: one point with a short text, per Ereignis. */
export type ApiClosure = Out<'ClosureResponse'>

export type ApiClosureCreate = In<'ClosureCreate'>
