# Architecture Overview

This document describes the components that make up KP Rück, how they communicate, and the different ways the system can be deployed.

---

## At a glance

- **Frontend**: Next.js 16 (App Router) + React 19 + TypeScript + Tailwind CSS 4, pnpm.
- **Backend**: FastAPI (async) + SQLAlchemy 2.0 async ORM + PostgreSQL 16, uv. `schemas/`,
  `crud/` and `api/` are packages, one module per area.
- **Map**: MapLibre GL; vector tiles from a self-hosted TileServer GL offline, raster OSM online.
- **Sync**: Socket.IO pushes incident, driver and assignment updates from
  `backend/app/websocket_manager.py` (client: `lib/websocket-client.ts`). The client polls every
  ~5 s as a fallback: when the socket is down, and for entities not yet wired to WS events.
- **Roles**: `admin`, `editor` (full CRUD), `viewer` (strictly read-only, running Ereignisse
  only), `pending` (a new Microsoft account: no right until an admin gives it a role).
- **Training vs live**: same database, filtered by `training_flag` on incidents.
- Top-level layout: [`README.md`](../README.md#repository-layout) «Repository layout». Components, every table, the sync, print and
  alarm flows, the incident lifecycle: the sections below.

---

## System Overview

```mermaid
graph TB
    subgraph clients["Clients (Browser)"]
        dashboard["Dashboard<br/><small>Kanban Board</small>"]
        mapview["Map View<br/><small>MapLibre GL + OSM</small>"]
        settings["Settings<br/><small>Configuration UI</small>"]
        public["Public Pages<br/><small>Check-In / Viewer / Feld / Alarm / Reko</small>"]
    end

    subgraph frontend["Frontend – Next.js 16"]
        app["App Router<br/><small>React 19 + TypeScript</small>"]
        contexts["Context Providers<br/><small>Operations, Personnel, Materials,<br/>Groups, Notifications, Auth, Events</small>"]
        ws_client["Socket.IO Client<br/><small>Real-time sync</small>"]
        api_client["API Client<br/><small>HTTP + polling fallback</small>"]
    end

    subgraph backend["Backend – FastAPI"]
        routes["API Routes<br/><small>/api/*</small>"]
        ws_server["Socket.IO Server<br/><small>WebSocket broadcast</small>"]
        services["Services<br/><small>Divera, Sync, Training, Journal,<br/>Weather, Roster, Photos, Export</small>"]
        crud["CRUD Layer<br/><small>Async SQLAlchemy 2.0</small>"]
        middleware["Middleware<br/><small>CORS, Audit, Security,<br/>Rate Limiting</small>"]
    end

    subgraph data["Data Layer"]
        postgres[("PostgreSQL 16<br/><small>Primary database</small>")]
        photos["Photo Storage<br/><small>Disk / Volume</small>"]
    end

    subgraph optional["Optional Services"]
        tileserver["TileServer GL<br/><small>Offline map tiles</small>"]
        print_agent["Print Agent<br/><small>Python on Raspberry Pi</small>"]
        printer["Thermal Printer<br/><small>ESC/POS over network</small>"]
    end

    subgraph external["External Services (all optional)"]
        anyhook["Any dispatch system<br/><small>POST /api/alarms webhook</small>"]
        divera["Divera 24/7<br/><small>alarm in/out · roster sync</small>"]
        traccar["Traccar<br/><small>GPS vehicle tracking</small>"]
        osm["OpenStreetMap<br/><small>Online map tiles</small>"]
        weather["MeteoSwiss · Alertswiss<br/><small>rain radar · warnings</small>"]
        stationdata["Station data<br/><small>index.json · roster file</small>"]
    end

    clients --> app
    app --> contexts
    contexts --> ws_client
    contexts --> api_client
    ws_client <-->|WebSocket| ws_server
    api_client -->|HTTP| routes
    mapview -.->|tiles| tileserver
    mapview -.->|tiles| osm

    routes --> middleware
    middleware --> crud
    routes --> services
    services --> crud
    crud --> postgres
    services --> photos

    ws_server -->|broadcast| ws_client

    anyhook -.->|webhook| routes
    divera -.->|webhook| routes
    services -.->|poll| divera
    services -.->|poll| traccar
    services -.->|fetch| weather
    services -.->|fetch hourly| stationdata

    print_agent -->|poll /api/print| routes
    print_agent --> printer
```

---

## Component Details

### Frontend (Next.js 16)

| Component | Responsibility |
|-----------|---------------|
| **App Router** | Page routing and layouts – every page is a client component; the board is a live surface with no server-rendered page |
| **Operations Context** | Core state: incidents, assignments, drag-and-drop, optimistic updates |
| **Personnel Context** | Personnel list, check-in status, availability tracking |
| **Materials Context** | Material inventory, location-based grouping |
| **Auth Context** | JWT tokens, role checks (editor/viewer/admin) |
| **Event Context** | Event selection (training vs live), event metadata |
| **Groups Context** | Aufträge (routed groups of incidents) and their stops |
| **Notification Context** | The bell, toasts and open requests from the field, rendered in the device's language from the notification's `params` |
| **Command Palette Context** | ⌘K: commands, search, and type-to-dispatch (`14 tlf meier`) |
| **Socket.IO Client** | WebSocket connection with auto-reconnect, polling fallback |
| **API Client** | Centralized HTTP client, error handling, conflict detection (409) |

### Backend (FastAPI)

| Component | Responsibility |
|-----------|---------------|
| **API Routes** | 37 route modules covering incidents, resources, feld, journal, print, weather, integrations, setup, admin |
| **Middleware Stack** | CORS, audit logging, security headers, rate limiting |
| **CRUD Layer** | Async database operations with eager loading (prevents N+1 queries) |
| **WebSocket Manager** | Socket.IO transport with two fixed rooms (`operations`, `admin`) and the broadcast functions; every board broadcast goes to `operations` and clients filter by Ereignis. It runs no jobs |
| **Background jobs** | One table, `background/jobs.py`: every scheduler and loop (Divera and Traccar pollers, notification watch, retention sweeps, …) with where it runs (standby mirror, demo). The lifespan starts them in order and stops them in reverse |
| **Services** | Business logic: alarm intake + inference (`divera_intake`), attaching an alarm to an Ereignis (`alarm_attach`: single, bulk, auto), outbound alerting providers (`alerting/`), Divera/Traccar polling and Divera Rückmeldungen (`divera_responses`), the Verlauf journal (`journal`), duplicate detection and merge (`duplicates`, `merge_work`), Reaktionszeiten/Kennzahlen (`reaction_times`), the weather layer (`weather/`), roster snapshot + station index sync, training auto-generation, photo storage, PDF/Excel exports |
| **Auth / Tokens** | JWT generation, validation, blocklist, role-based access |

### Database (PostgreSQL 16)

```mermaid
erDiagram
    events ||--o{ incidents : contains
    events ||--o{ event_special_functions : has
    events ||--o{ event_attendance : "check-in"
    events ||--o{ personnel : "guests (walk-ins)"
    events ||--o{ journal_entries : logs
    incidents ||--o{ field_requests : has
    incidents ||--o{ incident_assignments : has
    incidents ||--o{ status_transitions : tracks
    incidents ||--o| reko_reports : has
    incident_assignments }o--|| personnel : assigns
    incident_assignments }o--|| vehicles : assigns
    incident_assignments }o--|| materials : assigns
    event_special_functions }o--|| personnel : assigns
    event_attendance }o--|| personnel : records

    events {
        uuid id PK
        string name
        boolean training_flag
        boolean auto_attach_divera
        timestamp created_at
    }
    incidents {
        uuid id PK
        uuid event_id FK
        int number
        string status
        string priority
        string type
        string title
        string location_address
        text description
        uuid possible_duplicate_of_id FK
        uuid merged_into_id FK
        timestamp created_at
    }
    personnel {
        uuid id PK
        string name
        string role
        string status
        string tags
        uuid guest_event_id FK "set = a guest of that Ereignis, not the roster"
    }
    vehicles {
        uuid id PK
        string name
        string type
        string status
    }
    materials {
        uuid id PK
        string name
        string location
        string status
    }
    incident_assignments {
        uuid id PK
        uuid incident_id FK
        string resource_type
        uuid resource_id
    }
    journal_entries {
        uuid id PK
        uuid event_id FK
        uuid incident_id FK
        string kind
        text text
        uuid corrects_id FK
        timestamp occurred_at
    }
    field_requests {
        uuid id PK
        uuid incident_id FK
        string kind
        string status
        string item
        int quantity
    }
```

Every incident gets its `number` from a database trigger – counted per Ereignis, never reused – which is what the board, the prints and the ⌘K line (`14 tlf meier`) name it by. `journal_entries` is append-only: a correction is a new row pointing at the old one (`corrects_id`). Check-in lives in `event_attendance`, per Ereignis, not on the person; beside the record it holds the plan («kommt um» / «geht um», `planned_from` / `planned_until`), which check-in and check-out never write.

**Additional tables** (not shown): `users`, `settings`, `audit_log`, `divera_emergencies` (the alarm pool, including Divera Rückmeldungen), `revoked_tokens` (the persisted JWT blocklist), `station_devices` (browsers marked as «Stations-PC»), `special_function_types`, `reko_reports` (+ `reko_report_changes`, `reko_reports_folded`), `schadenplatz_reports`, `status_transitions`, `incident_field_messages`, `incident_groups` / `incident_group_assignments` (Aufträge), `auftrag_templates` / `auftrag_template_resources` (Standard-Aufträge), `material_groups`, `personnel_external_identities`, `feld_device_claims` / `feld_unlock_claims`, `print_jobs`, `notifications`, `geocoding_dispatch`, `emergency_templates`, `training_locations`, `microsoft_login_transactions`, `telemetry_outbox`

### Print Agent (Standalone Python)

| Component | Responsibility |
|-----------|---------------|
| **agent.py** | Main loop: long-polls the backend for jobs (held open up to 25 s), falling back to adaptive polling (idle: 10 s, active: 5 s) against a backend that does not long-poll |
| **core.py** | Job model, HTTP client, claim/report state machine (stdlib only) |
| **protocols/** | One module per backend wire contract (`front.py` KP Front, `rueck.py` KP Rück) |
| **outputs/** | One module per device (`escpos.py` 80 mm thermal, `cups.py` A4 laser) |
| **formatters.py** | KP Rück's print layout: assignment slips (Einsatzzettel), board snapshots, Abholliste, QR slips, test print (KP Front sends a finished PDF) |

---

## Deployment Architectures

The **self-hosted production stack** below is the reference deployment – it is what published releases are built and tested for, and what [`DEPLOYMENT.md`](DEPLOYMENT.md) documents. The others are the development stack, the same production stack tuned for a command post with no internet, and the managed-PaaS (Railway) layout, an equally supported alternative.

### Local Development (Docker Compose)

For development with hot reload. All services run in containers on a single machine.

```mermaid
graph LR
    subgraph docker["Docker Compose (docker-compose.dev.yml)"]
        fe["Frontend<br/><small>:3000</small>"]
        be["Backend<br/><small>:8000</small>"]
        db[("PostgreSQL<br/><small>:5433</small>")]
        tiles["TileServer GL<br/><small>:8080</small>"]
    end

    browser["Browser"] --> fe
    fe -->|HTTP + WS| be
    be --> db
    browser -.->|map tiles| tiles

    style docker fill:#f0f9ff,stroke:#0284c7
```

| Service | Container | Port | Notes |
|---------|-----------|------|-------|
| PostgreSQL | `kprueck-db-dev` | 5433, this machine only | Persistent volume, auto-healthcheck |
| Backend | `kprueck-backend-dev` | 8000 | Hot reload via `start-dev.sh`, auth bypass available |
| Frontend | `kprueck-frontend-dev` | 3000 | `pnpm dev` with volume mounts |
| TileServer | `kprueck-tileserver-dev` | 8080 | Auto-creates bootstrap tiles on first run |
| Print Agent | *(optional, profile=printing)* | host network | Requires physical printer on LAN |

### Self-hosted Production (Docker Compose + Caddy)

The reference deployment: one box, one origin, published images from GHCR pinned by
`KP_RUECK_TAG`. Caddy terminates TLS and fans out by path, which is why the frontend image
carries no station URL – the browser only ever talks to its own host.

```mermaid
graph LR
    subgraph host["Docker Compose (docker-compose.yml) – one host"]
        caddy["Caddy<br/><small>:80/:443 · automatic HTTPS</small>"]
        fe_prod["Frontend<br/><small>Next.js</small>"]
        be_prod["Backend<br/><small>FastAPI</small>"]
        db_prod[("PostgreSQL 16")]
        tiles_prod["TileServer GL"]
        vol["Volume<br/><small>photos</small>"]
    end

    users["Browsers<br/><small>LAN or internet</small>"] -->|one origin| caddy
    caddy -->|"/api, /socket.io"| be_prod
    caddy -->|"/tiles"| tiles_prod
    caddy -->|"everything else"| fe_prod
    be_prod --> db_prod
    be_prod --> vol

    divera["Divera 24/7"] -.->|webhook| caddy
    traccar["Traccar"] -.->|API| be_prod

    style host fill:#f0f9ff,stroke:#0284c7
```

| Service | Image | Notes |
|---------|-------|-------|
| Caddy | `caddy:2-alpine` | Single origin. Automatic HTTPS when `DOMAIN` is set; plain HTTP on `HTTP_PORT` for a LAN-only install. The backend reads `CORS_ORIGINS`, sees a plain `http://` origin and drops the `Secure` flag from login cookies itself, so a LAN install sets nothing extra – `AUTH_COOKIE_SECURE` is an override, not a step. |
| Backend | `ghcr.io/feuerwehr-oberwil/kp-rueck-backend` | `start.sh` runs `alembic upgrade head` on boot. `ENVIRONMENT=production` makes the secrets mandatory and disables the auth bypass, sample data and Swagger. |
| Frontend | `ghcr.io/feuerwehr-oberwil/kp-rueck-frontend` | Built **without** `NEXT_PUBLIC_API_URL` on purpose – baking a URL in would tie the image to one station. The browser calls `/backend-api` on its own origin and Next forwards to the runtime `API_URL`. |
| PostgreSQL | `postgres:16-alpine` | Named volume. `DATABASE_URL` is composed in `docker-compose.yml` from the `POSTGRES_*` values. |
| TileServer | `ghcr.io/feuerwehr-oberwil/kp-rueck-tileserver` | Offline tiles, reachable at `/tiles`. Optional but recommended – it is what keeps the map alive without internet. |
| Print Agent | `ghcr.io/feuerwehr-oberwil/kp-print-agent` | Optional – add `printing` to `COMPOSE_PROFILES` in `.env`, amd64 + arm64. |

All four published images share one tag; a station runs a matched set, never a mix.

### Cloud (managed PaaS – Railway)

[`RAILWAY.md`](RAILWAY.md) describes the managed layout: three services, managed Postgres, a
`/mnt/data` volume for Reko photos, online-only map tiles (no tile server – offline tiles need
the compose stack's `/tiles` route). It is a **supported** path alongside the compose stack –
same code, same releases; choose by who runs the server. The one difference that matters for
updates: Railway builds from a branch of your fork instead of pulling the tagged GHCR images, so
you pin a version by what you merge into that branch.


### Command Post (Offline-capable)

The same production stack as above, on a machine at the command post with offline tiles installed and an optional Raspberry Pi for thermal printing. Nothing about the images or compose file differs – only the configuration (no `DOMAIN`, tiles downloaded, print agent enabled).

```mermaid
graph TB
    subgraph cp["Command Post (Local Network)"]
        subgraph mac["Server (Mac / PC)"]
            caddy_local["Caddy<br/><small>:8080 · plain HTTP</small>"]
            fe_local["Frontend"]
            be_local["Backend"]
            db_local[("PostgreSQL")]
            tiles_local["TileServer GL"]
        end
        subgraph pi["Raspberry Pi"]
            agent["Print Agent<br/><small>systemd service</small>"]
        end
        printer_hw["Thermal Printer<br/><small>ESC/POS :9100</small>"]
    end

    tablets["Tablets / Laptops<br/><small>on same LAN</small>"] -->|one origin| caddy_local
    caddy_local --> fe_local
    caddy_local -->|"/api, /socket.io"| be_local
    caddy_local -.->|"/tiles"| tiles_local
    be_local --> db_local

    agent -->|long-poll /api/print| caddy_local
    agent -->|ESC/POS| printer_hw

    style cp fill:#f0fdf4,stroke:#16a34a
    style pi fill:#fefce8,stroke:#ca8a04
```

| Component | Location | Notes |
|-----------|----------|-------|
| Backend + DB + Frontend | Local machine | The production compose stack (`docker compose up -d`), `DOMAIN` left empty so Caddy serves plain HTTP on the LAN. |
| TileServer GL | Local machine | Pre-downloaded offline tiles for the region |
| Print Agent | Raspberry Pi | Connected via LAN, polls backend for print jobs |
| Thermal Printer | Network printer | ESC/POS protocol, 80mm paper (Epson TM-T20III or compatible) |
| Clients | Any device on LAN | Tablets, laptops, phones -- browser only |

Works **fully offline** once tiles are downloaded and no external integrations are needed. The
weather layer simply shows its data as stale without internet; `WEATHER_ENABLED=false` stops the
backend from trying.

---

## Communication Patterns

### Real-time Sync

All clients stay in sync via WebSocket with a polling fallback:

```mermaid
sequenceDiagram
    participant U as User A (Browser)
    participant F as Frontend
    participant B as Backend
    participant WS as Socket.IO
    participant O as Other Clients

    U->>F: Drag personnel onto incident
    F->>F: Optimistic UI update
    F->>B: POST /api/incidents/{incident_id}/assign
    B->>B: Create assignment in DB
    B->>WS: Broadcast "assignment_update" (room "operations")
    WS->>O: Push update to all clients
    O->>O: Reload data from API
    B-->>F: 200 OK (the assignment)

    Note over F,O: While the WebSocket is down:
    loop every 5 s ±20 %, doubling on failure up to 30 s
        F->>B: GET /api/incidents/sync-version?event_id=…
        B-->>F: { version }
        opt version changed
            F->>B: Full board load (incidents, resources, …)
        end
    end
```

The fallback poll lives in `frontend/lib/contexts/operations/use-board-sync.ts`: an unchanged
version only refreshes «last synced», so a quiet board costs one tiny request per tick. (Polling
was the MVP's only sync; the WebSocket path came in `b67360d`.)

Assigning to an *Auftrag* (a routed group of incidents) goes through
`POST /api/incident-groups/{group_id}/assign` instead – same flow, but the resource
belongs to the route and covers every stop on it.

### Print Flow

```mermaid
sequenceDiagram
    participant U as User (Dashboard)
    participant B as Backend
    participant A as Print Agent (Pi)
    participant P as Thermal Printer

    U->>B: Click "Print" → POST /api/print/assignment/{incident_id}/ (or /board/, /qr-code/, …)
    B->>B: Queue job in database

    loop Long-poll (held up to 25 s; fallback 5 s active / 10 s idle)
        A->>B: GET /api/print/jobs/pending/?wait=25
        B-->>A: Job list (as soon as one is queued)
    end

    A->>B: PATCH /api/print/jobs/{id}/claim/
    A->>A: Format print layout
    A->>P: Send ESC/POS commands
    P-->>A: Print complete
    A->>B: PATCH /api/print/jobs/{id}/complete/
```

### Alarm Import

Alarms reach the intake pool from **any** dispatch system through the generic,
provider-neutral `POST /api/alarms` webhook (see
[ALARM-INTEGRATIONS.md](ALARM-INTEGRATIONS.md)); Divera and FireHub are built-in
adapters that funnel into the same pool, inference, and auto-attach logic. All paths
store to `divera_emergencies` with `source`/`source_id` provenance.

In the app the pool is the **Alarmeingang** (`frontend/components/alarm-inbox/`): one sheet
mounted in the root layout and opened over whatever page is up – from the header's inbox icon,
which counts the alarms of the last 24 h that are on no board yet, the user menu, the phone's
«Mehr», or the old `/divera-pool` route, which now only redirects. The pool is fetched and kept
live over the socket (no polling loop of its own) while the icon or the sheet is mounted; a new
alarm is toasted and sounded while the sheet is open.

```mermaid
sequenceDiagram
    participant X as Any dispatch system
    participant D as Divera 24/7
    participant B as Backend
    participant WS as Socket.IO
    participant C as All Clients

    alt Generic webhook (any system)
        X->>B: POST /api/alarms (secret + source/source_id)
        B->>B: Store in divera_emergencies (source=slug)
        B->>WS: Broadcast new alarm
        WS->>C: Alarmeingang reloads (count on its icon)
    else Divera webhook (adapter)
        D->>B: POST /api/divera/webhook
        B->>B: Store in divera_emergencies (source=divera)
        B->>WS: Broadcast new alarm
        WS->>C: Alarmeingang reloads (count on its icon)
    else FireHub webhook (adapter)
        X->>B: POST /api/firehub/webhook (Einsatzstart / Einsatzende)
        B->>B: Start: store (source=firehub) · End: note only, no card moves
        B->>WS: Broadcast new alarm
        WS->>C: Alarmeingang reloads (count on its icon)
    else Divera polling (fallback)
        loop Every 30s (from boot, when DIVERA_ACCESS_KEY is set)
            B->>D: GET /api/v2/alarms
            D-->>B: Alarm list
            B->>B: Check for new alarms
            B->>WS: Broadcast if new
        end
    end

    C->>B: User clicks "Create Incident"
    B->>B: Convert alarm → incident
```

---

## Incident Lifecycle

An incident has exactly **seven** statuses – one kanban column each. Order, colour and the
starting fold are `columns` in `frontend/lib/kanban-utils.ts`; the header words are
`kanban.columns.<status>` in `frontend/messages/*.json`; the type is in
`frontend/lib/api/types/incidents.ts`.
Columns may be skipped in either direction; there is no enforced state machine, and there is
**no `archiv` status** – archiving happens one level up, on the *Ereignis*
(`events.archived_at`), never on a single incident.

| # | Status (API) | Column header (German UI) | Meaning |
|---|--------------|---------------------------|---------|
| 1 | `incoming` | Eingegangen | Reported, not yet assessed |
| 2 | `reko` | Reko | Field recon in progress |
| 3 | `reko_done` | Reko abgeschlossen | Recon report filed, decision pending |
| 4 | `enroute` | Disponiert / Anfahrt | Crew and vehicles dispatched |
| 5 | `active` | Im Einsatz | Working on scene |
| 6 | `returning` | Rückfahrt | Work done, crew driving back |
| 7 | `complete` | Abgeschlossen | Closed. Starts folded on every board (any column can be folded; only this one starts that way) |

```mermaid
stateDiagram-v2
    [*] --> incoming: New incident created
    incoming --> reko: Reconnaissance assigned
    incoming --> enroute: Resources dispatched
    reko --> reko_done: Recon report filed
    reko_done --> enroute: Resources dispatched
    enroute --> active: Crew on scene
    active --> returning: Work done
    returning --> complete: Closed
    complete --> [*]

    note right of incoming: Columns may be skipped, and moved backwards
```

At each transition:
- A `status_transition` record is created (audit trail)
- The Verlauf gets its row (`journal_entries`), in the same transaction, whichever path
  made the change
- WebSocket broadcasts the change to all connected clients
- Entering **`complete`** automatically releases all assigned personnel, vehicles, and materials
  (`crud/assignments.auto_release_incident_resources`); moving back out restores them
- A status move files no Reko report. An incident has ONE Reko report that the field and
  the KP edit together (owner pick 23.11.2026). The board's Reko form saves as it goes and
  has no submit: the save that answers «Einsatz relevant?» files it, exactly like the crew's
  submit (`api/reko._board_save_files_now` → `crud/reko.process_reko_submission`: `reko` →
  `reko_done`, priority bump, the bell). Only that first filing rings, and it is one Chronik
  fact; every change saved after it is a Chronik row (`services/reko_history.py`)

### Duplicates and merge

A card can also leave the board without being closed: by being **merged** into another open
Einsatz of the same Ereignis. Before «Neuer Einsatz», the Alarmeingang's «Anhängen» or `/feld`'s
«Neuer Schadenplatz» creates a card, the backend looks for an open Einsatz within 50 m or at the same
street and house number (`services/duplicates.py`) and the UI offers «Zusammenführen» or «Trotzdem
neu». Automatic intake (webhook, poller, `/alarm`, bulk attach) never merges on its own – the new
card is marked `possible_duplicate_of_id` and the operator decides.

A merge (`POST /api/incidents/{id}/merge`) sets `merged_into_id` on the merged card, which keeps
its row and number but is hidden; its work moves to the card that stays – crew, vehicles,
material, the Reko report (photos copied, never moved) and the Schadenplatz-Rapport (each only
when the card that stays has none – one per Einsatz, otherwise it stays on the merged card), messages and
field requests (`services/merge_work.py`, `services/merge_requests.py`). «Trennen»
(`POST /api/incidents/{id}/unmerge`) moves it back. Closed Einsätze are never merged, and
Reaktionszeiten count the place from its first report – the merge is not a dispatch.

### A Divera alarm that repeats with another address

The pool alarm holds the newest version Divera sent (webhook and poller,
`services/new_address.take_repeat`): one with an older `ts_update` changes nothing. One without a
`ts_update` can add a band for an address that was not answered yet, never take one back. Its card keeps its own address and map point and
carries one record, `incidents.address_offer`: the address, its own map point if one is known, its
version and the answer. The record never goes away again: when the alarm returns to the card's address
the answer is `withdrawn`. The board shows an open one as the band «Neue Adresse».
`POST /api/incidents/{id}/new-address` answers it: «Ändern» moves the card and its map point, × keeps
them; both are Chronik entries. Typing the offered address by hand is «Ändern» too, with the point
somebody set. An answer to an address that a newer version has replaced gets 409. An answer stands
until a newer version names another address. An alarm in the pool without a card takes the new address at once.

Two addresses count as one place only when that is sure (`services/address_display.same_place`); in
doubt the band asks. In the notebook sync address, point and offer are one value: where both boards
changed it, the leader's stands and the other one goes to the conflict list (`standby_sync._merge_place`).

---

## Authentication & Roles

```mermaid
graph LR
    subgraph auth["Authentication Methods"]
        jwt["JWT Token<br/><small>Login form → 8h access + 7d refresh</small>"]
        public_token["Public Tokens<br/><small>Check-In / Viewer / Reko / Alarm / Feld</small>"]
    end

    subgraph roles["Access Levels"]
        admin["Admin<br/><small>User mgmt + all editor perms</small>"]
        editor["Editor<br/><small>Incidents, resources, settings –<br/>not the admin-only list</small>"]
        viewer["Viewer<br/><small>Read-only board view</small>"]
        checkin["Check-In<br/><small>Personnel self-service</small>"]
        intake["Alarm intake<br/><small>Create incidents only</small>"]
        feld["Feld<br/><small>Field surface: rapport,<br/>photos, material</small>"]
    end

    jwt --> admin
    jwt --> editor
    public_token --> viewer
    public_token --> checkin
    public_token --> intake
    public_token --> feld
```

**Passwordless on the station's own machine** (optional, off by default). `POST /api/auth/local-login`
issues the ordinary cookie pair for one configured non-admin account, and answers 404 unless
`LOCAL_AUTOLOGIN_USER` + `LOCAL_AUTOLOGIN_SECRET` are set, or 403 without the `X-Local-Autologin`
header that only Caddy's **loopback-bound** second listener attaches – the public site deletes it
(`deploy/Caddyfile`). So this is not a fourth authentication method but a second way to obtain
the first one, limited to requests from the host the stack runs on, and an admin account is
refused at startup. `backend/app/auth/local_autologin.py`,
[`DEPLOYMENT.md` §10](DEPLOYMENT.md#10-passwordless-local-login-the-stations-own-machine).

**Admin only** – an editor runs the Einsatz, an admin runs the installation. Besides user
management (`/api/users`), these need `role="admin"` (`CurrentAdmin` or an explicit role check
in the route):

- the audit log and its export (`api/audit.py`)
- permanently deleting an Ereignis (`DELETE /api/events/{id}`; archiving stays with editors)
- Excel import with **Ersetzen** (`import_mode=replace`; **Anhängen** stays with editors)
- Divera personnel sync with `remove_stale`
- revealing and rotating the alarm-webhook secret (`/api/settings/alarm-webhook-secret`)
- the roster-snapshot sync (`POST /api/integrations/roster-snapshot/sync`)
- telemetry consent and install id (`api/diag.py`), the demo reset

Every public token but the check-in poster's is a signed JWT scoped to **one** Ereignis (the Reko
*form* token to one incident) and carries a hard expiry. The poster's is station-wide and has no
expiry: an id with a signature, valid until an admin replaces the poster. The lifetimes below are the defaults in
`backend/app/services/tokens.py` and `backend/app/auth/config.py`; nothing in the UI extends
them, so **a link that has to keep working past its expiry has to be re-generated**.

**Archiving narrows the access.** A viewer account loses the Ereignis at once
(`backend/app/archive_scope.py`: a session hook on every read, plus an explicit refusal where a
route names one Ereignis). The Feld-Code, the bound Feld tokens and all Reko form tokens end 48
hours later (`FIELD_ACCESS_AFTER_ARCHIVE` in `backend/app/crud/feld/access.py`, `410
feld_event_ended`). Both follow `events.archived_at`, so opening the Ereignis again undoes them.

The viewer, check-in and alarm links can be **taken back** before they expire: each Ereignis
keeps one generation number per kind, a link carries the number it was issued with, and
`POST /api/events/{id}/share-links/{checkin|viewer|alarm}/revoke` (editor) moves it on
(`backend/app/services/share_links.py`). Every link of that kind issued before stops at once on
that system; the next one generated works. With a standby box the hosted board and the box
count apart, and the other system follows at the next sync (`standby_sync.LINK_GENERATIONS`).

| Token Type | How Obtained | Expiry | Access |
|------------|-------------|--------|--------|
| JWT (access) | Login form, or the loopback local login | **8 hours** (`ACCESS_TOKEN_EXPIRE_MINUTES=480`) | Full editor or admin |
| JWT (refresh) | Login form | **7 days** (`REFRESH_TOKEN_EXPIRE_DAYS`) | Mints a new access token |
| Viewer Token | Generated in UI (QR code) | **24 hours** | Read-only board for one Ereignis – incl. the Reko result and its photos |
| Check-In Poster | Einstellungen › Personal (admin, A4 print) | **Never**, until it is replaced | `/check-in?poster=…` – checks in the person who types their own full name, at the open real Ereignis; shows no roster (`services/checkin_poster.py`) |
| Check-In Token | Generated in UI (QR code) | **24 hours** | Personnel check-in form for one Ereignis – **write**: checks anyone listed in or out, and «‹Name› als Gast einchecken» creates a guest of that Ereignis (tag «Gast», rate-limited, at most 100 per Ereignis) |
| Reko Form Token | Generated per incident (link/QR) | **24 hours** | The incident's one Reko report |
| Alarm Token | Generated in UI (QR code) | **30 days** (720 h) | Public alarm intake – **write**: creates incidents in one Ereignis, rate-limited and flagged `source='intake'` |
| Feld Token (link) | Generated in UI (QR/poster) and printed on every Einsatzzettel | **30 days** (720 h) | Nothing on its own – the right to be asked for the Feld-Code |
| Feld Token (unlocked) | `POST /feld/unlock` with the six-digit code | **5 minutes** (`FELD_UNLOCK_MINUTES`, `crud/feld/access.py`) – the picker window | The crew picker for one Ereignis, and nothing else; good for **one** claim (the unlock row is consumed). Picking a name trades it for the 30-day bound token below, so a crew is not asked again |
| Feld Token (bound) | `POST /feld/claim` with your own name | **30 days** (720 h) | The `/feld` field surface, **as exactly one person** |
| Feld Token (bound, from the board) | `POST /api/reko/generate-link` with a `personnel_id` – the link the KP sends a Reko person | **72 hours** | The same as a claimed device, for that one person; backed by a device claim, so **Alle Geräte abmelden** recalls it |

> **The Feld door is three steps, and each hands out a strictly stronger token than the last**
> (`backend/app/crud/feld/access.py`). The link alone opens nothing; the **Feld-Code** – six
> digits shown on the board, next to the enlarged QR and on the printed Einsatzzettel – buys the
> picker; naming yourself binds the device to one `personnel_id`, which every person-scoped
> `/feld` endpoint enforces from then on. So a forwarded link is not a credential, and a device
> cannot act as a colleague.
>
> What the code proves is **presence at this Ereignis, not identity**: somebody may still pick
> the wrong name deliberately. That is the stated trust assumption of a brigade. Wrong codes are
> counted **per phone and per address** in `feld_code_attempts`: five tries, then 1, 5, then 15
> minutes of waiting. They also add up **per Ereignis**, from every phone and address together:
> at `FELD_CODE_EVENT_FAILURES_PER_HOUR` (50) within an hour, the door refuses new code unlocks
> – the right code too – until that hour is over or the KP makes a new code, and the bell says
> so (`feld_code_budget_spent`). At 50 tries an hour a guesser needs about a year for six
> digits; an Ereignis whose code is from before the six-digit codes (12.2026) keeps its four
> digits – and its posters – until the KP makes a new code. Bound phones and an editor's
> session keep working. Wrong codes
> never rotate the code – that would let anybody with the poster lock every crew out for good;
> rotating is the KP's «Neuer Code». A redeemed device is a row in
> `feld_device_claims`, which is what makes **Alle Geräte abmelden** possible for a lost phone –
> deliberately separate from **Neuer Code**, which only changes what *new* devices unlock with.
>
> Practical consequence: **a printed Einsatzzettel is a working credential for 30 days for
> whoever also has the code** – it prints both, because a QR handed over without its code
> strands the crew that scans it. Collect them at the end of an Ereignis
> ([`SETUP.md`](SETUP.md) §7), and use **Neuer Code** when an Ereignis ends or a slip goes
> missing.

---

## Technology Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| **Real-time sync** | Socket.IO + polling fallback | WebSocket for speed, polling for reliability in unstable field networks |
| **Database** | PostgreSQL | Robust, widely supported, async driver available (asyncpg) |
| **ORM** | SQLAlchemy 2.0 async | Type-safe, eager loading, migration support via Alembic |
| **Frontend framework** | Next.js 16 App Router | React 19, great DX – used as an all-client app: every page is `'use client'`, because the board is a live surface |
| **State management** | React Context | Sufficient for this scale, no external state library needed |
| **UI components** | shadcn/ui + Tailwind CSS 4 | Composable, accessible, easy to customize |
| **Map tiles** | MapLibre GL + self-hosted TileServer GL | Offline-capable (vector tiles), free OSM data, no vendor lock-in |
| **Thermal printing** | Separate agent (Python) | Decoupled from web server, runs on dedicated hardware (Pi) |
| **Package managers** | pnpm + uv | Fast, disk-efficient, modern |
| **Auth** | JWT (stateless) + token blocklist | Simple, works across deployments, no session store needed |
