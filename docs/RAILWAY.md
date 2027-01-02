# Railway Deployment Guide

> [!IMPORTANT]
> **Both deployment paths are supported.** Railway (this guide) and the docker-compose stack
> in **[`DEPLOYMENT.md`](DEPLOYMENT.md)** run the same code – pick by who runs the server, not
> by which is "real". Railway means somebody else keeps the machine alive; compose on a box in
> the Gerätehaus means the board survives an internet outage. A station that does not want a
> server to look after should take Railway. Either way, start at **[`SETUP.md`](SETUP.md)** for
> the station-level setup that follows deployment.
>
> **They do not run the same artefacts, and that changes how you pin a version.** Compose pulls
> the published GHCR images and `KP_RUECK_TAG` picks which release. Railway builds from a branch
> of your fork (§3.2), so there is no tag to pin – you pin by choosing what you merge into the
> branch Railway watches. Read §8.1 before you ever point it at `main`.

Railway runs KP Rück as **three services** – PostgreSQL, backend, frontend – built from the
Dockerfiles in this repository. Most of this guide applies to any Docker-capable PaaS; the
parts that are genuinely Railway-specific are marked.

---

## 1. How the two services find each other

Railway has **no shared reverse proxy** in front of your services: the frontend and the backend
are two separate hostnames. Read this section first – it is short, and it is the difference
between a board that updates live and one that quietly lags five seconds behind.

### 1.1 One variable does it: `API_URL`

HTTP is easy – the frontend proxies it server-side through its own `/backend-api` route.
**WebSockets cannot use that proxy**, because Next.js API routes handle HTTP, not socket
upgrades, so the browser has to address the backend directly.

It learns that address from **`API_URL` on the frontend service**, the same runtime variable
the HTTP proxy already uses: the server passes it to the page, and `getWsUrl()`
(`frontend/lib/env.ts`) prefers it over everything else. Set `API_URL` to your backend's public
URL and real-time sync works – on a generated domain, on a custom domain, on any host.

So the whole requirement is:

- **frontend:** `API_URL=https://<your-backend-domain>`
- **backend:** `CORS_ORIGINS=https://<your-frontend-domain>` – exact origin, scheme included,
  no trailing slash.

Both are read at **runtime**. Changing either takes a restart, not a rebuild.

### 1.2 Domain names are tidiness, not a requirement

If the browser is told nothing, it still guesses, and the guess is the old naming convention:
frontend `kp-rueck.up.railway.app` → backend `kp-rueck-api.up.railway.app`, and same-origin for
anything else.

| Frontend public domain | Backend domain guessed if `API_URL` is missing |
| --- | --- |
| `kp-rueck.up.railway.app` | `kp-rueck-api.up.railway.app` |
| `kp.feuerwehr-musterhausen.ch` | *(same origin – nothing listens there)* |

That fallback is why the `<name>` / `<name>-api` convention is worth keeping: it reads well and
it makes the examples in this guide true. It is **no longer load-bearing**. With `API_URL` set,
name the domains whatever you like, custom domains included.

> **`NEXT_PUBLIC_WS_URL` is an override almost nobody needs.** It still works, it is still a
> build `ARG` in `frontend/Dockerfile`, and it is still inlined at build time – so changing it
> needs a redeploy, and it ties an image to one station. `API_URL` supersedes it. Set it only if
> your socket endpoint is genuinely somewhere other than `API_URL`.

> **A custom domain on the *backend* works too, and needs nothing extra.** It used to need a
> rebuild: the frontend's Content-Security-Policy was written into the image at build time, and
> its `connect-src` knew only the app's own origin, `localhost` and `*.railway.app` – so the
> browser aimed the socket at `wss://kp-api.example.ch` correctly and then refused to open it.
> The policy is now assembled per request in `frontend/middleware.ts`, from the same runtime
> `API_URL`, so whatever you set in §1.1 is also what the browser is allowed to talk to. Set the
> variable, restart the frontend; there is nothing to rebuild and no second variable.

---

## 2. Prerequisites

- A Railway account: <https://railway.app>
- This repository on GitHub (Railway deploys from a repo, not from GHCR images)
- Optional: the CLI, `npm install -g @railway/cli`
- Two secrets generated up front – you will paste them in a minute:

  ```bash
  openssl rand -hex 32   # AUTH_SECRET_KEY
  openssl rand -hex 32   # SECRET_KEY
  ```

  Keep both **stable forever**. `AUTH_SECRET_KEY` signs login tokens; changing it logs
  everyone out mid-operation.

---

## 3. Setup

### 3.1 Create the project and database

1. <https://railway.app/new> → **Deploy from GitHub repo** → select your `kp-rueck` fork.
2. In the project, **New → Database → PostgreSQL**. Railway provisions it and exposes
   `${{Postgres.DATABASE_URL}}` as a reference you can use from other services.

### 3.2 Backend service

