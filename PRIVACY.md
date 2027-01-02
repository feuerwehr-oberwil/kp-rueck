# Privacy

KP Rück stores incidents, roster, vehicles, materials and audit records on **your** server.
Online map and address services and integrations can receive data when those features are
used, as described below. There is no licence check or usage beacon.

The error-reporting sections describe the channels through which a station can *choose* to
send a report to the maintainer. Since **the maintainer's ingest server was retired, the app
has no upstream destination at all** — the DSN that used to point at it is now empty, and a
fresh install has nowhere to send anything even if every switch were on. The only way
something reaches the maintainer today is that a person exports it and attaches it to an
e-mail. You can verify that with `tcpdump`, and several of the tests in this repository exist
to prove it stays true. Disabling telemetry does not disable the separate online services
below.

Separately, and unrelated to any installation, the project's public website has a contact form.
That is a website, not the app — see [The project website](#the-project-website) at the end.

## What is stored on your server, and for how long

Of the records below, the app deletes nothing by age unless the line says so.

- **Audit trail – kept, not expired.** `AUDIT_RETENTION_DAYS` defaults to `0`: keep everything.
  With a number of days, a job deletes older entries, once a day by default. That job runs on
  the main server: a standby box follows its deletions through the mirror, and entries written
  on the box itself stay there. An entry holds the account (none for a device without a login),
  the time and what was done. An entry for a change can also hold the values that were entered:
  for a new Einsatz its text, its address and the Melder's name. Fields for phone numbers,
  e-mail addresses and passwords are masked. Entries for changes, logins and opened photos can
  also hold the **IP address** and **browser** (`User-Agent`) of the device. That includes crew
  phones on `/feld` and devices that came in through a share link.
- **Einsätze, reports and Verlauf – until the Ereignis is deleted.** An admin can delete an
  archived Ereignis, but not on the hosted board while a standby box leads it. Its Einsätze,
  their reports, its Verlauf, its attendance and its guests go with it, including the Melder's
  contact and the owner block of a Rapport. Archiving alone deletes none of these, but it
  narrows who reads them: editors and admins at once, crew phones and Reko links until 48 hours
  later. Viewer and check-in links keep their own 24 hours; the fixed check-in poster opens
  nothing once no real Ereignis is open. An Einsatz
  deleted on the board is hidden and can be restored: it stays until its Ereignis is deleted.
  The audit trail is not part of the Ereignis. Its entries stay with the values they hold, the
  Melder's name of a new Einsatz among them, and the entry for the deletion names the Ereignis
  and the titles of its Einsätze. Only `AUDIT_RETENTION_DAYS` removes them.
- **Photos – files in the photo volume.** Removing a photo from a report deletes its file,
  unless another report still uses it. If deleting the file fails, the app logs it and the
  file stays in the volume: the report no longer names it, so check the volume after such a
  log line. When two Einsätze are merged, the photos of a report
  that moves are copied to the card that stays, and the first card's copies can stay in the
  volume. Deleting an Ereignis does not delete the files of its photos: they stay in the volume
  until you remove them there.
  A photo the server has not confirmed yet also stays in the browser of the device that took it,
  with its file name, the Einsatz and the person's id: until it is sent or discarded. One nobody
  came back for goes after 90 days, the next time the app reads this storage on that device. The
  time is long because crew phones lose access 48 hours after the Ereignis is archived: what they
  have not sent stays on them, and goes out when the Ereignis is opened again. A Rapport or Reko
  report that was not sent stays in the browser until it is sent or its site data is deleted.
- **Roster, vehicles and material – until you delete the entry.** They belong to the station,
  not to an Ereignis. Deleting a person also deletes that person's attendance in every
  Ereignis. What the Verlauf and the audit trail recorded under a name stays there.
- **Divera answers – deleted 48 hours after the alarm reached KP Rück**, by the next run of an
  hourly job or the next poll, and when their Ereignis is archived. Like the audit cleanup,
  this job runs on the main server; a standby box follows its deletions through the mirror. See
  [Divera Rückmeldungen](#divera-rückmeldungen-anrückend) below.
- **Copies.** Backups keep what they copied until their rotation drops it (14 daily and 8
  weekly by default, [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) §6). A standby box holds a copy
  of the database (a few tables that describe the box itself are left out) and, when set up for
  it, of the photos. A photo it copied stays on the box after it is removed on the hosted board
  ([`docs/STANDBY.md`](docs/STANDBY.md)). Your hosting and proxy logs have their own retention.

- **Stations-PCs.** For each marked device the database keeps the name an admin gave it, the
  account, who marked it, and when it was marked and last used. Removing the mark deletes the
  row; the audit log keeps that it was marked and removed.

On the public demo a reset empties the database and the photos: at every start, and at midnight
(Swiss time) while it is in use. Between two resets the demo keeps what visitors enter. A boot
whose reset fails does not start, and the next start resets again. A midnight reset that fails
is logged and not retried: the demo then keeps the earlier data until the next reset.

## Online services and integrations

- **Address lookup:** the browser sends search text or selected coordinates to your backend.
  By default (`GEOCODING_PROVIDER=swisstopo`), the backend queries `api3.geo.admin.ch` for Swiss
  locations. With `nominatim`, it queries the self-hosted or permitted service you configure in
  `GEOCODING_NOMINATIM_URL`. That service receives the query or coordinates, the backend's public
  IP address and normal HTTP metadata. The backend does not forward browser cookies, login
  tokens or the device's IP address. Queries can reveal an incident location; do not include
  names, notes or other confidential text in address searches.
  **The address of an incoming alarm goes to that service too, without anybody typing it:** when an
  alarm (Divera, FireHub, `POST /api/alarms`) brings an address and no usable position, the backend
  looks the address up once to set the pin. Only the address is sent – not the title, the text or
  the alarm number. An address field that holds more than an address is sent as it is.
  Set `GEOCODING_PROVIDER=disabled` to turn off all of these lookups, the one for alarms included.
  Manual address text, coordinates and map placement remain available. This setting does not
  disable online map tiles or other integrations.
- **Address lookup retention:** successful responses and their query keys use a bounded
  five-minute memory cache per backend process. The lookup service does not store queries in
  the database; its shared request budget stores only the next permitted request time.
  The configured provider and your hosting or proxy logs have their own retention policies.
- **Training samples:** seeding uses bundled sample locations without contacting an address
  provider. Production startup does not add these sample locations to a station's database.
- **Online maps:** the selected tile provider receives tile coordinates and request metadata.
  Tile coordinates identify the area being viewed. Locally hosted offline tiles avoid these
  external map requests when used without an online layer.
- **swisstopo base map (the default style):** the browser loads the map from `vectortiles.geo.admin.ch` and the
  aerial photo from `wmts.geo.admin.ch`, with tile coordinates and request metadata as above.
- **Map layers from KP Front** (only with `KP_FRONT_LAYERS_URL` set): the backend reads the station's KP Front with a key and
  keeps a copy of the layers on its disk – for hydrants and pipes only after an admin switched them on,
  and only the geometry. Nothing about an Einsatz or a person goes to KP Front. While a flood layer is on,
  the backend asks the map service named in KP Front (the Kanton's) for picture tiles: that service sees
  tile coordinates and the backend's address, not the user's. Only signed-in users get these layers.
- **Surface-water layer:** off on every load. While somebody has «Oberflächenabfluss» switched on, the
  browser loads the federal map from `wmts.geo.admin.ch` (swisstopo), which receives tile coordinates
  and request metadata like an online map provider. KP Rück Offline does not offer it.
- **Weather layer:** unless `WEATHER_ENABLED=false`, the backend downloads MeteoSwiss's public
  radar files from `data.geo.admin.ch` every 5 minutes and the national warning feeds from
  `feeds.meteoalarm.org` and `www.alert.swiss` every 10 minutes. These are plain downloads of
  public files: they carry no station data, incident or coordinate – only the backend's public IP
  address and normal HTTP metadata. The station coordinates are used on the backend only, to pick
  the warnings that apply. Browsers load the radar images from your own backend, not from
  MeteoSwiss.
- **KP Front hand-over:** only when `KP_FRONT_ALARM_URL` and `KP_FRONT_ALARM_SECRET` are set,
  and only when an editor confirms «An KP Front übergeben» on one Einsatz. The backend then sends
  that Einsatz's place with coordinates, Meldung, Einsatzart, Priorität, the time it came in and
  its number to the configured KP Front. The caller's name and phone number fields, the notes and
  the crew are not sent – but the Meldung goes as written, so a name or number typed into it goes
  with it (the confirm shows the full text and says so). KP Front keeps what it receives under its own retention.
- **From KP Front:** when the station's KP Front is set up for it, each real Einsatz opened by hand there
  arrives here as an alarm: title, Alarmmeldung, address, coordinates, type, priority, alarm time and
  its id. KP Front sends no contact, phone number or notes, but the Alarmmeldung comes as written. It is
  kept like any other alarm.
- **Live link with KP Front:** only with `KP_FRONT_LINK` set, and never on a standby box. For a card that is
  connected to an Einsatz there, KP Rück sends until 30 days after both apps ended it and the Rapport is complete the card's number and its end, the
  names of the crew with the ids external systems gave them, the names of the vehicles, the contact with the phone number, the
  address, and the photos of sent Rekos and of the Rapport. It receives title, address, coordinates,
  alarm time and alarm ids of every real Einsatz in KP Front, and of a connected one the Einsatzleiter's name with the ids
  external systems gave that person, the arrival of the first vehicle, the Kurzbericht, the state of the Rapport and the end, everybody present by name with the same ids,
  the Kontaktperson with the phone number, the address and the photos. «Verbindung
  lösen» deletes the received state and photos. Title, address, coordinates and alarm time stay, so that the two can be joined
  again; an Einsatz deleted with its Ereignis takes everything along.
- **Heartbeat ping (optional):** with `HEALTHCHECK_PING_URL` set, the backend sends a GET
  request to that address about once a minute, so that a monitor you chose can alert when
  the pings stop. The request has no body, and the app adds no station data to it: the
  monitor sees the address you set, the IP address the request comes from, the time and
  normal HTTP metadata. Without the setting (the default) no request is made. The public demo
  sends no ping, even with the setting.
- **Configured integrations:** Microsoft sign-in, dispatch, tracking, synchronization and
  printing exchange the information needed for their functions with the configured systems.
  Their recipients and retention depend on the station's configuration.

### Divera Rückmeldungen («Anrückend»)

With Divera configured, the board shows who answered an alarm with «kommt».
That is personal data, so KP Rück keeps as little of it as the board needs:

- **Source:** the same `GET /alarms` answer the Divera poll already fetches. Nothing is sent to
  Divera, and no extra request is made for it.
- **Stored:** per alarm, in `divera_emergencies.responses_json`: the alarm time, the roster
  person ids with «kommt» or «kommt nicht», and how many answers per class came from members
  nobody on the roster is linked to. Nothing else. Each answer is reduced to yes/no when it is
  polled: answer times, status names, free-text notes, Divera member ids, who was alarmed and
  who opened the alarm are dropped. Answers that are neither («Rückruf erbeten») are dropped
  entirely.
- **Deleted:** 48 hours after the alarm reached KP Rück, and as soon as its Ereignis is archived
  (an hourly job, every poll, and the archive action itself). After that the answers are never
  stored again, even though Divera keeps listing the alarm.
- **Shown:** only to editors and admins – the people who check others in – and the viewer role
  gets a 403 from the endpoint and no block at all. Only on the Ereignis the alarm is attached
  to, and only for alarms of the last 6 hours. Answers from members not on the roster are a
  number only.
- **Never:** a Divera answer never checks anybody in, and the Divera access key never appears in
  an API answer or a log line.

The telemetry exclusions below apply to error reports sent to the maintainer. They are not
a claim that operational features never communicate with third parties.

## The short version

| | Problem melden | Automatische Fehlerberichte |
| --- | --- | --- |
| Who starts it | Anyone logged in, in **Einstellungen → Fehlerberichte** | The app, after a crash |
| Default | Always available | **Off** |
| Consent | Picking a route and sending it yourself | An admin switches it on |
| Can be disabled entirely | It never leaves on its own | Yes, `KP_TELEMETRY_ENABLED=0` |
| Content | The technical block, plus this server's sanitised crash traces since its last restart (the **Diagnose-Datei**, `GET /api/diag/export`) | A sanitised crash |
| Where it goes | Wherever the operator sends it — an e-mail, a GitHub issue — and nowhere else | **Nowhere**, unless a deployer set `KP_TELEMETRY_DSN` to an ingest of their own |

Both live in **Einstellungen → Fehlerberichte**.

The app used to have a **Senden** button that posted a report to the maintainer's ingest. It
went when the ingest did: a report queued for a destination that does not exist would sit in
your outbox forever while the card said «gesendet». The card now opens your mail client or a
GitHub issue form instead, and saves the Diagnose-Datei for you to attach — a human is the
transport.

## What is sent

Both channels send the same **context block** and nothing else besides it:

| Field | Example | Why |
| --- | --- | --- |
| `install` | `9f1c…` (random UUID) | So two reports from the same station are recognisably the same station |
| `app` | `kp-rueck` | Which of the two apps |
| `release` | `0.1.0` | The single most useful field in any bug report |
| `device` | `iPad Safari` | A rendering bug is usually a browser bug |
| `viewport` | `1024×768` | A layout bug is a viewport bug |
| `locale` | `de-CH` | Which message catalogue was active |
| `online` | `true` | Whether the client had a connection |

A background error report adds the exception type, a scrubbed message, a stack reduced to
function names and module basenames, and the route shape. The Diagnose-Datei carries those same
crash entries, and whatever the operator types goes in the mail or the issue, in their own
words, where they can read it before sending.

## What error-report telemetry excludes

Not "we try not to send" — these are constructed out of the payload and asserted by tests
(`backend/tests/test_telemetry_scrub.py`):

- **Incident data of any kind**: addresses, coordinates, incident IDs, Reko reports, danger
  flags, notes, photos, Divera payloads, WhatsApp message templates.
- **People**: roster names, functions, ranks, phone numbers, e-mail addresses, check-in state,
  user accounts, passwords.
- **Your instance**: hostname, station name, settings, database contents, file paths, usernames,
  environment variables, tokens, secrets, the Railway sync connection string.
- **Network identity**: no IP address is placed in the payload, and no `user` object exists for
  one to appear in later. See "The IP question" below — with no upstream left to contact, it is
  now a much shorter section than it used to be.
- **Screenshots and photos.** There is no code path that captures a screen, and the app carries
  no picture at all. If a photo helps, you attach it to your own mail or issue, where you can
  see exactly what you are attaching.

The payload is built by an **allow-list**: every field is named in
`backend/app/telemetry/scrub.py` and the caller's object is never forwarded, merged or spread.
A field nobody wrote a line of code for cannot leak. Free text is additionally scrubbed, because
the value is often *inside* the message — `TypeError … at Hauptstrasse 12` is a real shape.

`scrub.py` and the four modules around it are kept byte-identical to the copies in
[KP Front](https://github.com/feuerwehr-oberwil/kp-front): they are listed in
`shared/MANIFEST.json`, held to it by `backend/tests/test_shared_files.py`, and compared with
KP Front's copies by CI on every pull request in either repository. A rule tightened in one app and not the other would
mean one of them quietly leaks what the other strips.

## How to check, rather than trust

You do not have to take any of the above on faith:

1. **Your own log.** Every payload is written to your server's log in full, at `INFO`, *before*
   it is sent. Look for `telemetry: queuing … exact content follows`.
2. **Your own database.** The same payload stays verbatim in the `telemetry_outbox` table.
   `SELECT payload_json FROM telemetry_outbox;` is the whole story, before and after delivery.
3. **The settings page.** *Einstellungen → Fehlerberichte* shows the same rows, newest first, as
   formatted JSON.
4. **The Diagnose-Datei itself.** It is plain JSON, it is on your device, and it is the exact
   thing that would be attached — open it before you send it. The Fehlerberichte card also shows
   the technical block and the number of crash entries the file holds, before you decide.

## Where it goes

**Nowhere.** There is no maintainer-run ingest any more.

Until 2026 this app shipped with a public Sentry DSN pointing at `ingest.kp-front.ch`, a
GlitchTip instance run by the maintainer and shared with KP Front. That instance was retired —
it cost more to run than the handful of reports it received were worth, and every install that
had opted in belonged to the maintainer anyway. `KP_TELEMETRY_DSN` now defaults to the **empty
string**, which the forwarder reads as "off": an instance with a crash queued and consent
switched on still opens no connection, because it has no address to open one to.

What that leaves is a purely local arrangement. A crash is written to your log, held in a small
in-memory buffer on your server (`backend/app/telemetry/recent.py`, the last 50, cleared on
restart) and — if the background switch is on — kept verbatim in your `telemetry_outbox` table.
All three copies are yours. None of them moves on its own.

**If you want the machinery back, aim it at yourself.** Set `KP_TELEMETRY_DSN` to a GlitchTip or
Sentry you run and every part of this document applies again, with your server as the
destination. This is now the only supported configuration in which anything is transmitted
automatically at all.

**Retention:** the in-memory buffer holds the last 50 errors and is emptied by any restart.
Delivered rows in your own outbox are swept after 14 days (yours to change).

## Getting a bug report to the maintainer

Since nothing travels on its own, the route is deliberate and manual:

1. In the app, open **Einstellungen → Fehlerberichte** and describe what happened.
2. Read the technical block. It is shown in full, before you decide anything.
3. Pick a route — GitHub issue or e-mail — and click **Weiter**. The card saves the
   **Diagnose-Datei** (the sanitised crash traces from your server's buffer,
   `GET /api/diag/export`) and opens the route you picked. That file is the part that makes a
   report actionable; without it a bug report is a sentence.
4. Attach it to the [GitHub issue](https://github.com/feuerwehr-oberwil/kp-rueck/issues/new?template=bug_report.yml)
   or to the e-mail (`bastian.eichenberger@feuerwehr-oberwil.ch`) that just opened.

You can open the file first — it is JSON, and it is the same content the app showed you.

## Your choices

- **Send no error reports.** Leave automatic reporting off and do not hand a report over.
  This does not disable online maps, address lookup or configured integrations.
- **Enforce it centrally.** Set `KP_TELEMETRY_ENABLED=0` in your compose file. This outranks the
  settings page, so no later click can turn it on.
- **Point it at yourself.** Set `KP_TELEMETRY_DSN` to your own GlitchTip and the same machinery
  reports to *your* server. This is the only setting under which anything is transmitted
  automatically at all; leaving it empty is the default and means nothing is.
- **Unlink your history.** *Einstellungen → Fehlerberichte → Neue Kennung* mints a fresh install
  UUID. Reports we already hold keep the old one and can no longer be connected to anything you
  send after.
- **Ask for deletion.** Mail the install UUID to bastian.eichenberger@feuerwehr-oberwil.ch and everything under
  it is deleted. You do not have to explain why.

## The IP question

It no longer arises for telemetry: with no ingest to contact, this app makes no request to the
maintainer from which an address could be read. If you point `KP_TELEMETRY_DSN` at a server of
your own, your instance's address is visible to *your* server, the same way it is to any host
you make a request of.

The manual routes are ordinary ones with the ordinary consequences: an e-mail carries your mail
provider's headers, and a GitHub issue is public and tied to your GitHub account. Both are
visible to you before you press send, which is the point of doing it this way.

## The project website

`kp-rueck.ch` is the project's landing page. It is **not** part of the software and has nothing
to do with your installation: it is a handful of static files on GitHub Pages, and nothing on it
talks to any station's server.

The appearance control stores only your explicit light/dark choice in localStorage under
`kp-landing-theme`. It stays in your browser, applies across the site's language pages, and
is not sent with the contact form. Without a saved choice the page follows
your device appearance; blocked browser storage does not prevent switching themes.

It carries one contact form (name, e-mail, message). Submitting it sends those three fields to
**staticforms.dev**, which forwards them to the maintainer by e-mail. Static hosting cannot
accept a form post, so a third party does that step. The service therefore processes what you
type, plus the usual request metadata a web server sees (including your IP address); its own
terms and retention apply, and we have no agreement with it beyond an ordinary account.

Three things follow, and they are the point of this section:

- **Using the form is entirely optional.** `bastian.eichenberger@feuerwehr-oberwil.ch` reaches the same person
  without a third party in between. The form exists because a `mailto:` link does nothing on a
  duty phone with no mail client configured — not because we prefer it.
- **It is a website visitor's data, never a station's.** No incident data, roster, audit trail or
  anything from a running instance is involved. A deployed KP Rück never contacts this service.
- **Self-hosters are unaffected.** The landing page is not shipped in any of the published images
  and is not served by the app. If you host this software, none of the above applies to your
  deployment.

## Legal

Your fire service is the data controller for everything in its instance. Switching on background
error reports makes the maintainer a recipient of the (sanitised, non-personal) data described
above. That decision belongs to the organisation, which is why the switch is admin-only and
deliberately kept out of the generic settings API that editors can reach — and why nothing is
enabled by an upgrade.

Questions, or a deletion request: **bastian.eichenberger@feuerwehr-oberwil.ch**.
