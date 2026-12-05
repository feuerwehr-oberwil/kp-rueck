/**
 * Deployment role, demo mode, the first-run setup and the telemetry consent.
 *
 * One slice of `apiClient` (`lib/api-client.ts` mixes every resource class into
 * the one client object). Methods go through the shared transport in `../http`.
 */

import { request as httpRequest, requestVoid } from '../http'
import type {
  ApiDeployment,
  ApiStandby,
  ApiStandbyConflicts,
  ApiSetupStatus,
  ApiSetupClaim,
  ApiSetupResult,
  ApiDemoOn,
  ApiTelemetryConsentUpdate,
  ApiTelemetryStatus,
  DemoSandbox,
  DemoStatus,
} from '../types'

/** The consent card's calls (Einstellungen › Fehlerberichte): no toast and no board-wide outage.
 *  The card says a failure in its own line (`components/settings/telemetry-settings.tsx`). */
const IN_CARD = { skipToast: true, reportsOutage: false } as const

export class SystemApi {
  /**
   * What this deployment is allowed to do to the outside world.
   *
   * Public, and read at runtime rather than baked in at build time: the same image runs in
   * production and on staging, so the role can only come from the server it is talking to.
   * Returns null when the backend cannot be reached – the caller then assumes production,
   * which changes nothing on screen.
   */
  async getDeployment(): Promise<ApiDeployment | null> {
    try {
      return await httpRequest<ApiDeployment>('/api/deployment', { skipToast: true })
    } catch {
      return null
    }
  }

  /** The standby mirror (`mirror: false` on any other deployment). Quiet on failure: the band
   *  then simply keeps what it last knew. */
  async getStandby(): Promise<ApiStandby | null> {
    try {
      return await httpRequest<ApiStandby>('/api/standby', { skipToast: true })
    } catch {
      return null
    }
  }

  /** «Dieses Ereignis offline übernehmen» on the standby box (editors and admins). */
  async takeOverEvent(eventId: string): Promise<ApiStandby> {
    return httpRequest<ApiStandby>(`/api/standby/events/${encodeURIComponent(eventId)}/takeover`, { method: 'POST' })
  }

  /** «Hier übernehmen» on the hosted board: take an Ereignis back from the box (editors and admins). */
  async takeBackEvent(eventId: string): Promise<ApiStandby> {
    return httpRequest<ApiStandby>(`/api/standby/events/${encodeURIComponent(eventId)}/lead`, { method: 'POST' })
  }

  async getStandbyConflicts(eventId: string): Promise<ApiStandbyConflicts> {
    return httpRequest<ApiStandbyConflicts>(`/api/standby/events/${encodeURIComponent(eventId)}/conflicts`)
  }

  /** Decide a conflict on the system that leads: keep, take the other, or (text) both joined. */
  async resolveStandbyConflict(
    conflictId: string,
    choice: 'kept' | 'other' | 'both',
    text?: Record<string, string>,
  ): Promise<void> {
    await requestVoid(`/api/standby/conflicts/${encodeURIComponent(conflictId)}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ choice, text }),
    })
  }

  // Demo Mode
  /** The demo instance's reset schedule, or null off the demo (and when unreachable). */
  async getDemoStatus(): Promise<ApiDemoOn | null> {
    try {
      const result = await httpRequest<DemoStatus>('/api/demo/status', { skipToast: true })
      return result.demo ? result : null
    } catch {
      return null
    }
  }

  async createDemoSandbox(): Promise<DemoSandbox> {
    return httpRequest<DemoSandbox>('/api/demo/sandbox', {
      method: 'POST',
      skipToast: true,
    })
  }

  // Telemetry consent (admins – Einstellungen › Fehlerberichte): `IN_CARD`.

  /** What this instance sends and whether it may, with the last payloads verbatim. */
  async getTelemetry(): Promise<ApiTelemetryStatus> {
    return httpRequest<ApiTelemetryStatus>('/api/diag/telemetry', IN_CARD)
  }

  /** Answer the consent question, or change the answer. «off» also discards what is still queued. */
  async setTelemetryConsent(consent: ApiTelemetryConsentUpdate['consent']): Promise<void> {
    const body: ApiTelemetryConsentUpdate = { consent }
    await requestVoid('/api/diag/telemetry/consent', { method: 'PUT', body: JSON.stringify(body), ...IN_CARD })
  }

  /** A fresh install id: cuts the link to everything sent so far. */
  async resetInstallId(): Promise<void> {
    await requestVoid('/api/diag/telemetry/install-id', { method: 'POST', ...IN_CARD })
  }

  // First-run setup (unauthenticated — the wizard at /setup)

  /**
   * Whether this deployment has been claimed by a station yet. Returns null when the
   * backend cannot be reached — callers fail open (the login page stays a login page).
   */
  async getSetupStatus(): Promise<ApiSetupStatus | null> {
    // No retries and a short timeout, unlike every other GET: the setup and
    // login pages block their first paint on this answer, and "fail open into
    // the form after a few seconds" beats a minute of spinner behind the
    // default 3×20s retry ladder when the backend is down or still booting.
    try {
      return (
        (await httpRequest<ApiSetupStatus>('/api/setup/status', {
          skipToast: true,
          maxRetries: 0,
          signal: AbortSignal.timeout(4_000),
        })) ?? null
      )
    } catch {
      return null
    }
  }

  /**
   * Claim the board: names the station and creates the admin account.
   * Rejects with a 409 `ApiError` when someone else already claimed it,
   * 422 when the password is too short, 403 when the Einrichtungscode is
   * missing or wrong, 429 after too many wrong codes.
   */
  async claimSetup(data: ApiSetupClaim): Promise<ApiSetupResult> {
    return httpRequest<ApiSetupResult>('/api/setup', {
      method: 'POST',
      body: JSON.stringify(data),
      skipToast: true,
    })
  }
}