1. **New → GitHub Repo →** `kp-rueck`, then in Settings:
   - **Root Directory**: `/backend`
   - **Builder**: Dockerfile · **Start command**: `./start.sh`
   - **Healthcheck path**: `/health` · **Healthcheck timeout**: `300`
   - **Restart policy**: `ALWAYS` · **Replicas**: `1` · **App sleeping**: off

   Type these in. The repository carries no `railway.json` – Railway stops reading
   config-as-code files on 2026-12-01 – so the service settings are the only place they live,
   and each environment has its own copy (§8.2). Why `ALWAYS` and why one replica: §7.

2. **Attach a volume** – Settings → Volumes → New Volume, mount path **`/mnt/data`**, 5 GB or
   more. Reko photos live here; without a volume they land in ephemeral container storage and
   vanish on the next deploy.

   > Railway mounts the volume owned by root. The backend's entrypoint starts as root, hands
   > `/mnt/data` to `appuser` and then drops to it (`backend/entrypoint.sh`, `gosu`), so the
   > mount needs nothing from you. (KP Front is different – it runs as uid 10001 and needs
   > `RAILWAY_RUN_UID=0`. Do not copy that setting into this project; it is not needed.)

3. **Variables:**

   ```
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   SECRET_KEY=<openssl rand -hex 32>
   AUTH_SECRET_KEY=<openssl rand -hex 32>
   ADMIN_SEED_PASSWORD=<at least 12 characters>
   VIEWER_PASSWORD=<at least 12 characters>
   PHOTOS_DIR=/mnt/data/photos
   CORS_ORIGINS=https://<your-frontend-domain>
   ```

   `CORS_ORIGINS` you will only know after step 3.3 – set it then, or set it now if you already
   fixed the frontend domain in §1.2.

4. Deploy. `start.sh` runs `alembic upgrade head` on every boot, then seeds on first run.

   > **The first deploy is the slow one.** It applies every migration to an empty database and
   > then seeds, and uvicorn only binds a port afterwards – so Railway sees nothing to health-
   > check for a while. The healthcheck timeout is set to 300 s in the service settings
   > (step 1) for exactly this reason. Later deploys are fast, because the migrations are
   > no-ops. If a first deploy does time out, redeploying usually succeeds: the schema is
   > already migrated by then.

### 3.3 Frontend service

1. **New → GitHub Repo →** `kp-rueck`, then in Settings:
   - **Root Directory**: `/frontend`
   - **Builder**: Dockerfile · **Start command**: `node server.js`
   - **Healthcheck path**: `/` · **Healthcheck timeout**: `300`
   - **Restart policy**: `ALWAYS` · **Replicas**: `1` · **App sleeping**: off

   As for the backend, these live in the service settings only – there is no
   `frontend/railway.json`.

2. **Variables:**

   ```
   API_URL=https://<your-backend-domain>
   CARTO_API_KEY=<your CARTO browser API key>
   ```

   `API_URL` is read **at runtime**, both by the server-side `/backend-api` proxy route and by
   the page that tells the browser where to open its WebSocket (§1.1). It is the only frontend
   variable every deployment needs for the API. `CARTO_API_KEY` is read at runtime too and is
   appended as `?key=` to the Voyager and Dark Matter raster requests; keep it in Railway's
   service variables, not in source or a `NEXT_PUBLIC_*` build argument.

   > [!WARNING]
   > **Do not set `NEXT_PUBLIC_API_URL`.** It is inlined at *build* time and makes the browser
   > call the backend origin directly, which turns the session cookie into a third-party
   > cookie. Safari blocks those, so **mobile logins fail with "Sitzung abgelaufen"** while
   > desktop keeps working. This is not hypothetical – it is exactly how the public demo broke,
   > and deleting the variable is what fixed it. Leave it unset and the browser talks to
   > `/backend-api` on its own origin, keeping the cookie first-party.

3. Set the public domains for both services now (Settings → Networking → Public Networking),
   so you have the exact origins for `API_URL` and `CORS_ORIGINS`. Any names work – see §1.2.

4. Go back to the backend and set `CORS_ORIGINS` to the frontend's URL, exactly – scheme
   included, no trailing slash.

### 3.4 First login

Open the frontend URL and log in as **`admin`** with your `ADMIN_SEED_PASSWORD`. Change it
immediately, then continue with [`SETUP.md`](SETUP.md) for roster, fleet and integrations.

A **`viewer`** account also exists, using `VIEWER_PASSWORD` – that is the read-only login for
wall displays and kiosk screens.

There is **no shared `editor` account in production.** It is created only outside production
(`backend/app/seeds/boot.py`); editors get individual accounts. `EDITOR_PASSWORD` is ignored here –
if you find it in an older deployment of yours, it is doing nothing.

---

## 4. Production mode is automatic on Railway

You do **not** need to set `ENVIRONMENT=production`. Railway injects `RAILWAY_ENVIRONMENT` and
friends, and `backend/app/environment.py` treats any of them as production. Setting
`ENVIRONMENT=production` explicitly is harmless and slightly clearer.

What production mode changes – all of it fail-closed:

- **Secrets are mandatory and must be strong.** A missing `SECRET_KEY`, or one containing
  `change_this`, `secret`, `password`, `test`, `demo`, `openssl_rand`, aborts startup instead of
  falling back to a generated value. Minimum 32 characters.
