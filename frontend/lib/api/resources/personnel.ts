/**
 * Personnel CRUD and attendance (check-in through the token and the board's door).
 *
 * One slice of `apiClient` (`lib/api-client.ts` mixes every resource class into
 * the one client object). Methods go through the shared transport in `../http`.
 */

import { linkRequest, request as httpRequest, requestVoid } from '../http'
import type { In } from '../wire'
import type {
  BulkCategorySortOrderUpdate,
  ApiPersonnel,
  ApiPersonnelListItem,
  ApiCheckInPoster,
  ApiCheckInPosterDone,
  ApiCheckInPosterState,
  ApiCheckInResponse,
  ApiCheckInStats,
  ApiPersonnelCreate,
  ApiPersonnelUpdate,
  ApiAttendancePlan,
  ApiAttendanceRecord,
  ApiAttendanceWrite,
  ApiShareLink,
} from '../types'

/** The header that names the writing tab in the push that follows (`lib/own-push.ts`). */
const originHeader = (origin: string | undefined) => (origin ? { 'X-KP-Origin': origin } : undefined)

export class PersonnelApi {
  // Resource Management - Personnel
  async getAllPersonnel(params?: { checked_in_only?: boolean; event_id?: string }): Promise<ApiPersonnel[]> {
    const queryParams = new URLSearchParams()
    if (params?.checked_in_only) {
      queryParams.append('checked_in_only', 'true')
    }
    if (params?.event_id) {
      queryParams.append('event_id', params.event_id)
    }
    const query = queryParams.toString() ? `?${queryParams.toString()}` : ''
    return httpRequest<ApiPersonnel[]>(`/api/personnel/${query}`)
  }

  /** `checkIn`: the Appell's guest – created and checked in at `guest_event_id` by this one
   *  request; the answer carries the attendance. */
  async createPersonnel(data: ApiPersonnelCreate, { checkIn = false, origin }: { checkIn?: boolean; origin?: string } = {}): Promise<ApiPersonnel> {
    return httpRequest<ApiPersonnel>(`/api/personnel/${checkIn ? '?check_in=true' : ''}`, {
      method: 'POST',
      body: JSON.stringify(data),
      headers: originHeader(origin),
    })
  }

