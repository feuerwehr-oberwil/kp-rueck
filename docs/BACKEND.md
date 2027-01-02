# Backend conventions

Rules for code under `backend/`. [`../AGENTS.md`](../AGENTS.md) points here before a backend
change; the architecture behind them is [`ARCHITECTURE.md`](ARCHITECTURE.md).

Five rules in [`FRONTEND.md`](FRONTEND.md) bind backend code too. Read the one you touch:

- Backend output is German-only, except notifications and coded errors (stable `code` beside the
  German `detail`): «i18n». CRUD and services refuse with `DomainError(ErrorCode.…, "<German>")`
  (409 unless said otherwise), a route with `CodedHTTPException`; one handler answers both. Do
  not raise `ValueError` for a refusal and do not catch `ValueError` in a route: a stray one is a
  bug and must answer 500.
- Every notification row comes from `services/notification_params.py` (`type` + `params` + the
  German `message`): «Notification text».
- An undo is a new write that must still be valid now (409 on a change, `expected_ids` under the
  Auftrag lock): «Undo never restores a snapshot blindly».
- A new free-text incident field joins `IncidentTextField` (`text_base`, 409 `text_conflict`):
  «Synchronisiert».
- «Notizen» of an Einsatz are manual Verlauf lines linked to it (`services/incident_notes.py`): write one
  with `add_note`, read them with `notes_for_incidents`. Token payloads (share link, viewer, wall) carry none,
  and no socket push does: a push says which Einsatz got one, and a signed-in board reads it.
- A duration the backend writes (`duration_de`) uses the board's notation (`12'`, `1h 23'`):
  «Durations go through `lib/duration.ts`».

## Conventions

- `async`/`await` everywhere. Sessions are an injected `AsyncSession`. Settings are Pydantic and
  injected too.
- Put lifecycle code in the `lifespan` context (`tests/test_lifespan_only.py` fails on `on_event`). A
  background job is one row in `backend/app/background/jobs.py`, with where it runs (standby, demo).
- SQLAlchemy 2.0 mapped-column syntax; full type hints.
- **A character that no database stores** (a zero byte, half an emoji from a paste) never costs a text
  that people write: a router whose bodies carry such texts takes `route_class=StorableRoute`
  (`backend/app/storable_body.py`) and the character is dropped. Today: Reko, `/feld`, Einsätze with the
  Rapport, Alarm-Link, Einsatztagebuch. A new identity or credential in such a body whose name does not
  end in `_id` joins `_NEVER_CLEANED` in `backend/app/schemas/alarms.py`. Settings, station data,
  imports and logins refuse the value (`backend/app/value_refusal.py`).
- **Station settings** (the `settings` table) are declared once in `services/settings.py`
  (`PRINTER_PORT = IntSetting("printer.port", 9100, …)`) and read with `read(db, PRINTER_PORT)`,
  which returns the declared type. A new key gets a declaration there – that is also what lets
  the Einstellungen page save it.
- **CRUD and services flush, the request commits** (once, before the response – `commit_request`).
  Send anything that a board or another session reacts to after the commit: `after_commit(db, …)`
  or a background task. Every other explicit commit has a comment beside it that says why. The
  rule lives above `get_db` in `backend/app/database.py`.
- **Row locks in one order**: Aufträge (by id) → Einsätze (by id) → the resource row → the
  Ereignis row (`update_event_activity`, last). Alarm rows (by id) come before all of them: a
  bulk attach locks every alarm before its first card. A merge holds its target FOR NO KEY UPDATE
  (`lock_incident`), so a duplicate flag that points at it does not wait. The helpers and the reasoning are in
  `backend/app/crud/locking.py`. A new writer that locks must use the
  helpers, or it deadlocks against completion/reorder. New assignments go through
  `ensure_assignable`. An assign that also checks the person in (`check_in` on the Einsatz,
  Auftrag, function and Reko routes) holds its Einsatz FOR NO KEY UPDATE and takes the check-in's
  numbering lock before the person's row: `open_event_for_check_in`, then `check_in_assignee`
  (`crud/assignments.py`). What such a pick does is one transaction: the Reko assign and the
  handover take `mark_as_reko` and `check_in` instead of a request before them.
