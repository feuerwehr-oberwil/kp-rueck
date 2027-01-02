"""Errors with a stable code the client can say in its own language.

Backend error text is German. That is fine for the board's operators, but the `/feld`
phone (and the Reko form it opens) is held by whoever is on the crew, and a
French-speaking firefighter read «Bitte den Code neu eingeben.» on a French page. So a
crew-facing error (`/feld`, the Reko form, photo uploads) carries a ``code`` next to
its ``detail``:

    {"detail": "Bitte den Code neu eingeben.", "code": "feld_code_reenter"}

A code whose sentence needs a number carries it in ``params`` (``{"max_mb": 10}``),
under the same name as the ICU placeholder in the catalogue.

``detail`` stays the German sentence — an older client, curl and the logs keep working
unchanged. The client looks ``code`` up in ``errors.codes.<code>`` (``messages/*.json``,
``frontend/lib/api/error-codes.ts``) and falls back to ``detail`` when it does not know
it. A code is a contract: never rename one, add a new one instead.
``tests/test_api/test_error_codes.py`` holds every code to a German and a French
string in the frontend catalogues.

The Feld door's own three answers (``locked`` / ``code_required`` / ``wrong_code``)
already carried a code in ``detail.error`` before this existed and are read that way.

Two ways to raise one. A route raises ``CodedHTTPException``. CRUD and services raise
``DomainError`` – a refusal of the domain (a closed Einsatz, a released assignment), not an
HTTP concern – and ``coded_error_handler`` (registered in ``main.py``) answers both with the
same body. Do not catch a ``DomainError`` in a route just to re-raise it; catch it only
where the route says something else. A plain ``ValueError`` is a bug and answers 500.
"""

from collections.abc import Mapping
from enum import StrEnum

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse


