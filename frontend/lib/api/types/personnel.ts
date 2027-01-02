/**
 * Personnel resource types.
 */

import type { In, Out } from '../wire'

export type ApiPersonnel = Out<'Personnel'>

export type ApiPersonnelListItem = Out<'PersonnelListItem'>

/** A check-in/-out write's answer. `changed` is false when the request found its state
 *  already there and wrote nothing (somebody else had already checked the person out): no
 *  undo for it. */
export type ApiCheckInPoster = Out<'CheckInPoster'>
export type ApiCheckInPosterState = Out<'CheckInPosterState'>
export type ApiCheckInPosterDone = Out<'CheckInPosterDone'>
export type ApiCheckInResponse = Out<'PersonnelCheckInResponse'>

/**
 * «kommt um» / «geht um» for one person at one Ereignis (`PUT …/check-in/{id}/plan`,
 * `PUT /api/feld/attendance/{id}/plan`). A PATCH: a key left out stays, `null` clears it.
 * Instants, resolved from the typed «22:00» by `lib/planned-times.ts`.
 */
export type ApiAttendancePlan = { planned_from?: string | null; planned_until?: string | null }

/** One «von – bis» of the Appell's pencil; no departure while the person is here. */
export type ApiAttendanceTimes = { checked_in_at: string; checked_out_at: string | null }
/** A person's whole attendance at one Ereignis as the Appell shows it: every stint, oldest first,
 *  and the plan. The ONE guard of every Appell write (`expected`), and what its record write stores. */
export type ApiAttendanceRecord = { stints: ApiAttendanceTimes[]; planned_from: string | null; planned_until: string | null }
/** The Appell's record write: the record to store, and the one it showed when the edit was opened. */
export type ApiAttendanceWrite = ApiAttendanceRecord & { expected: ApiAttendanceRecord }

/** The roll-call header's numbers (`GET /api/personnel/check-in/stats`). */
export type ApiCheckInStats = Out<'CheckInStats'>

export type ApiPersonnelCreate = In<'PersonnelCreate'>

export type ApiPersonnelUpdate = In<'PersonnelUpdate'>
