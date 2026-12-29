/**
 * The login-less /feld surface: link, Feld-Code door, person claim and the field actions.
 *
 * One slice of `apiClient` (`lib/api-client.ts` mixes every resource class into
 * the one client object). Methods go through the shared transport in `../http`.
 */

import { getApiUrl } from '../../env'
import { feldDeviceId } from '../../feld-device'
import { translateOutsideReact } from '../../i18n-messages'
import { markRestReachable, markRestUnreachable, linkRequest, request as httpRequest, REQUEST_TIMEOUT_MS, linkRequestVoid } from '../http'
import { detailOf, errorCodeOf, messageForErrorCode } from '../error-codes'
import { isRecord } from '../../utils/safe-storage'
import {
  ApiError,
  isRefusedStatus,
  NetworkError,
  type ApiFeldDuplicateCandidatesResponse,
  type ApiFieldRequestCreate,
  type ApiFeldAssignmentsResponse,
  type ApiAttendancePlan,
  type ApiFeldAccessState,
  type ApiFeldContextResponse,
  type ApiFeldUnlockResponse,
  type ApiFeldClaimResponse,
  type ApiFeldIncidentCreate,
  type ApiFeldIncidentCreated,
  type ApiFeldIncidentUpdate,
  type ApiFeldOwnReport,
  type ApiFeldMaterialResponse,
  type ApiFieldReportState,
  type ApiFieldReportUpdate,
  type ApiShareLink,
} from '../types'
import { duplicateQuery } from './incidents'

/**
 * Why the Feld-Code was refused — the four causes the door can produce.
 *
 * They are kept apart because the crew's next move differs for each: type it
 * again, wait, get a fresh link, or step outside and retry. `/feld` used to
 * collapse all four into one red «Falscher Code», which is the right answer in
 * exactly one of them.
 */
export type FeldUnlockFailure =
  /** The digits did not match. `attemptsLeft` is null against an older backend. */
  | { kind: 'wrong'; attemptsLeft: number | null }
  /** Too many failures from this IP — and a station NATs every phone, so this
   *  can be somebody else's typing. */
  | { kind: 'locked'; retryAfterSeconds: number; wholeEvent: boolean }
  /** The link token expired (30 days). The code cannot fix this. */
  | { kind: 'expired' }
  /** The phones of this Ereignis have ended, 48 h after its archiving. `reason` is the sentence. */
  | { kind: 'ended'; reason: string }
  /** The address is not the poster's link any more (backend `feld_reopen_qr`): scan the QR again. */
  | { kind: 'reopen' }
  /** The request never reached the server, or it had a fault: nothing was checked. */
  | { kind: 'offline' }
  /** Not a refusal: the code has another number of digits (backend 409 `code_length`, no try
   *  spent) – the door redraws its boxes. */
  | { kind: 'length'; codeLength: number }

/** What `unlockFeld` rejects with — always this, never a bare `Error`. */
export class FeldUnlockError extends Error {
  constructor(readonly failure: FeldUnlockFailure) {
    super(`feld unlock refused: ${failure.kind}`)
    this.name = 'FeldUnlockError'
  }
}

// The four field actions. Every one is token + assignment gated server-side;
// none of them writes an assignment, which is what keeps /feld out of the
// board's conflict model.
export function feldQuery(incidentId: string, action: string, personnelId: string, token: string): string {
  return (
    `/api/feld/incidents/${incidentId}/${action}` +
    `?token=${encodeURIComponent(token)}&personnel_id=${encodeURIComponent(personnelId)}`
  )
}

/** The sentence of a `feld_event_ended` body, else undefined. */
function endedReason(body: unknown): string | undefined {
  if (errorCodeOf(body) !== 'feld_event_ended') return undefined
  return messageForErrorCode(body) ?? detailOf(body)
}

export class FeldApi {
  // Feld (/feld) – the login-less field surface. One global link per Ereignis.
  //
  // Since plan 26 the link alone opens nothing: it is exchanged for an unlocked
  // token via the Feld-Code (`unlockFeld`), and that for a person-bound one when
  // somebody names themselves (`claimFeldPerson`). The phone stores the bound
  // token and stops using the link.
  /** `valid_until` is the link's own expiry (ISO), so a printed poster can say
   *  when it becomes waste paper. */
  async generateFeldLink(eventId: string): Promise<ApiShareLink> {
    return httpRequest<ApiShareLink>(
      `/api/feld/generate-link?event_id=${encodeURIComponent(eventId)}`,
      {
        method: 'POST',
        skipToast: true, // every caller says the failure itself
      }
    )
  }

