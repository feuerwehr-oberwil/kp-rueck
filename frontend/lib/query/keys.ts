/**
 * Every server-read key, in one place, so a hook and the socket bridge (`socket-bridge.ts`)
 * name the same cache entry. A key starts with its kind, then the id it is scoped to, then
 * the reader: `["incident-participants", incidentId, userId]`. `queryKeys.x.all` and
 * `queryKeys.x.byId(id)` are filters, not keys: they match every reader's entries – the bridge
 * refreshes by them (`all` when an event does not say which id changed).
 *
 * The key is what keeps a switch honest:
 * - Scoped to an id: the panel of Einsatz B reads B's entry, so a late answer for A lands in
 *   A's entry and never on B's screen.
 * - Scoped to the reader: every read but the public deployment role takes the `Reader` from
 *   `useReader()` (`provider.tsx`). When a token refresh hands the tab another account, every
 *   read re-renders with the new user's key in the same render – no frame shows the previous
 *   user's cached answer.
 *
 * `Register` below makes these the only keys `useQuery` takes: a literal array, or a filter,
 * does not type check, so a new read cannot leave out its reader.
 */

import type { Query } from "@tanstack/react-query"

declare const fromKeys: unique symbol
type Key<K extends readonly unknown[]> = K & { readonly [fromKeys]: true }

declare module "@tanstack/react-query" {
  interface Register {
    queryKey: Key<readonly unknown[]>
  }
}

/** Whom a private read is for. Read it with `useReader()`; a test may pass its own. */
export interface Reader {
  readonly userId: string | null
}

/** A read nobody signs in for: one entry, kept through a user change. */
const publicKind = <const K extends string>(kind: K) => [kind] as const as Key<readonly [K]>

/** Every reader's entries of a kind – a `predicate` for `findAll` / `invalidateQueries`. */
const kindFilter = (kind: string) => (query: Query) => query.queryKey[0] === kind

/** A private read with no id: one entry per reader. */
const privateKind = <const K extends string>(kind: K) => ({
  all: kindFilter(kind),
  for: (reader: Reader) => [kind, reader.userId] as const as Key<readonly [K, string | null]>,
})

/** A private read scoped to an id: one entry per id and reader. */
const scoped = <const K extends string>(kind: K) => ({
  all: kindFilter(kind),
  /** Every reader's entry for `id`, as a `predicate`. */
  byId: (id: string) => (query: Query) => query.queryKey[0] === kind && query.queryKey[1] === id,
  /** No id yet (nothing selected): the read pairs it with `skipToken` and never runs. */
  of: (reader: Reader, id: string | null | undefined) =>
    [kind, id ?? null, reader.userId] as const as Key<readonly [K, string | null, string | null]>,
})

export const queryKeys = {
  /** Deployment configuration: read once per page load. */
  deployment: publicKind("deployment"),
  /** What this phone still holds unsent (`components/link-page/field-access-ended.tsx`): read
   *  from the device, whoever wrote it. */
  unsentOnDevice: publicKind("unsent-on-device"),
  integrations: privateKind("integrations"),
  telemetry: privateKind("telemetry"),
  stationDevices: privateKind("station-devices"),

  gpsSimulations: privateKind("gps-simulations"),
  /** The Ereignisse not archived – the «Welche Übung?» picker's own read on /training. */
  openEvents: privateKind("open-events"),
  /** The fresh alarms a new Ereignis may take along. */
  takeableAlarms: privateKind("takeable-alarms"),
  /** Scoped to the viewer token (`/display?token=…`); a signed-in map has none. */
  weather: scoped("weather"),
  /** Scoped to the Einsatz a sent /alarm names; the receipt token rides in the request. */
  alarmReceipt: scoped("alarm-receipt"),

  /** The Sperrungen of an Ereignis (block 31 C), scoped to its id. */
  eventClosures: scoped("event-closures"),
  /** The map layers of KP Front (`lib/map-layers`), and the GeoJSON of one, scoped to id and version. */
  mapLayers: privateKind("map-layers"),
  mapLayerData: scoped("map-layer-data"),
  incidentParticipants: scoped("incident-participants"),
  incidentTimeline: scoped("incident-timeline"),
  /** What «An KP Front übergeben» would send now (`kp-front-handoff-dialog.tsx`). */
  kpFrontPreview: scoped("kp-front-preview"),
  eventFigures: scoped("event-figures"),
  /** The values of an Ereignis typed for its Einsatztagebuch (`components/print/report-form.tsx`). */
  eventReportValues: scoped("event-report-values"),
  /** The whole roster with who is here: the start panel's «Wer ist da?». */
  eventRoster: scoped("event-roster"),
  /** The Appell's list, with the write generation it was read at (`lib/hooks/use-appell.ts`). */
  appellRoster: scoped("appell-roster"),
  /** The address behind the QR of an empty Personal sidebar (a POST that mints or returns it). */
  checkInLink: scoped("check-in-link"),
  checkInPoster: privateKind("check-in-poster"),
  /** What a phone at the fixed check-in poster sees: nobody signs in there. */
  checkInPosterState: (token: string) => ["check-in-poster-state", token] as const as Key<readonly [string, string]>,
  eventDiveraResponses: scoped("event-divera-responses"),
  eventRestliste: scoped("event-restliste"),
  /** The open Pendenzen of an Ereignis – the count on the board's «Verlauf» button. */
  eventPendenzen: scoped("event-pendenzen"),
  standbyConflicts: scoped("standby-conflicts"),
  /** The Feld door's proof of place and code length, scoped to the link token. */
  feldContext: scoped("feld-context"),
}
