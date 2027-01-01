/**
 * Users, the print queue, first-run setup and demo mode — the system-level
 * shapes that used to sit at the end of `lib/api-client.ts`. Moved verbatim
 * (2026-09-23); `api-client` still re-exports them through the barrel.
 */

import type { In, Out } from '../wire'

// User Management Types
export type ApiUser = Out<'User'>
/** A browser marked as «Stations-PC» (`backend/app/auth/station_devices.py`). */
export type ApiStationDevice = Out<'StationDeviceResponse'>

export type ApiUserCreate = In<'UserCreate'>

export type ApiUserUpdate = In<'UserUpdate'>

// Print Job Types
export type ApiPrinterStatus = Out<'PrinterStatusResponse'>

export type ApiQRCodePrintRequest = In<'PrintQRCodeRequest'>

export type ApiPrintJob = Out<'PrintJobResponse'>

// First-Run Setup Types
export type ApiSetupStatus = Out<'SetupStatusResponse'>

export type ApiSetupClaim = In<'SetupClaimRequest'>

export type ApiSetupResult = Out<'SetupClaimResponse'>

// Demo Mode Types
/** A demo instance and its next reset. */
export type ApiDemoOn = Out<'DemoOn'>

/** `demo: false` carries nothing else; a demo instance names its next reset. */
export type DemoStatus = Out<'DemoOff'> | ApiDemoOn

export type DemoSandbox = Out<'DemoSandboxResponse'>

// Telemetry Types (Einstellungen › Fehlerberichte)
/** What this instance sends and whether it may. `decided` is false while nobody has ever
 *  answered – not the same state as a deliberate «off». */
export type ApiTelemetryStatus = Out<'TelemetryStatus'>

/** The request model takes any string; the two answers the server accepts are the status's. */
export type ApiTelemetryConsentUpdate = In<'ConsentUpdate'> & Pick<ApiTelemetryStatus, 'consent'>