  /** The door's proof of place and code length: station + Ereignis, with the LINK token alone.
   *  Plain fetch, silent failure — the code screen renders without the proof
   *  rather than blocking the door on a cosmetic fetch. Only «the access has ended» rejects
   *  (`FeldUnlockError`): no code opens this door. */
  async getFeldContext(token: string): Promise<ApiFeldContextResponse | null> {
    let ended: string | undefined
    try {
      const response = await fetch(
        `${getApiUrl()}/api/feld/context?token=${encodeURIComponent(token)}`,
        { credentials: 'include', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
      )
      const context: unknown = await response.json()
      if (response.ok) return context as ApiFeldContextResponse
      ended = endedReason(context)
    } catch {
      return null
    }
    if (ended) throw new FeldUnlockError({ kind: 'ended', reason: ended })
    return null
  }

  /** The Feld-Code, and how many devices redeemed it. Editor only. */
  async getFeldAccess(eventId: string): Promise<ApiFeldAccessState> {
    return httpRequest<ApiFeldAccessState>(`/api/feld/access?event_id=${encodeURIComponent(eventId)}`)
  }

  /** A new code. Logs nobody out — see `revokeFeldDevices` for that. */
  async regenerateFeldCode(eventId: string): Promise<ApiFeldAccessState> {
    return httpRequest<ApiFeldAccessState>(
      `/api/feld/access/regenerate?event_id=${encodeURIComponent(eventId)}`,
      { method: 'POST' }
    )
  }

  /** The emergency brake: every bound device for this Ereignis is logged out. */
  async revokeFeldDevices(eventId: string): Promise<ApiFeldAccessState> {
    return httpRequest<ApiFeldAccessState>(
      `/api/feld/access/revoke-devices?event_id=${encodeURIComponent(eventId)}`,
      { method: 'POST' }
    )
  }

  /** Step 2 of the door: the code buys an unlocked token *and* the picker.
   *
   *  Its own `fetch` rather than `request()`, and both reasons are the screen
   *  behind it (`app/feld/page.tsx`): the four ways this can fail have four
   *  different answers, so the status and the body have to survive the call —
   *  `request()` flattens them into one message and shows a toast. And a 429
   *  must come back as a 429: `request()` treats it as retryable and would
   *  sleep on a locked-out phone before reporting anything at all.
   *
   *  Rejects with `FeldUnlockError` and never with anything else. */
  /**
   * The Feld door for a phone that is logged in to Rück: `/unlock` without a code, let in on
   * the session cookie (server-side; any active account). Null when that is not on — no
   * session, an expired one, an older backend, no network — and the code screen takes over as
   * before; a refused attempt here costs no try. Only an expired LINK is said out loud
   * (`expired`), because no code fixes that either.
   */
  async unlockFeldWithSession(token: string): Promise<ApiFeldUnlockResponse | null> {
    const url = `${getApiUrl()}/api/feld/unlock?token=${encodeURIComponent(token)}`
    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch {
      return null
    }
    if (response.ok) {
      const unlocked: unknown = await response.json()
      return unlocked as ApiFeldUnlockResponse
    }
    if (response.status === 401 || response.status === 404) throw new FeldUnlockError({ kind: 'expired' })
    const body: unknown = await response.json().catch(() => undefined)
    const ended = endedReason(body)
    if (ended) throw new FeldUnlockError({ kind: 'ended', reason: ended })
    return null
  }

  async unlockFeld(token: string, code: string): Promise<ApiFeldUnlockResponse> {
    const url = `${getApiUrl()}/api/feld/unlock?token=${encodeURIComponent(token)}`
    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, device: feldDeviceId() }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      // No answer at all: a cellar, a Funkloch, a dead uplink. The code was
      // never checked, which is a different sentence from "wrong".
      console.warn('[API] Feld unlock did not reach the server:', error)
      markRestUnreachable(true)
      throw new FeldUnlockError({ kind: 'offline' })
    }
    markRestReachable()

    if (response.ok) {
      const unlocked: unknown = await response.json()
      return unlocked as ApiFeldUnlockResponse
    }

    // `detail` is an object on the two answers that carry numbers and a plain
    // string on everything else (including a backend older than this client).
    const body: unknown = await response.json().catch(() => undefined)
    const detail = isRecord(body) ? body.detail : undefined
    const field = (name: string): number | null => {
      const value = isRecord(detail) ? detail[name] : undefined
      return typeof value === 'number' ? value : null
    }

