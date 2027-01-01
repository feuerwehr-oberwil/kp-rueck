/**
 * Frontend types for Incident and Event management
 * Maps to backend incident/event schema with client-side convenience
 */

import type {
  IncidentType as ApiIncidentType,
  IncidentPriority as ApiIncidentPriority,
  IncidentStatus as ApiIncidentStatus,
} from '@/lib/api-client'

// Re-export API types for consistency
export type IncidentType = ApiIncidentType
export type IncidentPriority = ApiIncidentPriority
export type IncidentStatus = ApiIncidentStatus

/**
 * Event (Ereignis) - High-level container for emergency scenarios
 */
export interface Event {
  id: string // UUID
  name: string
  training_flag: boolean
  created_at: Date
  updated_at: Date
  archived_at: Date | null
  /** Who archived it, as the board names them; null before 12.2026 and on a viewer link. */
  archived_by: string | null
  last_activity_at: Date
  /** Until when it counts as running without new activity (`lib/recent-events.ts`). */
  active_until: Date
  incident_count: number
  /** Real alarms whose card stands on its board. */
  alarm_count: number
  /** An alarm opened it, not a person. */
  opened_by_alarm: boolean
  /** «Später» on the start panel, for every screen (`components/board/start-panel.tsx`). */
  start_panel_closed: boolean
}

/**
 * Assigned vehicle with details
 */
export interface AssignedVehicle {
  assignment_id: string // UUID of assignment record
  vehicle_id: string // UUID of vehicle
  name: string // Vehicle name (e.g., "TLF 1")
  type: string // Vehicle type (e.g., "TLF", "DLK")
  assigned_at: Date
  driver_stay: boolean // Whether driver+car should stay on scene
}

/**
 * Frontend incident representation
 * Coordinates are parsed to numbers, dates to Date objects
 */
export interface Incident {
  id: string // UUID
  event_id: string // UUID - reference to parent event
  /** The Einsatz number within its Ereignis («14»); absent from a share-link payload. */
  number?: number | null
  title: string
  type: IncidentType
  priority: IncidentPriority
  location_address: string | null
  location_lat: number | null
  location_lng: number | null
  status: IncidentStatus
  description: string | null
  source?: string // Origin: "operator" (dashboard) or "intake" (public token form). Absent on locally-built incidents.
  nachbarhilfe: boolean // Neighboring station assistance flag
  am_warten: boolean // Delayed/waiting emergency
  zu_fuss: boolean // Personnel go by foot (not by vehicle)
  created_at: Date
  updated_at: Date
  created_by: string | null // UUID
  completed_at: Date | null
  status_changed_at: Date | null // Timestamp of last status transition
  assigned_vehicles: AssignedVehicle[] // List of assigned vehicles
  has_completed_reko?: boolean // Whether a non-draft reko report exists
  reko_arrived_at?: Date | null // When reko personnel arrived on site
  /** Server-computed short label for location_address (home city stripped). */
  location_display?: string | null
}

/**
 * Every incident type, in the order a picker lists them: Elementarereignis (the
 * storm-night default) first, the rest alphabetical by the German label. The
 * words live in the catalogue (`incidents.types.*`, `getIncidentTypeLabel`) –
 * never in a map here, or a French device reads German types on the phone.
 */
export const INCIDENT_TYPES = [
  'elementarereignis',
  'bma_unechte_alarme',
  'brandbekaempfung',
  'chemiewehr',
  'dienstleistungen',
  'diverse_einsaetze',
  'einsatz_bahnanlagen',
  'gerettete_menschen',
  'gerettete_tiere',
  'oelwehr',
  'strahlenwehr',
  'strassenrettung',
  'technische_hilfeleistung',
] as const satisfies readonly IncidentType[]

/** Whether an API string is one of the known types. */
export function isIncidentType(value: string): value is IncidentType {
  return (INCIDENT_TYPES as readonly string[]).includes(value)
}

/**
 * Narrow an API string back into the union, rather than casting it.
 *
 * The wire carries a plain `string` for the type; anything unrecognised falls
 * back to the same default a new Meldung starts on, so an unknown value shows a
 * label instead of `undefined` on a phone at 02:00.
 */
export function asIncidentType(value: string | undefined): IncidentType {
  return value && isIncidentType(value) ? value : 'elementarereignis'
}


/**
 * Status groups for map filtering
 * Groups incident statuses by workflow stage
 */
export type StatusGroup = 'open' | 'active' | 'completed'

/**
 * Map individual statuses to their group
 */
export const STATUS_TO_GROUP: Record<IncidentStatus, StatusGroup> = {
  incoming: 'open',
  reko: 'open',
  reko_done: 'open',
  enroute: 'active',
  active: 'active',
  returning: 'completed',
  complete: 'completed',
}

/**
 * Is this wire string one of our statuses?
 *
 * Backed by `STATUS_TO_GROUP` because `Record<IncidentStatus, …>` makes it
 * exhaustive by construction: add a status to the union and this stops
 * compiling until the table lists it. `Object.hasOwn`, not `in`: «constructor»
 * is not a status. Status names live in messages/de.json only.
 */
export function isIncidentStatus(value: string): value is IncidentStatus {
  return Object.hasOwn(STATUS_TO_GROUP, value)
}

/**
 * Border style for status groups on map markers
 * Uses stroke-dasharray values for SVG
 */
export const STATUS_GROUP_BORDER_STYLE: Record<StatusGroup, { dasharray: string; opacity: number }> = {
  open: { dasharray: '4,3', opacity: 1 },      // Dashed border - needs attention
  active: { dasharray: 'none', opacity: 1 },   // Solid border - in progress
  completed: { dasharray: '2,2', opacity: 0.6 }, // Dotted border with reduced opacity - done
}