  async updatePersonnel(id: string, data: ApiPersonnelUpdate): Promise<ApiPersonnel> {
    return httpRequest<ApiPersonnel>(`/api/personnel/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
  }

  async deletePersonnel(id: string): Promise<void> {
    return requestVoid(`/api/personnel/${id}`, {
      method: 'DELETE',
    })
  }

  async updatePersonnelCategorySortOrder(data: BulkCategorySortOrderUpdate): Promise<{ status: string; updated_categories: number }> {
    return httpRequest<{ status: string; updated_categories: number }>('/api/personnel/categories/sort-order', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  // Personnel Check-In
  async generateCheckInLink(eventId: string): Promise<ApiShareLink> {
    return httpRequest<ApiShareLink>(`/api/personnel/check-in/generate-link?event_id=${encodeURIComponent(eventId)}`, {
      method: 'POST',
      skipToast: true, // every caller says the failure itself
    })
  }

  async getCheckInList(token: string, checkedInOnly: boolean = false): Promise<{ personnel: ApiPersonnelListItem[]; event_id: string; event_name: string }> {
    return linkRequest<{ personnel: ApiPersonnelListItem[]; event_id: string; event_name: string }>(
      `/api/personnel/check-in/list?token=${encodeURIComponent(token)}&checked_in_only=${checkedInOnly}`,
      { skipToast: true, maxRetries: 0 },
    )
  }

  async checkInPersonnel(personnelId: string, token: string): Promise<ApiPersonnel> {
    return linkRequest<ApiPersonnel>(
      `/api/personnel/check-in/${personnelId}/in?token=${encodeURIComponent(token)}`,
      {
        method: 'POST',
      }
    )
  }

  async checkOutPersonnel(personnelId: string, token: string): Promise<ApiPersonnel> {
    return linkRequest<ApiPersonnel>(
      `/api/personnel/check-in/${personnelId}/out?token=${encodeURIComponent(token)}`,
      {
        method: 'POST',
      }
    )
  }

  /**
   * «‹Name› als Gast einchecken» – the link's walk-in door. A listed name checks that person
   * in; an unknown one becomes a guest of the link's Ereignis. 409 `checkin_guest_ask_kp`
   * when the door cannot settle the name. No toast here: the kiosk says each outcome itself.
   */
  async checkInGuest(token: string, name: string): Promise<ApiPersonnelListItem> {
    return linkRequest<ApiPersonnelListItem>(`/api/personnel/check-in/guest?token=${encodeURIComponent(token)}`, {
      method: 'POST',
      body: JSON.stringify({ name }),
      skipToast: true,
    })
  }

  // --- The fixed check-in poster --------------------------------------------

  /** The poster that is valid now, null without one (admin). */
  async getCheckInPoster(): Promise<ApiCheckInPoster | null> {
    return httpRequest<ApiCheckInPoster | null>('/api/check-in-poster')
  }

  /** Makes the poster, or a new one in its place: the old QR ends at once (admin). */
  async replaceCheckInPoster(): Promise<ApiCheckInPoster> {
    return httpRequest<ApiCheckInPoster>('/api/check-in-poster', { method: 'POST', skipToast: true })
  }

  async getCheckInPosterState(token: string): Promise<ApiCheckInPosterState> {
    return linkRequest<ApiCheckInPosterState>(`/api/check-in-poster/open?token=${encodeURIComponent(token)}`, {
      skipToast: true,
      maxRetries: 0,
    })
  }

  /** Checks in the person of this name. The page says each refusal itself (409 with a code). */
  async checkInByPoster(token: string, person: In<'CheckInPosterName'>): Promise<ApiCheckInPosterDone> {
    return linkRequest<ApiCheckInPosterDone>(`/api/check-in-poster/in?token=${encodeURIComponent(token)}`, {
      method: 'POST',
      body: JSON.stringify(person),
      skipToast: true,
    })
  }

  // --- The same three routes through the board's door -----------------------
  // Same endpoints, same rows; the difference is that these carry the editor's
  // cookie and name the Ereignis explicitly, because only the token knows it
  // otherwise. Kept as separate methods rather than an optional argument so a
  // call site cannot accidentally send neither (which the backend refuses).

  /** Roll-call list for the board: the whole roster, including unavailable people. */
  async getEventCheckInList(eventId: string): Promise<{ personnel: ApiPersonnelListItem[]; event_id: string; event_name: string }> {
    return httpRequest<{ personnel: ApiPersonnelListItem[]; event_id: string; event_name: string }>(
      `/api/personnel/check-in/list?event_id=${encodeURIComponent(eventId)}&include_unavailable=true`
    )
  }

  /** `resume`: the board's undo of its own check-out – the `checked_out_at` that check-out
   *  answered. The same stint continues («anwesend seit» and the plan kept); a 409 when that
   *  departure is gone (somebody checked the person in or out since).
   *  `fromStart`: the Appell's tick – a first arrival starts at the Ereignisbeginn.
   *  `expected` (here and on the check-out): the record the Appell showed, stints and plan –
   *  a 409 `attendance_changed` when it is another by now.
   *  `origin` (on every write here): the tab's name for its own push, see `lib/own-push.ts`. */
  async checkInPersonnelForEvent(
    personnelId: string,
    eventId: string,
    { resume, fromStart = false, expected, origin }: { resume?: string; fromStart?: boolean; expected?: ApiAttendanceRecord; origin?: string } = {},
  ): Promise<ApiCheckInResponse> {
    return httpRequest<ApiCheckInResponse>(
      `/api/personnel/check-in/${personnelId}/in?event_id=${encodeURIComponent(eventId)}${resume ? `&resume=${encodeURIComponent(resume)}` : ''}${fromStart ? '&from_start=true' : ''}`,
      { method: 'POST', headers: originHeader(origin), ...(expected && { body: JSON.stringify({ expected }) }) }
    )
  }

  /** `onlyIfFree`: the check-out without a question (person popover, Appell) – a 409 when an
   *  assignment or a function binds the person after all. */
  async checkOutPersonnelForEvent(
    personnelId: string,
    eventId: string,
    { onlyIfFree = false, expected, origin }: { onlyIfFree?: boolean; expected?: ApiAttendanceRecord; origin?: string } = {},
  ): Promise<ApiCheckInResponse> {
    return httpRequest<ApiCheckInResponse>(
      `/api/personnel/check-in/${personnelId}/out?event_id=${encodeURIComponent(eventId)}${onlyIfFree ? '&only_if_free=true' : ''}`,
      { method: 'POST', headers: originHeader(origin), ...(expected && { body: JSON.stringify({ expected }) }) }
    )
  }

  /** «kommt um» / «geht um»: the board's popover (editor session + `eventId`) or the check-in
   *  link (`token`). The Appell writes its plan with the record (`correctAttendanceTimes`). */
  async setAttendancePlan(
    personnelId: string,
    door: { eventId: string } | { token: string },
    plan: ApiAttendancePlan,
  ): Promise<ApiPersonnelListItem> {
    const path = `/api/personnel/check-in/${personnelId}/plan`
    const body = { method: 'PUT', body: JSON.stringify(plan) }
    return 'token' in door
      ? linkRequest<ApiPersonnelListItem>(`${path}?token=${encodeURIComponent(door.token)}`, body)
      : httpRequest<ApiPersonnelListItem>(`${path}?event_id=${encodeURIComponent(door.eventId)}`, body)
  }

  /** The Appell's record write: every stint of the person, oldest first (none for «war nie
   *  da»), and the plan. Board only. `expected` is the record the Appell showed when the edit
   *  was opened – 409 `attendance_changed` when it is another by now. */
  async correctAttendanceTimes(
    personnelId: string,
    eventId: string,
    times: ApiAttendanceWrite,
    { origin }: { origin?: string } = {},
  ): Promise<ApiCheckInResponse> {
    return httpRequest<ApiCheckInResponse>(
      `/api/personnel/check-in/${personnelId}/times?event_id=${encodeURIComponent(eventId)}`,
      { method: 'PUT', body: JSON.stringify(times), headers: originHeader(origin) }
    )
  }

  /** `correctAttendanceTimes` for several people in one step, each with its own `expected`: the
   *  Appell's undo and redo. `skipped` names the people it left alone. */
  async correctAttendanceTimesOfMany(
    eventId: string,
    people: (ApiAttendanceWrite & { personnel_id: string })[],
    { origin }: { origin?: string } = {},
  ): Promise<{ written: ApiCheckInResponse[]; skipped: string[] }> {
    return httpRequest(`/api/personnel/check-in/event/${encodeURIComponent(eventId)}/times`, {
      method: 'PUT',
      body: JSON.stringify({ people }),
      headers: originHeader(origin),
    })
  }

  /** "Alle auschecken" – everyone still present goes to `gegangen`, in one step. Board only.
   *  Answers exactly the people it checked out, as they are now. */
  async checkOutAllPersonnel(eventId: string, { origin }: { origin?: string } = {}): Promise<ApiCheckInResponse[]> {
    return httpRequest<ApiCheckInResponse[]>(
      `/api/personnel/check-in/event/${encodeURIComponent(eventId)}/out-all`,
      { method: 'POST', headers: originHeader(origin) }
    )
  }

  async getEventCheckInStats(eventId: string): Promise<ApiCheckInStats> {
    return httpRequest<ApiCheckInStats>(
      `/api/personnel/check-in/stats?event_id=${encodeURIComponent(eventId)}`
    )
  }
}