    if (response.status === 429) {
      // The header says the same thing, but CORS hides it from a split-origin
      // deployment — so the body is the source and the header the fallback.
      const header = Number(response.headers.get('Retry-After'))
      const seconds = field('retry_after') ?? (Number.isFinite(header) && header > 0 ? header : 300)
      // `event_locked`: every phone together guessed too often at this Ereignis – nobody
      // new gets in until the hour is over or the KP makes a new code.
      const wholeEvent = isRecord(detail) && detail.error === 'event_locked'
      throw new FeldUnlockError({ kind: 'locked', retryAfterSeconds: seconds, wholeEvent })
    }
    // The link token itself is gone: a poster that has hung there for 31 days.
    // No code helps, so the page must stop asking for one.
    if (response.status === 401 || response.status === 404) {
      throw new FeldUnlockError({ kind: 'expired' })
    }
    const ended = endedReason(body)
    if (ended) throw new FeldUnlockError({ kind: 'ended', reason: ended })
    // The URL carries a device credential, not the poster's link (a bookmarked or
    // shared address after unlocking). No code opens that door — it used to read
    // «Falscher Code», which sent people typing the right digits again and again.
    if (errorCodeOf(body) === 'feld_reopen_qr') throw new FeldUnlockError({ kind: 'reopen' })
    const codeLength = field('code_length')
    if (response.status === 409 && codeLength !== null) throw new FeldUnlockError({ kind: 'length', codeLength })
    // A server fault checked no code: «Falscher Code» would send people typing it again.
    if (!isRefusedStatus(response.status)) throw new FeldUnlockError({ kind: 'offline' })
    throw new FeldUnlockError({ kind: 'wrong', attemptsLeft: field('attempts_left') })
  }

  /** Revoke this field device before deleting its local credential. A 401 is already revoked.
   * Uses its own fetch so a field-only 401 cannot sign out the interactive app's user. */
  async logoutFeld(token: string): Promise<void> {
    let response: Response
    try {
      response = await fetch(`${getApiUrl()}/api/feld/logout?token=${encodeURIComponent(token)}`, {
        method: 'POST',
        credentials: 'include',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch {
      markRestUnreachable(true)
      throw new NetworkError()
    }
    markRestReachable()
    if (response.ok || response.status === 401) return
    throw new ApiError(translateOutsideReact('feld.access.failed'), response.status)
  }

  /** Step 3: this device is that person from now on. */
  async claimFeldPerson(token: string, personnelId: string): Promise<ApiFeldClaimResponse> {
    return linkRequest<ApiFeldClaimResponse>(`/api/feld/claim?token=${encodeURIComponent(token)}`, {
      method: 'POST',
      body: JSON.stringify({ personnel_id: personnelId }),
    })
  }

  /**
   * «Neue Meldung» — a Schadenplatz reported by somebody standing in front of it.
   *
   * `take_over` is the crew saying they will do it now; the response says which
   * of the three shapes that took (a stop on their Auftrag, a new Auftrag, or
   * just them), so the confirmation can be specific instead of "gespeichert".
   */
  /** «Möglicherweise dasselbe wie …» before a Meldung is sent from the field. */
  async getFeldDuplicateCandidates(
    personnelId: string,
    token: string,
    params: { lat: number; lng: number; address?: string | null },
  ): Promise<ApiFeldDuplicateCandidatesResponse> {
    const query = duplicateQuery(params)
    query.set('token', token)
    query.set('personnel_id', personnelId)
    return linkRequest<ApiFeldDuplicateCandidatesResponse>(`/api/feld/duplicates?${query.toString()}`, {
      skipToast: true,
      maxRetries: 0,
    })
  }

  async createFeldIncident(
    personnelId: string,
    token: string,
    payload: ApiFeldIncidentCreate,
  ): Promise<ApiFeldIncidentCreated> {
    return linkRequest<ApiFeldIncidentCreated>(
      `/api/feld/incidents?token=${encodeURIComponent(token)}&personnel_id=${personnelId}`,
      { method: 'POST', body: JSON.stringify(payload) },
    )
  }

  /**
   * Correct a Meldung you sent in yourself, while it is still «Eingegangen».
   *
   * 409 once the KP has disponiert it — at that point a crew is driving to the
   * address and it stops being the reporter's to change from a phone.
   */
  async updateFeldReport(
    incidentId: string,
    personnelId: string,
    token: string,
    payload: ApiFeldIncidentUpdate,
  ): Promise<ApiFeldOwnReport> {
    return linkRequest<ApiFeldOwnReport>(feldQuery(incidentId, 'report', personnelId, token), {
      method: 'PUT',
      body: JSON.stringify(payload),
    })
  }

  /**
   * Check yourself in or out of the Ereignis from the field (decision 10).
   *
   * The individual half of `/check-in`, which stays a page for the shared
   * tablet at the door. Same attendance row either way — one roll call.
   */
  async setFeldAttendance(personnelId: string, token: string, present: boolean): Promise<void> {
    await linkRequestVoid(
      `/api/feld/attendance/${personnelId}?token=${encodeURIComponent(token)}&present=${present}`,
      { method: 'POST' },
    )
  }

  /** «Ich komme um …» / «Ich bin da bis …» – the person's own plan (`ApiAttendancePlan`). */
  async setFeldAttendancePlan(personnelId: string, token: string, plan: ApiAttendancePlan): Promise<void> {
    await linkRequestVoid(
      `/api/feld/attendance/${personnelId}/plan?token=${encodeURIComponent(token)}`,
      { method: 'PUT', body: JSON.stringify(plan) },
    )
  }

  /** A short-lived form token so the Reko form can mount inside `/feld`. */
  async mintFeldRekoLink(
    incidentId: string,
    personnelId: string,
    token: string
  ): Promise<ApiShareLink> {
    return linkRequest<ApiShareLink>(
      feldQuery(incidentId, 'reko-link', personnelId, token),
      { method: 'POST' }
    )
  }

  async getFeldAssignments(personnelId: string, token: string): Promise<ApiFeldAssignmentsResponse> {
    // No transport toast: /feld says it itself («Keine Verbindung – Stand hh:mm», phone sweep 24.11.2026).
    return linkRequest<ApiFeldAssignmentsResponse>(
      `/api/feld/assignments/${personnelId}?token=${encodeURIComponent(token)}`,
      { skipToast: true },
    )
  }

  /**
   * Every material in the station and where it is — the Magazin's own view.
   *
   * The one read on this door that is not "only what is yours": a Materialwart
   * who sees only the units hanging off their own Schadenplätze cannot answer
   * "wo ist die zweite Tauchpumpe?". Gated on holding `magazin` in the Ereignis,
   * so it 403s for anybody else and the page never offers them the section.
   */
  async getFeldMaterial(personnelId: string, token: string): Promise<ApiFeldMaterialResponse> {
    return linkRequest<ApiFeldMaterialResponse>(
      `/api/feld/material?token=${encodeURIComponent(token)}&personnel_id=${personnelId}`
    )
  }

  /** "Angekommen". Idempotent – a second tap does not move the timestamp. */
  async feldReportArrived(incidentId: string, personnelId: string, token: string): Promise<ApiFieldReportState> {
    return linkRequest<ApiFieldReportState>(feldQuery(incidentId, 'arrived', personnelId, token), {
      method: 'POST',
    })
  }

  /** "Einsatz beendet". Does NOT close the card – that stays the KP's call. */
  async feldReportComplete(incidentId: string, personnelId: string, token: string): Promise<ApiFieldReportState> {
    return linkRequest<ApiFieldReportState>(feldQuery(incidentId, 'complete', personnelId, token), {
      method: 'POST',
    })
  }

  /** "Abholung nötig" / "abgeholt" – also the answer to the beendet follow-up. */
  async feldReportPickup(
    incidentId: string,
    personnelId: string,
    token: string,
    needed: boolean,
    note?: string | null
  ): Promise<ApiFieldReportState> {
    return linkRequest<ApiFieldReportState>(feldQuery(incidentId, 'pickup', personnelId, token), {
      method: 'POST',
      body: JSON.stringify({ needed, note: note ?? null }),
    })
  }

  /** Freitext-Meldung an den KP – a chip or a typed sentence. */
  async feldSendMessage(
    incidentId: string,
    personnelId: string,
    token: string,
    message: string | ApiFieldRequestCreate,
  ): Promise<void> {
    // A plain string is the chip / typed sentence every phone has always sent;
    // the object form is a structured «Material nötig» / «Verstärkung nötig» (R13).
    const body = typeof message === 'string' ? { message } : message
    await linkRequestVoid(feldQuery(incidentId, 'message', personnelId, token), {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  /** The KP twin (decision 28): the same three reports, dictated over the radio. */
  async setIncidentFieldReport(incidentId: string, update: ApiFieldReportUpdate): Promise<ApiFieldReportState> {
    return httpRequest<ApiFieldReportState>(`/api/incidents/${incidentId}/field-report`, {
      method: 'POST',
      body: JSON.stringify(update),
    })
  }
}