- **`AUTH_BYPASS_AUTH_DEV=true` refuses to start.** There is no way to disable auth here.
- **No sample data at all** – no demo incidents, and no sample fleet, roster, materials or
  training locations. The board starts genuinely empty.
- **No shared editor login** (see above).
- **Secure cookies.** The backend works this out from `CORS_ORIGINS`: yours is `https://…`, so
  the login cookie keeps its `Secure` flag. `AUTH_COOKIE_SECURE` is only an override for the
  case where that inference is wrong, which on Railway it never is. Do not set it – a stale
  `false` copied from a LAN install's `.env` would send login cookies in the clear over TLS.

If the backend crash-loops on the first deploy, read the logs before changing anything: it is
almost always one of these refusing a weak or missing value, and the message names the variable.

---

## 5. Environment variables

### Backend

| Variable | Value | Notes |
|---|---|---|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` | Railway reference, not a literal string. Railway hands out a `postgresql://` URL and the backend rewrites it to `postgresql+asyncpg://` itself (`config.py`), so paste it through unchanged |
| `SECRET_KEY` | 32-byte hex | Signs every public token: check-in, Reko, viewer, alarm-intake and `/feld`. **Required. Keep stable** – changing it invalidates every printed QR and poster |
| `AUTH_SECRET_KEY` | 32-byte hex | Signs login/refresh JWTs. **Required. Keep stable** – changing it logs everyone out |
| `ADMIN_SEED_PASSWORD` | 12+ characters | The initial `admin` login, created on first seed. Optional, together with `VIEWER_PASSWORD`: leave both unset and the board boots **unclaimed** – the first visitor creates the accounts at `/setup` with the one-time «Einrichtungscode» from the backend's deploy log (`grep Einrichtungscode`; `SETUP_TOKEN` chooses your own) |
| `VIEWER_PASSWORD` | 12+ characters | The read-only `viewer` login. Required whenever `ADMIN_SEED_PASSWORD` is set – the seed refuses one without the other |
| `PHOTOS_DIR` | `/mnt/data/photos` | Must point inside the mounted volume |
| `CORS_ORIGINS` | `https://<frontend>` | The frontend's exact origin |
| `PORT` | `8000` | Railway sets this automatically |
| `DEPLOYMENT_ROLE` | `production` (default) or `staging` | What this instance may do to the outside world. Leave it unset on the real deployment; see §5.1 |
| `CLIENT_ADDRESS_SECRET` | 32-byte hex | The **same value on the frontend**. Lets the backend tell callers apart: the frontend's `/backend-api` proxy reaches it through the backend's public domain, whose edge rewrites X-Forwarded-For to «frontend, edge node»; with the secret the proxy names the caller from the `X-Real-IP` its own edge set – without this every browser shares one rate-limit, login-throttle and Feld-Code bucket. Check with `GET /backend-api/api/diag/client-address` as admin: `source` `frontend-proxy` and your own address |
| `STANDBY_SYNC_TOKEN` | 32-byte hex | Only with a standby box ([`STANDBY.md`](STANDBY.md)): its key to `POST /api/standby/sync`, the same value on the box. Unset = the board accepts no standby writes |