class ErrorCode(StrEnum):
    # The link and the device
    FELD_TOKEN_INVALID = "feld_token_invalid"  # noqa: S105 — an error code, not a secret
    FELD_DEVICE_SIGNED_OUT = "feld_device_signed_out"
    FELD_CODE_REENTER = "feld_code_reenter"
    FELD_REOPEN_QR = "feld_reopen_qr"
    FELD_CODE_FIRST = "feld_code_first"
    FELD_DEVICE_NOT_SIGNED_IN = "feld_device_not_signed_in"
    FELD_FORM_TOKEN_INVALID = "feld_form_token_invalid"  # noqa: S105 — an error code, not a secret
    # 48 hours after the archiving (410; `crud/feld/access.py`; params: station). What the phone
    # still holds stays on it, and the access comes back when the Ereignis is opened again.
    FELD_EVENT_ENDED = "feld_event_ended"
    # Who may do what
    FELD_EVENT_NOT_FOUND = "feld_event_not_found"
    FELD_PERSON_NOT_FOUND = "feld_person_not_found"
    FELD_PERSON_NO_ACCESS = "feld_person_no_access"
    FELD_NOT_MAGAZIN = "feld_not_magazin"
    FELD_INCIDENT_NOT_ASSIGNED = "feld_incident_not_assigned"
    FELD_REPORT_NOT_YOURS = "feld_report_not_yours"
    FELD_REPORT_TAKEN_OVER = "feld_report_taken_over"
    FELD_TOKEN_OTHER_PERSON = "feld_token_other_person"  # noqa: S105 — an error code, not a secret
    # «Ich bin da bis …» that ends before it starts (/feld and the board's Appell)
    FELD_PLAN_INVALID = "feld_plan_invalid"
    # «Zusammenführen» from /feld (R2)
    FELD_MERGE_TARGET_CLOSED = "feld_merge_target_closed"
    FELD_MERGE_REFUSED = "feld_merge_refused"
    INCIDENT_NOT_FOUND = "incident_not_found"
    # A status move from a stale board: somebody else moved the card first (409, the board
    # opens «Gerade geändert»; params: status, seconds_ago, changed_by?, released?).
    INCIDENT_STATUS_CHANGED = "incident_status_changed"
    # A text save from a stale board: somebody else saved that field first (409; the field
    # keeps the draft and asks; params: field, current, changed_at?, changed_by?).
    TEXT_CONFLICT = "text_conflict"
    # The board reads these instead of matching the German ``detail`` (COPY-14): an assign
    # that lost a race to another board (409; the client says it in its own sentence) and an
    # unmerge of a report that is not merged (any more) – a second click, answered quietly.
    ASSIGNMENT_RACE = "assignment_race"
    # The board assigned a resource that is Jetzt on another Einsatz or Auftrag (owner pick 2B,
    # 24.11.2026: never on two – move it or plan it «Danach»). params: holders (comma-separated).
    RESOURCE_BUSY = "resource_busy"
    # «Danach vormerken» that cannot exist (closed target, consumable, already there).
    PLAN_REFUSED = "plan_refused"
    INCIDENT_ALREADY_RESTORED = "incident_already_restored"
    INCIDENT_RESTORE_MERGED = "incident_restore_merged"
    INCIDENT_RESTORE_CONFLICT = "incident_restore_conflict"
    INCIDENT_RESTORE_RESOURCE_CONFLICT = "incident_restore_resource_conflict"
    INCIDENT_NOT_MERGED = "incident_not_merged"
    # «‹Name› als Gast einchecken» at the door: a name the link cannot settle alone (several
    # people of that name, somebody marked unavailable, the Ereignis's guest limit) – 409.
    CHECKIN_GUEST_ASK_KP = "checkin_guest_ask_kp"
    # The fixed check-in poster (`services/checkin_poster.py`) – 409 each
    CHECKIN_POSTER_NONE_OPEN = "checkin_poster_none_open"
    CHECKIN_POSTER_CHOOSE = "checkin_poster_choose"
    CHECKIN_POSTER_ASK_KP = "checkin_poster_ask_kp"
    # The Reko form (`/reko`, opened from a board link or from /feld)
    REKO_LINK_INVALID = "reko_link_invalid"
    REKO_REPORT_NOT_FOUND = "reko_report_not_found"
    REKO_REPORT_NO_ACCESS = "reko_report_no_access"
    # A PATCH of the report a merged-away card kept (409; the tab reloads)
    REKO_REPORT_MERGED = "reko_report_merged"
    # Photos
    PHOTO_NOT_FOUND = "photo_not_found"
    PHOTO_DEMO_TOO_LARGE = "photo_demo_too_large"
    PHOTO_DEMO_LIMIT = "photo_demo_limit"
    PHOTO_INVALID_EXTENSION = "photo_invalid_extension"
    PHOTO_INVALID = "photo_invalid"
    PHOTO_TOO_LARGE = "photo_too_large"
    PHOTO_TOO_MANY_PIXELS = "photo_too_many_pixels"
    PHOTO_LIMIT = "photo_limit"
    # A write on the standby box while the hosted board leads (middleware/standby_readonly.py).
    STANDBY_READ_ONLY = "standby_read_only"
    # `assignments.ensure_assignable`: why a resource may not go onto an Einsatz or Auftrag
    # (409; params: name where the sentence names the resource).
    RESOURCE_ARCHIVED = "resource_archived"
    RESOURCE_OUT_OF_SERVICE = "resource_out_of_service"
    EVENT_ARCHIVED = "event_archived"
    # A reading login asks for an archived Ereignis (403, `app/archive_scope.py`).
    EVENT_ARCHIVED_EDITORS_ONLY = "event_archived_editors_only"
    # A Microsoft login that no administrator allowed yet (403, `auth/dependencies.py`).
    ACCOUNT_PENDING = "account_pending"
    # Marking a «Stations-PC» for an account that must not stay signed in (409,
    # `auth/station_devices.py`).
    STATION_DEVICE_ADMIN = "station_device_admin"
    STATION_DEVICE_NO_ACCOUNT = "station_device_no_account"
    # New open work on an archived Ereignis (409; a desk that missed the archive): a card, a
    # reopen, restore or unmerge, a check-in, a Pendenz, an Abholung (`events.ensure_event_open`).
    EVENT_ARCHIVED_NO_NEW = "event_archived_no_new"
    # The archive check the dialog showed is out of date (409): the dialog checks again.
    EVENT_ARCHIVE_CHECK_CHANGED = "event_archive_check_changed"
    # The Einsatzende typed for the Einsatztagebuch is earlier than the Ereignis began (422).
    EINSATZENDE_BEFORE_BEGIN = "einsatzende_before_begin"
    PERSON_GUEST_ELSEWHERE = "person_guest_elsewhere"
    INCIDENT_CLOSED = "incident_closed"
    AUFTRAG_CLOSED = "auftrag_closed"
    # An edit of an assignment whose resource was released meanwhile (409).
    ASSIGNMENT_RELEASED = "assignment_released"
    # 422s: the Einsatzleiter flag on a vehicle or material, «bleibt vor Ort» on a non-vehicle.
    LEADER_NOT_PERSONNEL = "leader_not_personnel"
    DRIVER_STAY_NOT_VEHICLE = "driver_stay_not_vehicle"
    # An id that is no resource (404), or a resource of another type than declared (422).
    RESOURCE_NOT_FOUND = "resource_not_found"
    RESOURCE_TYPE_MISMATCH = "resource_type_mismatch"
    # «Übertragen» and its undo (409; params: names for the conflict).
    TRANSFER_CHANGED = "transfer_changed"
    TRANSFER_SOURCE_CLOSED = "transfer_source_closed"
    TRANSFER_ALREADY_STOP = "transfer_already_stop"
    TRANSFER_AUFTRAG_CLOSED = "transfer_auftrag_closed"
    TRANSFER_NOTHING = "transfer_nothing"
    REKO_HANDOVER_NOTHING = "reko_handover_nothing"
    TRANSFER_CONFLICT = "transfer_conflict"
    # An Einsatz of another Ereignis as a stop or a transfer target (409).
    INCIDENT_OTHER_EVENT = "incident_other_event"
    # Sonderfunktionen: a driver needs a vehicle and no other function takes one, a key the
    # station does not have (422); a vehicle has one driver, and a driver change names the
    # vehicle the person leaves (409; params: function for the unknown key).
    DRIVER_NEEDS_VEHICLE = "driver_needs_vehicle"
    VEHICLE_ONLY_FOR_DRIVER = "vehicle_only_for_driver"
    FUNCTION_UNKNOWN = "function_unknown"
    VEHICLE_HAS_DRIVER = "vehicle_has_driver"
    DRIVER_MOVED = "driver_moved"
    # Check-in, check-out and the attendance plan (409).
    PERSON_UNAVAILABLE = "person_unavailable"
    PERSON_STILL_ASSIGNED = "person_still_assigned"
    # A guarded attendance write whose record is not the one its surface showed (409).
    ATTENDANCE_CHANGED = "attendance_changed"
    # `check_in` on a new person who is no guest of an Ereignis (422).
    GUEST_CHECK_IN_NEEDS_EVENT = "guest_check_in_needs_event"
    # An assign onto an Einsatz that was deleted or merged meanwhile (409).
    INCIDENT_NOT_ON_BOARD = "incident_not_on_board"
    # Delete before archive (409).
    EVENT_NOT_ARCHIVED = "event_not_archived"
    # A bell dismissal of a row rewritten since the operator saw it (409; the bell reloads).
    NOTIFICATION_CHANGED = "notification_changed"
    # The board's own routes (api/incidents.py, api/divera.py, api/print.py).
    EVENT_NOT_FOUND = "event_not_found"
    # Demo mode: an Ereignis holds at most `max` Einsätze (403).
    DEMO_INCIDENT_LIMIT = "demo_incident_limit"
    # Demo mode: one visit owns at most `max` Ereignisse (409).
    DEMO_EVENT_LIMIT = "demo_event_limit"
    # Demo mode: every visitor sandbox is taken (503, `api/health.py` DEMO_SANDBOX_MAX).
    DEMO_FULL = "demo_full"
    # Demo mode: a write to the station's data, which every visitor shares (403, `demo_station.py`).
    DEMO_STATION_DATA = "demo_station_data"
    # An Einsatz put into an Auftrag that is gone or belongs to another Ereignis (400).
    AUFTRAG_NOT_FOUND = "auftrag_not_found"
    AUFTRAG_OTHER_EVENT = "auftrag_other_event"
    COORDINATES_INCOMPLETE = "coordinates_incomplete"
    # Meldungen and Anforderungen from the board's Feld tab.
    FIELD_MESSAGE_EMPTY = "field_message_empty"
    FIELD_REQUEST_NOT_FOUND = "field_request_not_found"
    FIELD_REQUEST_CHANGED = "field_request_changed"
    PICKUP_DONE = "pickup_done"
    UNMERGE_CONFLICT = "unmerge_conflict"
    # The alarm pool and the Divera webhook.
    ALARM_EXISTS = "alarm_exists"
    ALARM_WEBHOOK_FAILED = "alarm_webhook_failed"
    # An inbound alarm (POST /api/alarms, the Divera and FireHub webhooks) without the right
    # shared secret, or on a station that configured none (403). One code for both: an
    # unauthenticated caller does not learn whether a secret is set; the log says which.
    ALARM_WEBHOOK_SECRET_INVALID = "alarm_webhook_secret_invalid"  # noqa: S105 — an error code, not a secret
    ALARM_NOT_FOUND = "alarm_not_found"
    ALARM_ALREADY_ATTACHED = "alarm_already_attached"
    ALARM_TRAINING_ONLY = "alarm_training_only"
    # «Fahrzeug fällt aus» in the Übung: every assigned, ready vehicle already broke down (409).
    TRAINING_NO_VEHICLE_TO_BREAK = "training_no_vehicle_to_break"
    # A vehicle that broke down in this Übung is assigned again in the same Übung (409).
    TRAINING_VEHICLE_DOWN = "training_vehicle_down"
    # The undo of an attach after somebody worked on the card (409).
    ALARM_DETACH_CHANGED = "alarm_detach_changed"
    # «Neue Adresse» answered after another board did, or after the alarm named a third one (409).
    NEW_ADDRESS_CHANGED = "new_address_changed"
    # Personalabgleich and the Divera lists (502 when Divera does not answer).
    DIVERA_NOT_CONFIGURED = "divera_not_configured"
    PERSONNEL_SYNC_DEMO = "personnel_sync_demo"
    PERSONNEL_SYNC_DELETE_ADMIN = "personnel_sync_delete_admin"
    DIVERA_MEMBERS_UNAVAILABLE = "divera_members_unavailable"
    DIVERA_GROUPS_UNAVAILABLE = "divera_groups_unavailable"
    DIVERA_GROUP_UNKNOWN = "divera_group_unknown"
    # Ausalarmierung (alarm, message, test alarm).
    ALERTING_NO_PROVIDER = "alerting_no_provider"
    ALERTING_DISABLED = "alerting_disabled"
    ALERTING_DEMO = "alerting_demo"
    # The provider refused or failed (502); params: reason, the provider's own text.
    ALERTING_SEND_FAILED = "alerting_send_failed"
    # The provider gave no answer (timeout, connection cut, 5xx) – 502. It can have arrived.
    ALERTING_NO_ANSWER = "alerting_no_answer"
    # «An KP Front übergeben» (services/kp_front_handoff.py).
    KP_FRONT_NOT_CONFIGURED = "kp_front_not_configured"
    # Off here: the demo, an Übung, or a deployment role that refuses it (403).
    KP_FRONT_OFF = "kp_front_off"
    # The other system (hosted board / standby box) leads this Ereignis and hands over (409).
    KP_FRONT_NOT_LEADING = "kp_front_not_leading"
    # The Einsatz changed since the operator's confirm showed it: nothing sent (409).
    KP_FRONT_CHANGED = "kp_front_changed"
    # KP Front gave no answer (timeout, no connection, 5xx) – 502.
    KP_FRONT_UNREACHABLE = "kp_front_unreachable"
    # KP Front refused the secret (401/403) – 502.
    KP_FRONT_REFUSED = "kp_front_refused"
    # KP Front refused the Einsatz itself (another 4xx, or an answer that is no confirmation) – 502.
    KP_FRONT_REJECTED = "kp_front_rejected"
    # A tap on the live link's block that no longer fits what it asks (services/kp_front_link.py, 409).
    KP_FRONT_LINK_CHANGED = "kp_front_link_changed"
    # Printing (the print agent's token, the printer settings, the job queue).
    PRINT_AGENT_DISABLED = "print_agent_disabled"
    PRINT_AGENT_TOKEN_INVALID = "print_agent_token_invalid"  # noqa: S105 — an error code, not a secret
    # The token of `GET /api/stats/incidents`: wrong, missing, or none configured – one 403.
    INCIDENT_EXPORT_REFUSED = "incident_export_refused"
    PRINTING_OFF = "printing_off"
    PRINTER_ADDRESS_MISSING = "printer_address_missing"
    PRINT_JOB_NOT_FOUND = "print_job_not_found"
    # A claim or completion of a job in the wrong state (409; params: status).
    PRINT_JOB_NOT_PENDING = "print_job_not_pending"
    PRINT_JOB_NOT_COMPLETABLE = "print_job_not_completable"


