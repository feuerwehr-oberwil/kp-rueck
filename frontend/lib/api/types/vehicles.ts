/**
 * Vehicle + GPS / Traccar types.
 */

import type { In, Out } from '../wire'

export type ApiVehicle = Out<'Vehicle'>

export type ApiVehicleCreate = In<'VehicleCreate'>

export type ApiVehicleUpdate = In<'VehicleUpdate'>

/** A fleet vehicle with its driver and every Auftrag and Einsatz it serves in one event. */
export type ApiVehicleStatus = Out<'VehicleStatusResponse'>

// Traccar GPS Tracking Types
export type ApiTraccarStatus = Out<'TraccarStatusResponse'>

export type ApiVehiclePosition = Out<'VehiclePositionResponse'>

/** Active simulated GPS drive (Übungssteuerung). */
export type ApiGpsSimDrive = Out<'GpsSimDriveResponse'>

export type ApiGpsSimStopped = Out<'GpsSimStopped'>

export type ApiVehicleTrail = Out<'VehicleTrailResponse'>
