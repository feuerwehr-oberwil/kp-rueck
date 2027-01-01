# Security Policy

KP Rück is a tactical operations board for a fire-service command post. It holds operational
incident data and a personnel roster, so we take security seriously and welcome responsible
disclosure.

## Reporting a vulnerability

**Please do not open a public issue for security vulnerabilities.**

Report privately via one of:

- A **GitHub private security advisory** ([Security → Report a
  vulnerability](https://github.com/feuerwehr-oberwil/kp-rueck/security/advisories/new)).
- **Email:** bastian.eichenberger@feuerwehr-oberwil.ch – reaches the maintainer directly,
  and stays reachable if someone else takes the project on. Also for reporters without a
  GitHub account.

Please include a description, reproduction steps, affected version/commit, and any impact
assessment. We aim to acknowledge reports promptly and will keep you informed as we investigate
and fix. This is a small project with one maintainer, so please don't read silence as
indifference – send a reminder.

Please don't share details publicly before a fix is available. We will credit you in the release
notes unless you prefer to stay anonymous.

## Supported versions

KP Rück is under active development; security fixes land on `main`. Self-hosters should track
the latest tagged release and update promptly – see [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

| Version | Supported |
| --- | --- |
| latest release / `main` | ✅ |
| older tags | ❌ (please update) |

## Security model

- **Auth:** username + password. Passwords are hashed with **bcrypt** (cost 12) and are never
  stored or logged in plaintext. Optional **Microsoft Entra ID** sign-in for deployments that
  have it; without it, local accounts are the only path.
- **Sessions:** short-lived JWT access tokens + refresh tokens delivered as **httpOnly cookies**
  (Secure by default; `AUTH_COOKIE_SECURE=false` exists only for plain-HTTP LAN deployments),
  with a server-side blocklist for revocation. Access and socket credentials issued or renewed
  by this version share their refresh token's session family, so logout also revokes earlier
  access tokens from the same login. This security upgrade performs a one-time credential
  reset: earlier access, refresh and socket tokens are rejected, so users must sign in again.
  Later routine upgrades retain the credential version and do not repeat the reset.
  An admin password reset or account deactivation revokes that account's existing access,
  refresh and socket sessions. Rotating `VIEWER_PASSWORD` through a redeploy does the same
  for the viewer account; restarting with the same password preserves its sessions.
- **How long a login lasts:** 7 days from the sign-in, and 90 days on a device that an admin
  marked as «Stations-PC» (Einstellungen › Benutzer). Neither end moves with use.
  - The mark is for one browser and one account, and it signs nobody in by itself: it is a
    random secret in an httpOnly cookie, and the database keeps only its SHA-256.
  - An admin account cannot be marked, and a marked account that becomes admin is signed out.
  - «Abmelden und entfernen» in the list signs the device out with the next request, sockets
    included. A new password, a deactivated or a deleted account does too.
  - A renewal is safe to repeat and to run in several tabs at once: it never ends a login.
  - **What remains:** whoever stands at that PC works with the rights of its account, and a full
    copy of the browser profile does as well until the login ends. Use a station
    account without admin rights, and remove the mark at once when the PC is stolen.
- **Brute-force protection:** failed password logins are counted **per client address and
  username**. By default, 5 failures lock that pair for 5 minutes. A failure more than 15
  minutes after the one before starts the count again, and a correct login clears it. Only
  failures count and each username has its own count, so several operators behind one
  command-post NAT do not lock each other out. The counts live in the backend's memory: a
  restart clears them. The lockout slows guessing from one address. It does not stop guessing
  from many addresses: there the 12-character password minimum is the protection. A separate,
  loose limit per address (30 login requests per minute by default, correct ones included,
  shared by everybody behind that address) only slows username spraying. Tunable via
  `LOGIN_MAX_FAILED_ATTEMPTS`, `LOGIN_FAILED_LOCKOUT_SECONDS`, `LOGIN_FAILED_WINDOW_SECONDS`
  and `LOGIN_RATE_LIMIT_PER_IP`.
- **Roles:** `admin`, `editor` (full CRUD), `viewer` (read-only) and `pending` (no right at
  all), enforced in the database by a check constraint. Under Entra ID sign-in, every right is
  an **explicit grant**: any tenant member can reach the login, so membership alone gives a
  `pending` account. `SSO_EDITOR_ALLOWLIST` makes the listed addresses editors at their first
  login.
- **Archived Ereignisse are for editors and admins.** A viewer reads everything of the running
  Ereignisse. From the archiving on, the lists, the single records, exports, prints, photos and
  live updates of that Ereignis refuse or leave it out for a viewer account
  (`backend/app/archive_scope.py`). Opening the Ereignis again brings it back.
- **Live updates require a login.** The Socket.IO connection is rejected without a valid session
  cookie or a session-bound handshake token (`WS_REQUIRE_AUTH`, default on since 0.2; it defaulted **off** before that, so anything
  able to reach `/socket.io` could subscribe to live incident broadcasts). The CORS origin
  whitelist is not the control here – CORS is enforced by browsers, and a script that omits
  `Origin` is not a browser. Delivery rechecks account status, current role, session expiry
  and revocation. Keep `WS_REQUIRE_AUTH=true`; disabling it permits anonymous live updates.
  If a socket cannot connect, the browser falls back to polling.
- **Microsoft login transactions** are bound to a short-lived browser cookie, consumed once,
  and protected with PKCE and an ID-token nonce.
- **A Microsoft account is identified by its tenant ID and object ID** (`tid` + `oid`), which
  never change – not by its e-mail address, which can. The first login stores the pair on the
  account. An account that existed before is linked once, by an exact e-mail match, on its
  next Microsoft login; after that the e-mail is only a label. Until that login the e-mail is
  still what ties the account to a person, so have privileged accounts sign in soon after the
  update. The one-time link compares the address without regard to case; when the address
  sits on an account of another Microsoft identity, or on several accounts, the login is
  refused and nothing is merged. A guest, even an allow-listed one, is never linked by e-mail:
  its address is set by its home tenant. A username prefix never links anything: a new account whose
  e-mail prefix is taken gets a numbered username. Administrators control the local e-mail address and the configured Entra
  tenant's account lifecycle.
- **Members get an account without any right, guests get no account.** A member of the
  configured tenant who signs in for the first time sees one page: the account waits for an
  administrator, who gives it a role under Einstellungen › Benutzer. The server refuses such an
  account everywhere else (`403 account_pending`, no live updates). Accounts that existed before
  this rule keep their role. A guest or external account
  (B2B guest, personal Microsoft account, one-time passcode) is refused unless its Entra object
  ID is listed in `SSO_GUEST_ALLOWLIST`. A guest is recognised by the `idp` claim, which Entra
  sends when another identity provider authenticated the user, and by the optional `acct`
  claim (`1` = guest). Add `acct` to the app registration's ID token (`docs/SETUP.md`): without
  it, a guest account that was created inside your own tenant looks like a member. With the
  claim in place, `SSO_REQUIRE_ACCT_CLAIM=true` refuses every token that does not carry it
  (unless its object ID is allow-listed), which closes that gap.
- **A leaked share link can be taken back.** The check-in link (24 h), the viewer link (24 h:
  the board with crew and vehicle positions) and the alarm link (30 days: creates alarms) are
  signed tokens. An editor can revoke all links of one kind for one Ereignis
  (`POST /api/events/{id}/share-links/{kind}/revoke`); they stop at once on the system that
  revoked them, and no session or other link is touched. With a standby box, revoke on the
  system that leads the Ereignis: the other one follows at the next sync, not before. Links
  issued before this existed keep working until they expire or are revoked.
- **The check-in poster never expires, so it opens very little.** Anybody with a photo of it can
  open the page from anywhere. It answers only while a real Ereignis is open, shows no roster and
  checks in only a full name that matches exactly one person of the station; every other name gets
  one and the same answer, and somebody already checked in gets the usual confirmation. It cannot check out, add a guest or read anything else. Tries are limited per
  address and per poster. What remains: somebody with a photo learns that an Ereignis is open
  (and the names of the Ereignisse when there are several), can try names one by one, and can
  check in a person whose name they know. The board shows each check-in and can take it back, the
  audit trail holds it with the address it came from, and a new poster (admin only,
  Einstellungen › Personal) ends the old one at once. The database keeps the poster's id, not
  its token.
- **Field access ends 48 hours after archiving.** Phones bound to a person, the Feld-Code and
  every Reko link of an Ereignis then answer `410 feld_event_ended`, on the hosted board and on a
  standby box. The credentials are not revoked: opening the Ereignis again brings them back while
  their own time is not over. The phone keeps what it has not sent and says whom to call.
- **Reko links: one kind can be taken back, one cannot.** The board's «Direkt-Link» for a Reko
  person is that person's Feld link: valid 72 hours and bound to a device claim. It is taken
  back like a Feld device: «Nicht ich», then «Abmelden» on the phone, or «Abmelden» beside the
  Feld-Code under «Links & QR», which signs out all devices of the Ereignis. A bare Reko form
  link without a person (24 hours) reads and writes one Reko report and its photos, shows the
  Einsatz's address, description and Melder, and filing it can change the Einsatz's status and
  priority. It exists only through the API (`POST /api/reko/generate-link` without
  `personnel_id`). It has no revoke action: it works until it expires, unless `SECRET_KEY` is
  changed, which ends every link.
- **Field credentials** have separate poster, five-minute single-use person-picker and
  person-bound device stages. Device logout revokes newly issued Reko child credentials too.
  The upgrade migration revokes existing device and person-picker claims once. Printed
  poster links still work: enter the Feld-Code again and select a person. All earlier Reko
  form links are rejected; create a new link from the board or the field surface. Reports,
  photos and their associations are preserved and remain accessible through the board.
  Keep Reko form links and photo URLs private: both contain the form's read/write credential.
  Share downloaded image files when only a photo should be shared.
- **No bypass token.** Nothing stands in for a login: the admin and editor API needs a user's
  session, so the audit trail names an account for a write made through it. A script signs in
  like a person (`POST /api/auth/login`). `MASTER_TOKEN`, the static bearer token for scripted
  configuration up to 0.9, is no longer read. The scoped links (check-in, Reko, Feld) and the
  integration secrets are separate and unchanged.
- **Single-tenant:** one deployment = one station. Everything is served through one origin
  (Caddy in front of frontend, backend and tileserver); `CORS_ORIGINS` is the single allowed
  CORS origin. Online maps receive browser requests; address lookup goes through the backend
  to the configured provider. Integrations also exchange data. See [`PRIVACY.md`](PRIVACY.md)
  for those separate flows.
  Use HTTPS outside a trusted LAN, including internet-facing `NEXT_PUBLIC_API_URL` overrides
  in source builds. Plain HTTP exposes credentials and incident data to network observers.
- **Address lookup** requires a current board login or a live, person-bound field claim.
  The provider is configured by the operator; callers cannot choose an upstream URL.
  Requests share a database-backed dispatch budget across backend workers, have time and
  response-size limits, and do not follow redirects. The default is swisstopo; a self-hosted
  or permitted Nominatim service is optional. The public `nominatim.openstreetmap.org` endpoint
  is rejected as a configuration value. Set `GEOCODING_PROVIDER=disabled` to disable lookup.
- **Fail-closed integrations:** the generic alarm webhook and the print-agent endpoints reject
  everything until their shared secret is set. The alarm webhook secret can be set in the
  environment (which wins) or, left blank, is generated into the database on first boot.
- **Short machine secrets stop a production boot.** `STANDBY_SYNC_TOKEN`, `PRINT_AGENT_TOKEN`
  and `ALARM_WEBHOOK_SECRET` must be at least 32 characters when they are set, the same rule
  as `SECRET_KEY`. Outside production a short value logs a warning.
- **Every API route needs a logged-in user, or it is on one list with its gate.** A test
  (`backend/tests/test_security/test_route_auth_registry.py`) reads every route registered on
  the app and fails for a route that has no user dependency and no entry on that list: signed
  link, token, webhook secret, or public by design.
- **The audit trail is kept, not expired.** `AUDIT_RETENTION_DAYS` defaults to `0` – keep
  everything. Before 0.2 it defaulted to 90 days and swept silently, so a deployment older than
  three months had already lost the trail for its earliest operations.
- **Deployment secrets:** `SECRET_KEY`, `AUTH_SECRET_KEY` and `POSTGRES_PASSWORD` belong in
  environment configuration, never in the repo. Some integration secrets can also be stored
  in the database, so database backups need the same protection. Self-hosters **must set strong,
  stable `SECRET_KEY` and `AUTH_SECRET_KEY` values** (≥32 chars, e.g. `openssl rand -hex 32`) –
  rotating either invalidates every session.
- **Diagnostics have no upstream destination by default.** The former public telemetry
  DSN was retired; `backend/app/telemetry/dsn.py` now defaults to an empty string.
  A deployer can set `KP_TELEMETRY_DSN` to their own GlitchTip/Sentry ingest.
  `KP_TELEMETRY_ENABLED=0` disables forwarding regardless of that setting or admin consent –
  see [`PRIVACY.md`](PRIVACY.md).

## Known gaps

Stated deliberately, because a security policy that only lists strengths is not useful:

- External identity is **Microsoft Entra only**; there is no generic OIDC path.
- **The CSP allows inline scripts.** The frontend's Content-Security-Policy (built in
  [`frontend/lib/env.ts`](frontend/lib/env.ts)) uses `default-src 'self'` with per-resource-type
  source lists, but production `script-src` still requires `'unsafe-inline'` because Next.js
  hydrates the page through inline scripts; `'unsafe-eval'` is development-only. A nonce-based
  strict CSP is possible future hardening.
- CI blocks on Bandit, dependency advisories and the clean mypy package subset. The remaining
  mypy check is advisory – see [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## Out of scope

- Vulnerabilities in third-party dependencies – please report those to their maintainers
  (though we do want to hear if we are pinned to something vulnerable).
- Issues that only affect the public demo instance or a development environment.
- Social engineering.

## Data protection

KP Rück holds operational incident data and a personnel roster. **Self-hosters are the data
controllers** for their deployment:

- Each station runs its own instance and database. Review the external data flows in
  [`PRIVACY.md`](PRIVACY.md) when configuring online features and integrations. It also says
  what stays on your server, and for how long.
- Keep the secrets and the database/photo volume secure and backed up (see
  [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) §6).
- **Per-station data is not in this repo** – rosters, branding and credentials live outside it
  and must never be committed.
- **Online services and error reports are separate controls.** Address lookup uses swisstopo
  by default and online maps contact their selected tile provider. There is no licence check
  or usage beacon. The two channels for reporting problems to the maintainer are off or manual
  by default. [`PRIVACY.md`](PRIVACY.md) describes each data flow and how to disable it.
- If you process personal or operational data, follow your canton's data-protection (DSG)
  guidance.