class CodedHTTPException(HTTPException):
    """An ``HTTPException`` whose body also carries ``code`` (see the module docstring)."""

    def __init__(
        self,
        status_code: int,
        code: ErrorCode,
        detail: str,
        headers: dict[str, str] | None = None,
        params: dict[str, str | int | float] | None = None,
    ) -> None:
        super().__init__(status_code=status_code, detail=detail, headers=headers)
        self.code = code
        self.params = params


class DomainError(Exception):
    """A refusal CRUD or a service raises: a code, the German sentence, a status (409 default).

    ``raise DomainError(ErrorCode.INCIDENT_CLOSED, "Der Einsatz ist abgeschlossen …")``.
    ``coded_error_handler`` answers it like a ``CodedHTTPException``. Subclass it only where
    a caller must tell one refusal from another (``except ResourceNotAssignableError``).
    ``str()`` is the German sentence.
    """

    def __init__(
        self,
        code: ErrorCode,
        detail: str,
        *,
        status_code: int = 409,
        params: Mapping[str, str | int | float] | None = None,
    ) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code = status_code
        self.params = params


async def coded_error_handler(request: Request, exc: Exception) -> JSONResponse:
    """FastAPI's own ``{"detail": …}`` body, plus ``code`` (and ``params`` when it has any)."""
    if not isinstance(exc, CodedHTTPException | DomainError):  # registered for these two only
        raise exc
    content: dict[str, object] = {"detail": exc.detail, "code": exc.code.value}
    if exc.params:
        content["params"] = exc.params
    headers = exc.headers if isinstance(exc, CodedHTTPException) else None
    return JSONResponse(status_code=exc.status_code, content=content, headers=headers)