Optional, per integration: `DIVERA_ACCESS_KEY`, `TRACCAR_*`, `PRINT_AGENT_TOKEN`,
`INCIDENT_EXPORT_TOKEN` (a secret; `GET /api/stats/incidents`, the closed Einsätze for another system),
`KP_FRONT_ALARM_URL` + `KP_FRONT_ALARM_SECRET` (a secret; «An KP Front übergeben», never on
staging), `KP_FRONT_LINK` (a secret; [`LIVE-LINK.md`](LIVE-LINK.md)), `KP_FRONT_LAYERS_URL` + `KP_FRONT_LAYERS_KEY` (a secret; [`MAP-LAYERS.md`](MAP-LAYERS.md)), `OFFSITE_BACKUP_*` (six, one a secret; §9, never active on staging). See
[`ALARM-INTEGRATIONS.md`](ALARM-INTEGRATIONS.md), [`PRINT_AGENT.md`](PRINT_AGENT.md) and [`DEPLOYMENT.md`](DEPLOYMENT.md#kp-front-hand-over).

`HEALTHCHECK_PING_URL` is worth setting on any deployment somebody depends on: a 60 s job GETs
it, so an external monitor (healthchecks.io or any cron monitor) alerts when the pings *stop*.
A ping means «the board works», not only «the process runs»: before each one the backend does one
tiny write in its database, with 3 s to answer, and sends nothing when that fails
(one line in the log, another when the database is back). So the pings stop for a container
that was stopped with nothing replacing it, for a wedged event loop, and for a backend whose
Postgres is down, read-only or does not answer. When the photo volume has less than 10 % free, the
ping says «failed» with the reason; the Postgres volume is not measured. Point it at a check with a 1 min period and a few minutes
of grace. Empty = no job; a failed ping is logged and swallowed, so a monitoring outage can
never take the board down with it. Same variable, cadence and rule in KP Front.

### Frontend

| Variable | Value | Notes |
|---|---|---|
| `API_URL` | `https://<backend>` | Read at **runtime** – by the `/backend-api` proxy *and* as the WebSocket origin handed to the browser (§1.1). **Required** |
| `CLIENT_ADDRESS_SECRET` | 32-byte hex | The same value as on the backend (§5 Backend). The proxy sends the caller's address with it |
| `CARTO_API_KEY` | CARTO browser API key | Read at **runtime** and added only to CARTO raster tile requests. Required when the station selects Voyager or Dark Matter |
| `CLIPS_URL` | *(unset)* | Read at **runtime**. The clip site the help and the user menu link to. Unset = `https://lernen.kp-front.ch`, `off` = no clip links |
| `NEXT_PUBLIC_WS_URL` | `wss://<backend>` | Optional override, needed by almost nobody since `API_URL` supersedes it (§1.2). Inlined at build time – changing it needs a redeploy |
| `PORT` | `3000` | Railway sets this automatically |

> `NEXT_PUBLIC_API_URL` must stay **unset** – see the warning in §3.3. The published frontend
> image is deliberately built without it for the same reason.

### 5.1 A second instance to test on: `DEPLOYMENT_ROLE`

A useful way to try a change before it reaches the people on call is a second instance, running
the same images, ideally on a copy of the real database – because a copy is the only thing that
reproduces the data you actually have.

The problem with that copy is that it brings the switches with it. One setting lives in the
database and points outward:

| Setting | What it does | In a copy |
|---|---|---|
| `alerting.enabled` | master switch for outbound alerting (Ausalarmierung) | arrives already on |

Turning it off by hand does not hold: the next copy overwrites it, and anyone tidying the
settings page re-arms it. So the lock lives in the environment instead, where a database dump
cannot reach it:

```
DEPLOYMENT_ROLE=staging
```

What it changes – and this is the complete list:

1. **Outbound alerting is refused.** Every send goes through one seam, and that seam raises
   instead of calling the provider – regardless of `alerting.enabled`. The API answers **403**
   with a German sentence naming the reason, and the buttons in the UI are visibly disabled
   with the same reason. Never a silent success.
2. **A permanent band** at the top of every page, including the login screen, reading
   *Staging – Übungssystem*. The cheapest of them, and the one that catches the most
   common mistake – the wrong browser tab at 02:00.
3. **`GET /api/integrations`** reports `deployment.role`, `deployment.blocked_domains` and a
   per-domain `blocked` / `blocked_reason`, so the lock is visible to an API caller too. The
   small public version is `GET /api/deployment`.
4. **«An KP Front übergeben» is refused** (domain `handoff`): a staging board never opens an
   Einsatz on a real KP Front. The API answers 403; the confirm shows the send disabled, with
   «Auf diesem System gesperrt.»

Deliberately **not** blocked, because they are the point of having the instance: printing,
Traccar/GPS reads, inbound alarms, and everything else. Apart from the four points above, nothing
in the application behaves differently – the whole idea is that the second instance rehearses
the real one.

Notes:

- **Unset or empty means `production`**, which blocks nothing. That is the case every existing
  deployment is in, and it keeps working with no variable change.
- **`production` and `staging` are the only recognised values**; case and surrounding whitespace
  are ignored, so `Staging` and ` staging ` both work.
- **Any other value refuses to start.** `DEPLOYMENT_ROLE=stagging` aborts the boot with an error
  naming the value it got and the values it accepts. This is deliberate: an unset variable means
  nobody made a claim, so the safe default applies – but a *set* one means somebody intended
  something specific, and if we cannot tell what, the one reading we must not quietly pick is the
  one that lifts every lock. You meet that failure as a failed deploy, which costs minutes; the
  alternative is a test instance that can alarm the station, which costs a callout.
- There is no value that *unlocks* anything. Whatever you put in this variable you get exactly
  one of three outcomes: ordinary production behaviour, more refusals, or no process at all.
- This is a separate axis from `ENVIRONMENT` (§4). A test instance on Railway is still a
  *production* environment in the hardening sense – mandatory secrets, no auth bypass, no sample
  data – and that is intended: what gets tested should be the path that runs live.
- Give the test instance **its own** `SECRET_KEY` and `AUTH_SECRET_KEY`, and its own webhook
  secrets, so a link copied from one does not work against the other.
- A copy of a real database is real personal data at a second address, not a test fixture. Give
  the instance the same access restrictions as the original, refresh the copy rather than letting
  it age, and do not enable a shared demo login on it.

---

## 6. What you give up compared to docker-compose

Worth knowing before you commit, not after.

| | docker-compose | Railway |
|---|---|---|
| **Internet outage** | Board and printing keep working on the LAN | Everything is unreachable |
| **Offline map tiles** | Yes, tileserver behind `/tiles` | **No** – see below |
| **Real-time sync** | Always (single origin routes `/socket.io`) | Yes, with `API_URL` set (§1.1) |
| **Origins** | One, via Caddy | Two hostnames |
| **Machine upkeep** | Yours | Railway's |
| **Passwordless local login** | Yes, for the machine that runs the stack | **No** – see below |
| **Cost** | Hardware once | Monthly |

**Offline tiles do not work on Railway.** There is no reverse proxy to route `/tiles` to a
tileserver, which is where the browser looks on any deployed origin. The map falls back to
the online map, which is fine until the connection you are already relying on for the
whole deployment goes away. (With [`MAP-LAYERS.md`](MAP-LAYERS.md) set up, the backend holds a copy of the swisstopo
map; it helps when swisstopo is away, not when Railway is.) If offline maps matter to you – and for a fire station they usually
do – that is an argument for the compose path.

**Passwordless local login does not work on Railway, and the backend refuses to start if you
configure it there.** On the compose stack the trust boundary is a Caddy listener published on
`127.0.0.1` only, and the public site *deletes* the `X-Local-Autologin` header so no other
client can claim to be that machine ([`DEPLOYMENT.md` §10](DEPLOYMENT.md#10-passwordless-local-login-the-stations-own-machine)).
Railway has neither: the backend is its own public origin with no reverse proxy of ours in
front, so the header arrives untouched from anywhere on the internet and the shared secret
would be the only thing between a stranger and an editor session. That is a different and much
weaker feature, so `LOCAL_AUTOLOGIN_USER` / `LOCAL_AUTOLOGIN_SECRET` stop the boot here with
that reason rather than quietly running it. Leave both unset on Railway.

**The print agent still runs on your premises** either way. It is a pull agent: it sits on the
station LAN next to the printer and polls the backend, so it works against a Railway backend
without any inbound firewall rule. Point `BACKEND_URL` at your backend's public URL. See
[`PRINT_AGENT.md`](PRINT_AGENT.md).

---

## 7. Do not run more than one replica

Replicas = `1` on both services is deliberate. It is a service setting (until 2026-10 it was
`numReplicas: 1` in both `railway.json` files) and nothing in the repository holds or checks it
any more, so read it back after anyone has been in the service settings. Two backend replicas
break the application in two ways that are hard to diagnose:

- **WebSocket rooms are in-process.** `socketio.AsyncServer` is configured without a message
  queue, so a broadcast from replica A never reaches a browser connected to replica B. Half
  your operators stop seeing updates.
- **Background jobs would run twice.** Audit cleanup, the fallback print job, the sync
  scheduler and telemetry flush all run in-process – duplicated thermal prints, duplicated
  sync.

KP Rück is single-tenant by design: one station, one deployment, one instance. Scale the
container's CPU and memory if you need to, never the replica count.

### 7.1 The restart policy is `ALWAYS`, and that is not the obvious choice

Both services carried `ON_FAILURE` with `restartPolicyMaxRetries: 10`. `ON_FAILURE` restarts a
container that **crashed** – but a graceful shutdown exits 0, which Railway reads as a container
that finished its work, and nothing starts it again.

KP Front hit exactly that on 2026-08-03: a healthy container took a clean SIGTERM after sixteen
minutes, the service sat at 0/1 replicas, and prod served 502 for 25 minutes until a human opened
the app and noticed. The same shape sat here, untriggered.

A station server has no successful exit. Any stop is a fault, including a clean one – so
production is `ALWAYS`, and `restartPolicyMaxRetries` is gone, because it only means anything
alongside `ON_FAILURE` and next to `ALWAYS` it invites the reading that recovery gives up after
ten attempts.

**Staging deliberately keeps `ON_FAILURE`**, because staging also keeps app sleeping on
(§8.2) and the two settings make opposite statements about a stopped container. Staging is
allowed to stay down; production is not.

⚠️ **No restart or sleep setting does anything until the service redeploys**, and an untested
restart policy is a belief, not a recovery: stop a container on staging or the demo and confirm
it comes back by itself. The lesson that makes this worth writing down is fwo-shlink's – a
service sat `SLEEPING` for a day with the flag already committed as `false` (in its
`railway.json`, back when Railway read one), because nothing had redeployed it.

---

## 8. Updating

Railway redeploys on push to your default branch. Because `start.sh` runs
`alembic upgrade head` on boot, schema migrations apply automatically – the same behaviour as
the compose path.

Read [`CHANGELOG.md`](../CHANGELOG.md) before updating: MAJOR means operator action is
required, MINOR means new features and automatic migrations, PATCH means fixes. Before 1.0, a MINOR can need operator action too: then its «Upgrade notes» say so.

To roll back, redeploy an earlier deployment from the Railway dashboard. **A database dump from
a newer version will not restore into an older one** – migrations only run forwards.

**Rolling back past `c5967099` (24.12.2026, #555):** keep `material_id` nullable in
`RapportMaterialRow` and `MaterialReturnUnit` (`backend/app/schemas/feld.py`). Since that commit a
saved Rapport can hold a material that left the station, without an id. Older code answers 500 for
such a Rapport, on the board and on `/feld`. No migration is involved, so the boot does not warn.

**Going back with the backup** – the way for a release that migrated the database, when what was
written since may be lost. You need the dump from before the update (§9):

1. Stop the writers: remove the active deployment of the backend and of the frontend.
2. Make an empty database beside the live one on the same Postgres service (`createdb`, with the
   public address), and restore the dump into it:
   `pg_restore --no-owner --no-privileges --exit-on-error -d "<public address of the new database>" <dump>`.
   The newer database stays untouched until you are sure.
3. Point the backend's `DATABASE_URL` at the new database, with the private address, **without a
   deploy**: `--skip-deploys` in the CLI, or hold Alt on «Deploy» in the dashboard. A deploy at this
   point can start the newer version, which migrates the restored database. If that happened, drop
   that database and do step 2 again.
4. Deploy the source of the earlier version on both services as a new deployment. Do not use the
   dashboard's «Rollback»: it also brings back the old variables, and with them the address of the
   migrated database. Then read the backend's deploy log: it starts without a migration, and the
   board shows the Einsätze of the backup.
5. The photos on the volume can stay: the older database names only its own. A photo deleted since
   the backup is missing, though. Put it back from the photo archive (§9); files that exist stay
   as they are:
   `railway ssh --service backend 'tar xzf - --skip-old-files -C /mnt/data/photos' < photos-<date>.tar.gz`.
   Then open an Einsatz with photos and look at them.

Steps 3 to 5 are not rehearsed on Railway. Try them on a test environment before you need them.

### 8.1 Rolling back code leaves the database ahead – and the app will not start

This one has bitten this project, so it is written down rather than learned twice.

`start.sh` runs `alembic upgrade head` on every boot. If a newer version ever ran – even for a
single deploy, even by accident – its migrations are already applied and `alembic_version`
holds a revision id that **the older code does not contain**. Roll the code back and the boot
fails with `Can't locate revision identified by '<id>'`; `set -e` ends the container, the
health check never passes, and the service serves 502 while the dashboard cheerfully reports
the last good deployment as "Online".

The symptom looks like a broken rollback. It is a database that is ahead of its code.

**Recovering, in order:**

1. Find the older code's head revision – the one migration file in that version whose id is
   nobody's `down_revision`.
2. Decide which way to go:
   - **Forward** (usually right): redeploy the newer version. The database already matches it.
   - **Back**: run the *newer* version's `alembic downgrade <older-head>` against the database.
     Use the migrations' own `downgrade()` functions; do not hand-write `DROP`s. You need a
     checkout of the newer code to do this, because the older one does not contain the files.
3. `alembic stamp` is the emergency lever, not the fix: it changes the version pointer without
   touching the schema, so the database and the pointer disagree afterwards. If you use it to
   get a service up, write down that the schema is still ahead – the next real upgrade will try
   to create objects that already exist and fail.

**Prevention:** never let a deployment target a branch that carries migrations the running
version does not have. That includes "just to see if it builds".

### 8.2 Where the Railway settings live, and the one the CLI cannot set

- **The dashboard is the only copy – nothing in the repository wins over it any more.** Until
  2026-10, `backend/railway.json` and `frontend/railway.json` carried these settings, and a
  value committed there *beat* the dashboard: it was reapplied on every deploy and could not be
  changed in the UI, and staging's differences were written into the files under the schema's
  top-level `environments` key. Railway stops reading config-as-code files on 2026-12-01, so
  the files are gone and so is that protection. The values now live in each service's settings,
  **per environment**, and a change in the dashboard sticks – including a mistaken one. What
  they are:

  | | Production | Public demo | Staging |
  | --- | --- | --- | --- |
  | Builder | Dockerfile | Dockerfile | Dockerfile |
  | Start command | backend `./start.sh` · frontend `node server.js` | same | same |
  | Healthcheck path · timeout | backend `/health` · frontend `/` · both `300` | same | same |
  | Restart policy | `ALWAYS` | `ON_FAILURE` | `ON_FAILURE` |
  | App sleeping | off | **on** (frontend, backend, Postgres) | **on** |
  | Replicas | `1` | `1` | `1` |

  Set staging's two differences in the staging environment's service settings, and read them
  back in production afterwards – the same rule as the branch below.

- **The public demo sleeps when nobody uses it** (project `kp-rueck-demo`, since 2026-11). Railway
  puts a service to sleep 5–10 minutes after its last outbound packet and wakes it on the next
  request, private network included – a cold boot of 10–30 s. So in `DEMO_MODE` the backend
  sends nothing while no board is connected: no heartbeat, no Divera or roster polls, no hourly
  sweeps, and the weather, notification, telemetry and demo-position jobs skip their ticks
  (`backend/app/demo_activity.py`, the `demo` column of `backend/app/background/jobs.py`). A
  hidden demo tab lets go of the server after 10 minutes: it drops its socket, asks nothing
  more, and loads no page when the demo is reset. Every boot resets the demo, so each wake is
  a fresh demo. That reset is the demo's only seed: in `DEMO_MODE`, `backend/start.sh` runs
  neither the boot seed nor the account script. A boot whose reset fails or refuses does not
  start (the backend exits, and `ON_FAILURE` starts it again). A release with a broken seed
  never passes its healthcheck and does not go live – but each attempt removes the data of the
  shared database before its seed fails (and leaves a part of the new data at most), so the
  running demo has no accounts until its next wake or the midnight reset seeds it again.
  Visitors come in through `kp-rueck.ch/demo/`,
  which polls the frontend's `/ready` and opens `/login` once frontend, backend and database
  answer. Do not point an uptime monitor or `HEALTHCHECK_PING_URL` at the demo: either keeps it
  awake around the clock.

- **The deploy branch is per environment – but only the dashboard can set it.** Two
  environments of the same project can genuinely watch different branches (verified: staging on
  `develop`, production on `main`, at the same time). The CLI cannot get you there, and it fails
  in two different ways:

  | Command | What it does |
  | --- | --- |
  | `railway service source connect --branch X --environment Y` | Accepts `--environment` and **ignores** it. A service has one id across every environment, and this writes the branch on the *service* – so pointing staging at another branch **also repoints production**, which then deploys and migrates. |
  | `railway environment edit --service-config <svc> source.branch X` | Environment-scoped by name, but observed to apply **nothing at all** and report no error. |

  So: set it in the dashboard, and read the result back before trusting it
  (`railway environment config --environment <name> --json`, look for `source.branch`). To
  deploy a specific state without touching any branch setting, `railway up --service <s>
  --environment <e>` uploads the working tree and cannot affect another environment.

  General rule for a shared service: before changing anything, establish whether the setting is
  per environment or per service, and **verify afterwards** – a CLI flag being accepted is not
  evidence that it did anything.

---

## 9. Backups

**Railway is not the same problem as Compose, and this section says plainly what you do and do
not get.** There is no cron container to lean on and no host filesystem outside the volume, so
the scheduled sidecar from [`DEPLOYMENT.md` §6](DEPLOYMENT.md#6-backups) **does not exist here**.
What you have instead is four things: two automatic, one by hand, and one to switch on:

**1. The database – covered, by Railway.** Managed PostgreSQL takes automatic backups with
point-in-time recovery. Check the retention on your plan in the database service's *Backups*
tab; do not assume it is what you want. This is a genuinely good backup and it is the reason
this page does not try to rebuild one.

**2. Before every migration – covered, by us.** The backend takes a `pg_dump -Fc` snapshot on
boot whenever a migration is pending, into `/mnt/data/backups` on the volume, newest 5 kept.
That is the gap Railway's nightly cannot close: a deploy that migrates live data at 14:20 and
goes wrong is not helped by a backup from 03:00. Watch the deploy log for
`Pre-migration snapshot: /mnt/data/backups/premigration-….dump (… bytes, verified readable)`.
If the snapshot cannot be taken, the boot **stops before migrating**: the log says
`ERROR: pre-migration snapshot failed: <reason>. Migration NOT started.`, a `SNAPSHOT-FAILED`
marker is written to `/mnt/data/backups`, and the container exits – the health check never
passes and the service answers 502 (§8.1 describes how the dashboard hides that). The database
is untouched, so a deploy that «hangs» after an upgrade is a backup problem, not lost data: fix
the reason in the log and redeploy, or redeploy the previous release, which still matches the
schema.
`PREMIGRATION_BACKUP=false` skips the snapshot – only after you have arranged another verified
backup. A fresh empty database and a restart already at the newest migration need no snapshot.

**3. The photos – NOT covered by anything that is on by default.** Reko photos live on the `/mnt/data`
volume. They are not in the database, so Railway's database backup does not contain them, and
Railway's volume backups (where offered) are not something this project can schedule for you. A
database restored without them is a complete operational record pointing at missing images.

So switch on point 4 below, or **put a recurring reminder in the calendar** – monthly is a
reasonable pace for a station, and after any big Einsatz with Reko photos. From a machine with `railway` and a Postgres client
at least as new as the server (17.x today; `pg_dump` 15 will refuse outright with "server
version mismatch"):

```bash
railway link                                                    # select the project

# Database, custom format – same file the compose path produces. The PUBLIC address: pg_dump
# runs on your machine, and the private one does not resolve there.
railway run --service Postgres bash -c 'pg_dump -Fc --no-owner --no-privileges "$DATABASE_PUBLIC_URL"' > kprueck-$(date +%F).dump
pg_restore --list kprueck-$(date +%F).dump | head    # prove it is readable BEFORE you trust it

# Photos, from the volume, through the backend service.
railway ssh --service backend 'tar czf - -C /mnt/data/photos .' > photos-$(date +%F).tar.gz
tar -tzf photos-$(date +%F).tar.gz                   # must list your photos and end without an error
```

The inner command must be **single-quoted**: `railway run` injects the variables into the
process it starts, so `$DATABASE_PUBLIC_URL` has to survive your local shell unexpanded.

No matching client to hand? Borrow one:

```bash
railway variables --service Postgres --kv | grep DATABASE_PUBLIC_URL   # host/port/password
docker run --rm postgres:17-alpine pg_dump -Fc "postgresql://…" > kprueck-$(date +%F).dump
```

**4. Both halves, every night – when you switch it on.** The app's own encrypted off-site backup
copies the database and the photos into a SharePoint folder, with retention:
[`DEPLOYMENT.md` §6.3](DEPLOYMENT.md#63-encrypted-off-site-backup-to-sharepoint). It needs six
variables on the backend service and runs only in the Railway environment named `production`. Set
`HEALTHCHECK_PING_URL` too, or only the log says that it failed. Without it, the monthly pull above
is the only copy of the photos.

Verify a restore occasionally rather than assuming it works – a backup nobody has restored is a
hypothesis. [`DEPLOYMENT.md`](DEPLOYMENT.md) §6.1 has the restore procedure and it applies here
too; restore into a scratch database (a local `postgres:17` container is enough), not into
production.

---

## 10. Resetting the database

Only for a deployment with nothing worth keeping – this destroys all data.

**Dashboard:** PostgreSQL service → Data → Reset Database, then redeploy the backend.

**CLI:**

```bash
railway link
railway run psql "$DATABASE_URL" -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
```

Then redeploy the backend: `start.sh` recreates the tables via Alembic and re-seeds.

---

## 11. Troubleshooting

**The board only updates every few seconds.**
The WebSocket is not connecting and it has fallen back to polling. Check, in this order:
`API_URL` is set on the frontend service and names the backend's **public** origin (a
`*.railway.internal` address or a bare service name is deliberately ignored – the browser
cannot reach it); the frontend has been **restarted** since you set it; `CORS_ORIGINS` on the
backend matches the frontend origin exactly. All three are runtime values, so a **restart** is
enough – the Content-Security-Policy follows `API_URL` per request and no longer needs a
rebuild to allow a custom backend domain.

**Mobile login fails with "Sitzung abgelaufen", desktop works.**
`NEXT_PUBLIC_API_URL` is set on the frontend service. Delete it – and then **force a rebuild**,
because two things that look like they would work do not:

```bash
railway variable delete NEXT_PUBLIC_API_URL --service frontend
railway redeploy --service frontend --from-source --yes    # NOT plain redeploy
```

Deleting the variable triggers no deploy on its own, and a plain `railway redeploy` re-deploys
the existing *build artifact* with the old value still baked in. Only `--from-source` pulls the
commit and rebuilds. Because the value only matters at build time, every check short of the
rebuild – page loads, health, even the CSP header – comes back green while nothing has actually
changed. Confirm it took by fetching the page and grepping the `/_next/static/chunks/*.js` for
your backend host: zero hits means the inlining is gone.

Nothing else depends on the variable: the socket takes its address from `API_URL`, and so does
the Content-Security-Policy.

**Backend crash-loops on first deploy.**
Read the logs. Production refuses weak or missing secrets by design, and the error names the
variable. See §4.

**Frontend cannot reach the backend.**
Verify `API_URL` is set on the frontend, that `CORS_ORIGINS` on the backend exactly matches the
frontend origin (scheme, no trailing slash), and that the backend healthcheck at `/health` is
green.

**Photos disappear after a deploy.**
The volume is missing or `PHOTOS_DIR` does not point inside it. Backend startup logs should
show `Photo storage directory: /mnt/data/photos`. See [`PHOTO_STORAGE.md`](PHOTO_STORAGE.md).

---

## 12. Storage sizing

Photos are the only thing that grows meaningfully. After compression a photo is roughly 200 KB,
and a Reko report holds up to 20 of them:

| Reports | Photo storage |
|---|---|
| 100 | ~400 MB |
| 1,000 | ~4 GB |
| 10,000 | ~40 GB |

The database itself stays small – incidents and personnel are text rows.

---

## 13. Checklist

- [ ] Frontend: `API_URL` points at the backend's public origin (§1.1) – this is what makes
      real-time sync work; the `<name>` / `<name>-api` domain convention is only tidiness (§1.2)
- [ ] Backend: `SECRET_KEY`, `AUTH_SECRET_KEY`, `ADMIN_SEED_PASSWORD`, `VIEWER_PASSWORD` set and strong
- [ ] Backend: `DATABASE_URL` uses the `${{Postgres.DATABASE_URL}}` reference
- [ ] Backend: volume mounted at `/mnt/data` and `PHOTOS_DIR=/mnt/data/photos`
- [ ] Backend: `CORS_ORIGINS` matches the frontend origin exactly
- [ ] Both: the same `CLIENT_ADDRESS_SECRET`; `/backend-api/api/diag/client-address` (as admin)
      shows your own address, not the same one on every device
- [ ] Frontend: `API_URL` set, `NEXT_PUBLIC_API_URL` **not** set
- [ ] Startup logs show `Photos directory ready: /mnt/data/photos`
- [ ] Logged in as `admin` and changed the seeded password
- [ ] Board updates instantly with two browsers open (proves the WebSocket, not polling)
- [ ] Replica count left at 1 (§7)
- [ ] A database dump has been pulled *and* restored once
- [ ] Continue with [`SETUP.md`](SETUP.md)

---

## Support

- Railway docs: <https://docs.railway.app>
- KP Rück issues: <https://github.com/feuerwehr-oberwil/kp-rueck/issues>