- **The public demo isolates its visitors** (`backend/app/demo_scope.py`): in demo mode a logged-in
  request sees only the Ereignisse of its own login and the rows under them, and a broadcast about
  one reaches only that login. A new model with a foreign key to an Ereignis, Einsatz, Auftrag or
  Reko is covered by itself. A query that must see the whole demo adds
  `.execution_options(**UNSCOPED)`: a demo-wide cap, and every guard or cleanup about a shared
  resource (a person, vehicle or material stands on every visitor's board – `crud/materials.py`).
- **The demo's station data is read-only for a visitor** (`backend/app/demo_station.py`): the
  roster, the vehicles, the material, the Standard-Aufträge and the settings are under no
  Ereignis, so every visitor shares them. Their routers take `STATION_DATA` in
  `backend/app/main.py`: in demo mode a write there answers 403 `demo_station_data`, apart from
  the few in `_VISITOR_WRITES` (a guest of the own Ereignis, «Nicht einsatzbereit», the settings
  of the Übung's Automatik). A new router of station data takes the dependency too, and its
  module goes into `STATION_MODULES` of `tests/test_api/test_demo_sandbox.py`: that test calls
  every write route.
- **The demo's limits**: 5 Ereignisse per login and 50 Einsätze per Ereignis
  (`demo_scope.py` – the flush hook holds the second for every door), 30 Ereignisse in all
  (`api/health.py`). At that cap the Ereignisse of a visitor who has been away for 30 minutes
  make room for a new one, the oldest login first. A request of their login is a sign of
  them, and so is one through /feld or a share link of their Ereignis (`demo_activity.py`).


## API endpoints

**The trailing slash on the collection routes is not decorative.** `/api/personnel` (no slash)
answers **307** to `/api/personnel/`. A redirected POST does not carry its body, so a scripted
write silently does nothing and looks like a success. Write the slash:

Incidents: `/api/incidents/` (GET, POST, PUT, DELETE) – the GET is a paged list of at most 500;
the board reads the whole Ereignis in one answer from `/api/incidents/board`
Personnel: `/api/personnel/` (GET, POST, PUT)
Vehicles: `/api/vehicles/` (GET, POST, PUT)
Materials: `/api/materials/` (GET, POST, PUT)
Alarm intake: `/api/alarms` (POST) – provider-neutral webhook, any dispatch system; Divera adapter at `/api/divera/webhook`
Integrations: `/api/integrations` (GET) – capability registry (which provider is configured per domain)

Full docs: [`openapi.json`](openapi.json) – the committed contract. To regenerate it, run
`just openapi` (a pytest fails when it drifts; it also regenerates the frontend's
`lib/api/schema.d.ts`). Every JSON route has a `response_model` and a download names its
content type (`tests/test_openapi_typed.py`); a body with two forms is a union of models, a
stored document whose keys vary is served with `response_model_exclude_unset=True`.
A route names each refusal of its own code: `responses=refusals({404: "…"})`
(`app/utils/answers.py`). The answers of its login, role, rate limit and body come from the wiring
(`app/api_description.py`), and the credentials from `app/auth/schemes.py`. The suite fails on an
answer the description does not name (`tests/described_answers.py`). A limit that a validator
checks with its own sentence is only stated in the schema (`Stated…` in `app/schemas/fields.py`). Live
Swagger UI while the backend runs:
http://localhost:8000/docs

**Integration seams** (provider-neutral, see [`ALARM-INTEGRATIONS.md`](ALARM-INTEGRATIONS.md); KP
Front's map layers: [`MAP-LAYERS.md`](MAP-LAYERS.md)):
- Inbound alarms funnel through `services/divera_intake.py` (shared inference) and `services/alarm_attach.py` (every attach: single, bulk, auto). The pool table carries `source`/`source_id` provenance; incidents carry `source`/`source_ref`.
- Outbound alerting (Ausalarmierung) goes through the `AlarmProvider` protocol in `services/alerting/` (Divera = first adapter).
- `services/roster_snapshot_sync.py` reads a published roster file (`STATION_INDEX_SOURCE` → `index.json`, fallback `ROSTER_SNAPSHOT_SOURCE`; [`ROSTER-SNAPSHOT.md`](ROSTER-SNAPSHOT.md)). The contracts and the reading rules (`app/roster_snapshot.py`, `app/roster_snapshot_ingest.py`, `app/station_index.py`, `scripts/roster_snapshot_from_csv.py`, `scripts/station_index_build.py`) are byte-identical with kp-front. Edit them THERE first. They are listed in `shared/MANIFEST.json` (see [`../AGENTS.md`](../AGENTS.md#shared-with-kp-front) «Shared with KP Front»).
- Personnel provider identity lives in `personnel_external_identities` – the only place where a person's provider-side id exists. Migration `b7c2e5a1d4f8` dropped the deprecated `personnel.divera_user_id` dual-write. The personnel API exposes only a `divera_linked` boolean.
- Printing: transport-neutral job queue + pull agent ([`PRINT_AGENT.md`](PRINT_AGENT.md)).
