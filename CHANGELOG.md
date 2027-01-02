# Changelog

All notable changes to KP Rück are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

**What the version number means for a deployment** – KP Rück is a self-hosted app, not a
library, so the number answers one question: *how much attention does this update need?*

| Bump | What it means for you |
| --- | --- |
| **MAJOR** | Operator action required – a breaking config change, a migration that can't be rolled back, a new mandatory env var, a Postgres major. Read the notes before updating. |
| **MINOR** | New features. Install the complete matching release and follow its upgrade notes; migrations run on boot. |
| **PATCH** | Fixes only. Review the deployment notes and keep a current backup. |

All four images (backend, frontend, tileserver, print-agent) are released **together** under one
version – a station runs the set, not a mix. Prod and the demo deploy continuously from `main`,
so every published image has already been carrying live operations at Feuerwehr Oberwil before
it was tagged.

**Why still 0.x?** Because exactly one fire station runs this in production, and a 1.0 claims
more than that. It becomes **1.0 when a second station is running it in the field** – not when
the feature list feels complete. Until then, read 0.x as *"not yet proven anywhere but
Oberwil"*, **not** as *"we may break things without warning"*: the table above holds, with one
exception. **Before 1.0, a MINOR can need operator action too;** its section then starts with
«Upgrade notes» that say so.

`0.1.0` is the initial published release; the running history before it is in the git log.

## [Unreleased]

### Upgrade notes

- **The Lagekarte has swisstopo's map.** A station that never chose a «Kartenstil» gets it by itself; a chosen
  style stays. To go back: Einstellungen › Allgemein › Kartenstil. Browsers then load from `vectortiles.geo.admin.ch`.
- New and optional: `KP_FRONT_LAYERS_URL` and `KP_FRONT_LAYERS_KEY`, with a read key that you set in KP Front (it needs
  the KP Front version with «Kartenebenen für KP Rück»). Set them on KP Rück Offline too. Read the data agreement with your utilities before
  you switch on «Leitungen und Hydranten». See [`docs/MAP-LAYERS.md`](docs/MAP-LAYERS.md).

### Added

- **Notizen of an Einsatz are short entries with time and author.** Key `E` on a selected card, or the note sign on
  the card, opens a small list: a line for free text and eight one-tap texts on the keys 1–8 («Kein Einsatz nötig»,
  «Rückruf folgt», …; the texts are a setting). A number key offers its text: Enter saves it, Tab puts it into the line so a reason can
  follow. After a picked text that settles the call the list offers «Einsatz abschliessen». The list stays open until the
  Notiz is saved; one that failed stands in the line with «Erneut senden» and «Verwerfen». The card shows the newest Notiz, the detail all of them. Each one is a line of the Verlauf: it stands
  in the Chronik and prints in the Einsatztagebuch and the Lageblatt. «Weitere Hinweise» of `/alarm`, a «Neue Meldung»
  of `/feld` and the Nachtrag of a merged Meldung are entries of their own. Phone and Feld link read them; share links
  show none. **Migration, runs on boot:** the text of the old field becomes the first entry of its Einsatz, marked
  «übernommen», and the column `incidents.internal_notes` goes. The way back restores that text; Notizen written
  since stay lines of the Verlauf. Update a standby notebook together with the server.
- **The Lagekarte shows KP Front's map**: swisstopo's base map, dark at night, and the aerial photo. «Ebenen» switches
  hydrants, water pipes, valves, sewers, manholes, gas and the Kanton's flood areas, read from your KP Front.
  All are off until somebody switches them on.
  The map names the date of the pipe data and every layer that is missing or still loading: streets and pins come first. Layers that are on print along.
- **Search an address and measure a distance on the Lagekarte.**
- **«1 Einsatz ausserhalb»** on the Lagekarte when Einsätze lie outside the visible map; a click shows all.
- **Another system of the station can read the closed Einsätze** with `GET /api/stats/incidents`: type, address and
  times, no names or notes, and no Übungen. Off until you set `INCIDENT_EXPORT_TOKEN`.
- **An Einsatz opened by hand in KP Front arrives here by itself**, like an alarm. Switched on in KP Front. A new
  address shows on the card as «Neue Adresse». If KP Front names the Divera alarm it belongs to, no second card appears.
- **A card and its Einsatz in KP Front follow each other.** The card shows who leads, «Vor Ort», the
  Kurzbericht and the state of the Rapport from KP Front, pale with its time when KP Front does not answer. KP Rück asks for no second
  Rapport and asks whether to close here too. It connects by itself only when that is certain, else the card asks
  «Gleicher Einsatz?». Off until `KP_FRONT_LINK` is set here and `KP_RUECK_LINK` in KP Front. Additive migration, runs on boot.
- **People, contact, address and photos follow between the two as well.** Somebody present in KP Front and free here joins
  the crew of the card; somebody who stands on another card is a question. People are matched by their Divera id, never by
  name. A contact says «aus KP Front», another address or a moved pin is a question, and photos from KP Front open on the card. Changed in both apps, the card asks which one counts.
- **A real alarm opens its Ereignis.** With no running Ereignis an alarm creates one and stands on its board;
  an open Ereignis takes no new alarms after 24 quiet hours. An Ereignis that an alarm opened and nobody touched
  for 24 hours goes to the archive by itself. Additive migration, runs on boot.
- **KP Rück starts on the board of the running call**, with a start panel at the right until «Später»: the name,
  who is here, who drives, and «Alle QR drucken» (check-in and alarm once, Feld once per vehicle; the codes on
  the screen when the printer is off). The checklist no longer opens by itself over a call.
- **«Neues Ereignis» takes fresh alarms along** from another Ereignis, as long as nobody has worked on them. The card moves with
  all that is on it and gets the next number there.
- **A check-in poster that always hangs.** An admin makes it under Einstellungen › Personal, prints it on A4 and
  replaces it there. Its QR code opens the check-in of the real Ereignis that is open. A person types their own name,
  which the phone remembers; the page shows no list. With two open Ereignisse the person chooses, with none it says
  so. Replacing the poster ends the old code at once.
- **A PC at the station can stay signed in for 90 days.** An admin marks the device once under Einstellungen ›
  Benutzer › «Stations-PCs», for one account without admin rights. The list shows every marked device, and
  «Abmelden und entfernen» signs it out at once. Additive migration, runs on boot.
- **A read-only account on a PC says so.** Instead of an empty wall, a page names the account and offers «Mit anderem
  Konto anmelden», which opens Microsoft's list of accounts. A wall screen goes on to the wall view after 20 seconds,
  and one that shows an Ereignis never gets the page. After «Abmelden» Microsoft asks for the account too.
- **The Appell is a page of its own, and every tap shows at once.** Each «Appell» button opens it; the navigation
  leads back to the board. A tap goes to the server as one request, and the row says «speichert …» until the answer
  is there. Without an answer the row says «nicht gespeichert» and nothing is sent again. A first tick counts from
  the Ereignisbeginn, a return from now.
- **Correct when somebody came and went.** The clock at the end of a row opens every stay of the person with «Von»
  and «Bis», also while the person is still there, and «Geht um» / «Kommt um». On a phone the time is a 24 h wheel,
  at the desk a typed field that reads HH:MM and sets the colon itself. There is no save button: «OK» or «Jetzt» is
  the change. A time after the Ereignisende is refused, and the hours in the report follow. Editors only.
- **One time for several people in the Appell.** «Mehrere» puts a box on every row; «Alle Anwesenden» and «Seit
  Beginn» tick a group at once. «Von setzen» or «Bis setzen» then gives everybody who is ticked one time, on their
  latest stay, and says before «OK» how many people get it and who is left out and why. It is one step for ↶.
  Editors only.
- **Two desks on one Appell overwrite nothing.** When somebody else changed the same person meanwhile, a time or a
  planned time, the change is not saved: the row shows their record and a message names the person.
- **Undo and redo in the Appell.** ↶ takes the last step back and ↷ brings it again, also with ⌘Z / Ctrl+Z, «Alle
  auschecken» included. A person who was changed meanwhile keeps their record and is named.
- **«Alle auschecken» is one step**, and on an ended Ereignis it stores the Ereignisende. **A guest is added and
  checked in in one step** (`POST /api/personnel/?check_in=true`).
- **An Ereignis can be renamed.** «Umbenennen» stands in its ⋯ menu on «Ereignisse», for running and archived ones;
  the other screens take the new name at once.
- **A Divera alarm that comes again with another address says so on its card.** The band «Neue Adresse» offers it:
  «Ändern» takes it and moves the map point, × keeps the old one. The Chronik notes who answered. An alarm without
  a card takes the new address at once. Additive migration, runs on boot.
- **Every picker also lists the people who are not checked in.** Mannschaft on an Einsatz or an Auftrag, the Fahrer of
  a vehicle, the Reko and the Reko handover show them in a group of their own, «Nicht eingecheckt», after the people
  who are here; each tile says «wird eingecheckt». Picking one assigns them and checks them in from that minute, and
  the toast says so: «… eingecheckt und zugewiesen». Releasing them later does not check them out. A Kennung shows
  beside the name when an absent person has the same name. The person bar still shows only who is checked in.

### Changed

- **The attendance routes take the record the screen showed.** `POST /api/personnel/check-in/{id}/in` and `…/out`
  accept an optional `expected` (the stays and both planned times). The new `PUT …/{id}/times` requires it and
  writes the stays and the plan together. When the stored record differs, the answer of these three routes is 409
  with the code `attendance_changed` and nothing is written. `PUT /api/personnel/check-in/event/{event_id}/times`
  takes several people in one request and does not refuse the whole request: it answers 200 with `written` (the
  people whose record was still as expected) and `skipped` (the ids of the others, left as they were). A call
  without `expected`, as the check-in link and `/feld` make it, works as before. A station has nothing to do: no
  data moves and there is no migration.
- **The Lagekarte moves only when it must.** A click on an Einsatz marks its pin; the map moves only when the pin is out
  of view.
- **One menu on the Lagekarte: «Ebenen».** It holds what «Ansicht» held as well: vehicles, Linien, Sperrungen,
  Aufträge, Wetter, labels and «Färben nach».
- **The Lagekarte starts quiet**: base map, vehicles, Sperrungen and the Einsätze with their labels. Everything else is off
  until somebody switches it on, and every device starts once with these defaults. Where somebody hid the Sperrungen,
  entering one shows them again, and «Ebenen» says how many there are.

### Fixed

- **A login lasts its full 7 days.** After 8 hours with KP Rück closed, or with the laptop asleep, the login form came
  although the login was still good.
- **A layer that is on and missing is always named**, also after a reload without KP Front's list, on the map and on
  paper.
- **A phone on its side reaches «Ebenen»**, «Messen» and «Alle Einsätze einpassen»: they stand in one row.

### Removed

- **`DELETE /api/personnel/check-in/{id}`** (clear a person's attendance). Nothing called it. To clear an attendance,
  write an empty list of stays with `PUT /api/personnel/check-in/{id}/times`.

## [0.10.0] – 2027-01-01

### Upgrade notes

**Read these before you update: some setups need a change first, or the new version does not start.** The database is
migrated on the first start; the way back is the backup you took before it. Plan a quiet hour, with no open Einsatz.
The steps of the update itself: with Docker Compose in [`docs/DEPLOYMENT.md` §4](docs/DEPLOYMENT.md#4-updating), on
Railway in [`docs/RAILWAY.md` §8](docs/RAILWAY.md#8-updating).

**Before the update**

1. **Let phones and tablets finish sending.** Ask the crews to send open Reko reports and Rapporte, and check on the
   board that they arrived. What was not sent stays on that phone at best: a Reko note is offered in a box above the
   form, a Rapport text may come back in its form, a photo does not.
2. **Take a backup of the database and the photos and check it.** Compose: `just backup`
   ([§6](docs/DEPLOYMENT.md#6-backups)), and keep a copy of `.env` and of the 0.9.0 folder. Railway: the photos are in no
   automatic backup, so save both before you deploy ([§9](docs/RAILWAY.md#9-backups)). Version 0.9.0 does not start on a
   migrated database.
3. **Check the length of three secrets:** `PRINT_AGENT_TOKEN`, `ALARM_WEBHOOK_SECRET` and `STANDBY_SYNC_TOKEN`. If one
   is set and shorter than 32 characters, the backend does not start. Make a new one with `openssl rand -hex 32` and
   change it at both ends at the same time (print agent, dispatch system, standby box). An empty one is fine.
   `DIVERA_POLL_MAX_ALARMS` below 1 also stops the start now: remove it (the default is 50) or set 1 or more.
4. **`MASTER_TOKEN` is gone.** Remove it from `.env` (or the Railway variables). A script that used it signs in with an
   account instead (`POST /api/auth/login`, [`docs/PRINT_AGENT.md`](docs/PRINT_AGENT.md) «Remote Configuration»). The
   value was as good as a password: do not use it anywhere else.
5. **Railway ↔ local sync is gone.** If you used it, set up its replacement, the standby box
   ([`docs/STANDBY.md`](docs/STANDBY.md)). Its history and the stored connection are deleted; your backup still has them. The
   standby box starts with an empty database, so first bring over by hand, or save as a backup, what exists only on the
   local box.
6. **Microsoft sign-in with guests:** a guest of your tenant can no longer sign in. If one must, put its object ID into
   `SSO_GUEST_ALLOWLIST` first. A guest who already has an account also needs an administrator to link it in the
   database; the e-mail alone is not enough ([`docs/SETUP.md`](docs/SETUP.md), «A guest is never linked»).
7. **Railway:** `LOCAL_AUTOLOGIN_USER` and `LOCAL_AUTOLOGIN_SECRET` stop the start there; remove them. Set
   `CLIENT_ADDRESS_SECRET` (`openssl rand -hex 32`) to the same value on the backend and the frontend
   ([`docs/RAILWAY.md` §5](docs/RAILWAY.md)).
8. **Scripts of your own:** the API routes under «Removed» below are gone, with what to call instead. A start command
   of your own with `python -m app.seed` becomes `python -m app.seeds`. Two calls changed: the automatic alarms of an
   Übung are switched with `PUT /api/training/events/{id}/autogen`, and a Reko photo is sent without `report_id`.
9. **Board without a password on the station's own machine:** the address must be `http://localhost:8081` or
   `http://127.0.0.1:8081` (or your `LOCAL_PORT`). Any other name gets no page; change the shortcut and `CORS_ORIGINS`.
10. **Several Reko reports for one Einsatz become one.** The newest sent report stays, or the newest draft if none was
    sent. The photos of the others move to it, except photos of a draft when a sent report stays. The texts of the
    others no longer show. Print or export such an Einsatz first if you need them.

**After the update**

1. **Load every open page again once:** boards, wall displays, and the phones at `/feld`. An open page of 0.9.0 takes only
   four of the six digits that a new Feld-Code has.
2. **Update the print agent to the same version** ([`docs/PRINT_AGENT.md`](docs/PRINT_AGENT.md) «Updating»).
   - Outside the container the thermal printer needs Python 3.11 or later. With an older one the agent starts, but
     every slip fails: change the start command first, as that page says. An agent in a `.venv` keeps its Python when
     `deploy.sh` updates it, so make that `.venv` new with Python 3.11 or later before.
   - A `kp-front` entry or the `KP_*` variables, skipped with a log line in 0.8.0 and 0.9.0, work again. If you do not
     print for KP Front, remove them: an incomplete entry stops the whole agent. If you do, it needs address, secret,
     printer and a working CUPS queue (`lp`, `lpstat`).
3. **Microsoft sign-in:** have every admin and editor sign in once soon. That ties the account to its Microsoft identity.
   New people see «Konto noch nicht freigegeben» until an administrator gives them a role (Einstellungen › Benutzer).
   Then add the optional claim `acct` to the ID token of your Entra app registration ([`docs/SETUP.md`](docs/SETUP.md))
   and, once a member has signed in with it, set `SSO_REQUIRE_ACCT_CLAIM=true`. Without it, a guest account that was
   created inside your own tenant counts as a member.
4. **Tell people who only watch:** a Betrachter login no longer sees archived Ereignisse, and crew phones and Reko links
   end 48 hours after an Ereignis is archived.
5. **Limits of your own for wrong Feld-Codes:** `FELD_CODE_MAX_FAILED_ATTEMPTS` and `FELD_CODE_FAILED_WINDOW_SECONDS`
   are no longer read. Put your number into `FELD_CODE_EVENT_FAILURES_PER_HOUR` (default 50, `0` = off); the window is
   always one hour.

**If you must go back:** restore the backup from step 2 and start 0.9.0 on it – Compose: the 0.9.0 files and images
([§4.1](docs/DEPLOYMENT.md#41-recovering-the-previous-release)); Railway: backend and frontend, both on 0.9.0
([§8](docs/RAILWAY.md#8-updating), «Going back with the backup»). What was written
after the backup is then lost.

### Added

- **A warning before the disk is full.** With `HEALTHCHECK_PING_URL` set, the monitor alerts once when less
  than 10 % of the disk with the photos is free, and once when it is good again. The ping also stops when the
  database is read-only. No migration ([docs](docs/DEPLOYMENT.md)).
- **Where the rain water gathers, as a map layer.** «Oberflächenabfluss» in the map's «Ansicht» shows the federal
  map (Gefährdungskarte Oberflächenabfluss, BAFU) for all of Switzerland and Liechtenstein, with the depth classes
  in the legend. Off by default. It knows no sewers, culverts or underpasses, and the legend says so. It needs
  internet, so KP Rück Offline does not offer it. No migration.
- **Three things the phone did not show.** An open Einsatz has a block «Feld» under the Meldung: the state of the
  Rapport and, unfolded, what the crew reported, read-only. The help has its search and a folded «Inhalt» with the
  chapters. «Appell» stands beside «Dienstzeiten» in the sheet «Personal», for those who may check people in.
  No migration.
- **An alarm that brings only an address gets its pin.** FireHub never sends coordinates, other senders sometimes
  leave them out. KP Rück now looks up the address and sets the pin a moment after the card is on the board – only
  when the address names exactly one place in the station's own town. The alarm never waits for it, and a point
  somebody set or an address somebody changed stays. The address goes to the address service (swisstopo by default)
  without anybody typing; `GEOCODING_PROVIDER=disabled` turns it off ([docs](docs/ALARM-INTEGRATIONS.md)). No migration.
- **A nightly encrypted backup outside the station's own machine.** The backend can copy the database and
  the photos into a SharePoint folder every night, encrypted so that only the holder of the private key can
  read them, and one command restores both into an empty target. Off by default: it needs the six
  `OFFSITE_BACKUP_*` settings. Two days without a success, or old backups that cannot be deleted, turn the
  monitor behind `HEALTHCHECK_PING_URL` red. No migration
  ([docs](docs/DEPLOYMENT.md#63-encrypted-off-site-backup-to-sharepoint)).

- **«Lagemeldung» in Kennzahlen.** Four lines with the Lage – Ereignis and time, Einsätze by status and
  priority, the oldest open «Hoch», people present and free – and a «Kopieren» button for a chat or to read
  aloud. In an Übung the text starts with «ÜBUNG».
- **A script updates the print agent on the station's machine.** `tools/print-agent/deploy.sh` builds
  the new version beside the old one, swaps them, and goes back by itself when it does not stay up or a
  connection got worse. For a 32-bit Raspberry Pi, `wheels-armv7.sh` builds the packages on a PC first, so the Pi
  compiles nothing ([docs](docs/PRINT_AGENT.md#updating)).
- **KP Front's version on the board, a correction, and the Übung rehearsal.**
  - The card's chip «an KP Front 02:30» turns amber with «· seither geändert» once the card
    differs from the version KP Front opened; its hover says to align the rest by radio.
  - When the address moved since, «An KP Front übergeben» opens «Korrektur an KP Front senden?»
    with the old and new place and pin. KP Front (kp-front #995) offers the new address to its
    crew while the Einsatz is open there, but never confirms it. So nothing claims success: the
    chip says «Korrektur gesendet, nicht bestätigt», amber, and points to the radio; the Verlauf
    and the Einsatztagebuch say the same with «alt → neu».
  - A first hand-over onto an Einsatz KP Front has already (the Divera alarm both apps got) says
    «gesendet, nicht bestätigt» the same way.
  - The amber chip is a button: it lists Einsatzort, Koordinaten and Meldung to read out, and «Per
    Funk abgeglichen» turns it grey with «✓ per Funk 02:41». A later change of the card makes it
    amber again; «Zurücknehmen» takes it back. Both are lines in the Verlauf. Automatic migration:
    `incidents.kp_front_radio_at` and `kp_front_radio_fingerprint`.
  - Automatic migration: `incidents.kp_front_handoff_sent` (the alarm KP Front opened) and
    `kp_front_handoff_unconfirmed` (what it got without confirming).
  - Every Übung offers the hand-over, also where KP Front is not set up: the confirm shows the
    list, the rehearsal text and «KP Front ist auf diesem System nicht eingerichtet – die Liste
    zeigt, was ginge.»; the send stays off. In the demo the Übung text replaces «Im Demo aus».

- **Somebody who went home while still assigned shows on the card.** An amber line under the
  crew says «Frei Daniel ausgecheckt 02:31 · Noch zugewiesen», with «Freigeben» for editors; the
  wall and the share link show only «1 ausgecheckt · noch zugewiesen». In the Appell, a click on
  a «gegangen» row checks the person in again and keeps the first stint («von – bis» in the row,
  as in KP Front); «Eintrag löschen» is a bin at the row end and takes the latest stint only. The
  board's assignments carry `not_present`, the attendance lists `earlier_stints` (additive).

- **A Hoch card scrolled out of its column shows in the column header.** Beside the count, a
  red «▲ 1» says how many Hoch cards sit above or below the visible part («1 Hoch weiter
  unten»); a click scrolls to the next one, rings it and opens it. Not on Rückfahrt and
  Abgeschlossen.
- **A reopen says what stayed elsewhere.** Reopening a card out of «Abgeschlossen» puts its crew back, except
  what went to another Einsatz or Auftrag meanwhile. A toast now names that: «Konsumstrasse 22 wieder offen –
  TLF bleibt bei Auftrag «Keller Süd» – nicht zurückgeholt.» with «Zum Auftrag» / «Zum Einsatz». The status
  and edit answers carry `kept_elsewhere` for it; the broadcast does not.

- **An archived Ereignis says so on every screen still open on it.** When another desk archives,
  the board shows a strip under the header at once: «Ereignis archiviert · Stand 04:12 – Meier
  Hans hat archiviert – hier kommt nichts Neues mehr dazu. Korrekturen bleiben möglich.» with
  «Aktuelles Ereignis wählen»; «Neuer Einsatz» is locked. The phone and the wall/share-link
  display show the first line (a share link never names who archived). New column
  `events.archived_by` (migration) and a live `event_update` push on archive and restore.
- **Die Übungs-Steuerung is a «Regie» now, made for the phone.** A Feld-Autopilot reports what
  the field would report – Reko vor Ort, Reko-Bericht, the drives, «Einsatz beendet», Rapporte –
  on its own, at the pace of Ruhig / Normal / Sturm. The trainer sees what comes next with a
  countdown and can run it now («Jetzt»), hold an incident («Halten»), or throw in a «Störung»
  (alarms and injects in one sheet). ⏸ freezes the whole drill, simulated drives and trickled
  check-ins included. An incident whose Trupp is signed in on `/feld` is a «Mitspieler»: the
  Autopilot leaves it to the real people. It runs on the server, so the drill keeps going when
  the trainer's phone locks. The GPS card and its speed slider are gone – drives live in each
  incident's sheet. No migration (state in the `training_regie.state` settings row).

- **Planned «kommt um» / «geht um» in the Appell.** Each row has a time chip («geht 22:00»,
  dashed «+ bis» while nothing is planned, amber within the hour); a person can give their own
  «bis …» on the check-in link and «Ich komme um …» / «Ich bin da bis …» on `/feld`. Every person
  picker shows «bis 22:00», a ticked person who leaves within 60 minutes gets an amber advice
  (never a block), and the bell rings 15 minutes before somebody's «geht um». Automatic
  migration (`event_attendance.planned_from` / `planned_until`).

- Editors can restore a deleted Einsatz from its entry in the Ereignis **Verlauf**, even after
  the undo message expires or the board reloads. Recovery preserves earlier shared assignments
  in either restore order and names any resource that has since been reassigned.

- **`/feld` is quicker to fill in.** The header says who is signed in, the Ereignis and its day,
  with «Neuer Schadenplatz» as one «+» on the right; the card underneath is the Schadenplatz
  (address, Einsatzart, title, Meldung), and the «KP: {status}» line is gone. Mannschaft,
  Fahrzeuge and Material are added with one «Hinzufügen» button: a sheet with search where a tap
  ticks, «Fertig (n)» adds, and a name not on the list is added as a guest. The Notiz field for
  guests is gone. The Feld API's assignments carry `event_started_at` (additive).
- **A standby box can mirror a hosted board and take over an Ereignis during an outage**
  (`docs/STANDBY.md`). The box sends its work to the hosted board whenever it answers – the moment the
  internet is back – and the hosted board shows it live under a band «Geführt auf KP Rück
  Offline», where new things (an Einsatz, Tagebuch lines, Feld reports, alarms) can still be
  added. Whoever carries on takes the lead: «Hier übernehmen» on the hosted board, «Dieses
  Ereignis offline übernehmen» on the box, as often as needed. What both changed while apart is
  merged field by field; where both changed the same field the leader's version stands and the
  other waits in a conflict list – keep it, take the other, or for text join both. Needs
  `STANDBY_SYNC_TOKEN` on the hosted backend and on the box. The `standby` compose profile uses
  `DEPLOYMENT_ROLE=standby`; `scripts/standby-follow.sh` keeps it on the hosted commit.

- **The print agent serves KP Front again.** KP Front brought its station print relay back (A4
  PDFs through CUPS, kp-front #524), so the KP Front half that 0.8.0 removed is back: the
  `kp-front` protocol, the `cups` output, the `KP_BASE_URL` / `KP_PRINT_AGENT_SECRET` /
  `KP_PRINTER` variables, and `cups-client` in the `kp-print-agent` image. One agent with a
  `backends` list serves both systems again; KP Rück's thermal slips print exactly as before.
  A bare-Pi install of the A4 path runs on Python 3.9 again (the thermal extra needs
  3.11).
- **The Alarmeingang is a panel over the board, not a page.** An inbox icon beside the bell
  counts the alarms of the last 24 hours that are on no board yet; it opens the Alarmeingang on
  the right, between header and footer, and the board behind stays usable – an attached alarm
  appears in «Eingegangen» while the panel is still open. Three sections: **Neu** («Anhängen» per
  row, «Alle anhängen»), **Heute zugewiesen** (since midnight, with the number of the Einsatz it
  became) and **Früher** (folded: earlier days and archived). Attaching one alarm checks for an
  open Einsatz at the same address or within 50 m and offers «Zusammenführen»; a card that is
  not merged – a bulk attach included – is flagged «Mögliches Duplikat», like an auto-attached
  one. Bookmarks of `/divera-pool` open the board with the Alarmeingang open. On the phone it is
  a bottom sheet under «Mehr».
- **One pin per address on the Lagekarte.** Several Einsätze at one address draw one pin with a
  count badge and one label («6 · 7 · 9 Bahnhofstrasse 1, Coop Center»); hovering or clicking
  lists them. Pins that overlap below street zoom become a count bubble – on the desktop too –
  and a click zooms in.
- **The Routenplanung on `/map` reads as a timeline**: the start on top with where it comes from
  (the Magazin from the settings or an «Ersatzstandort», after an optimisation the start it
  really used, e.g. a vehicle's GPS fix with its time), then the stops with the numbers of their
  pins, addresses wrapping instead of cut off. The rail is dragged wider or narrower by its left
  edge, remembered per device; a double-click restores the default.
- **`/feld` shows the Einsatz number and priority mark before the address.** The Feld API's
  assignments carry `number` and `priority` (additive).
- **«Appell» at the foot of the Personal sidebar**, beside «Dienstzeiten» – the roll call no
  longer hides behind the Checkliste and «Links & QR».
- **Setting «Fahrzeuge auf der Lagekarte»** (Einstellungen → GPS): after how many minutes a
  vehicle's last GPS report counts as old (default 10). Only then does its pill show the time.
- **«Hier» in «Neuer Einsatz» on a phone or touch device**: a locate button in the address field
  takes one GPS fix and fills the Einsatzort with the address and the pin («aus GPS · ±12 m»); a
  refusal or no fix is said under the field.
- **The phone Lagekarte brings the selected Einsatz into view with its card**, not only its pin.
- **A Reko person's Rekos have an order.** The map's Reko-Modus picks one Reko person from a
  dropdown and lists their open Rekos as a draggable order; the pins carry the number, a dotted
  line in the person's colour joins them, and `/feld` lists them in that order. Automatic
  migration (`incident_assignments.reko_position`, existing Rekos numbered by assignment time).
- **A person added on the spot belongs to that Ereignis only** (Appell, check-in link, Fahrer
  picker): they no longer land in the roster or in other Ereignisse; rapports still name them.
  On a standby box such a person travels back with their Ereignis. Automatic migration
  (`personnel.guest_event_id`).
- **«Funkdurchsage wiederholen»** in an Einsatz's context menu, from Disponiert on.
- Simulated Übung Reko reports carry an illustration that matches their wording (180 bundled
  images); a «Nein» report says 0 people and 0 hours.

### Changed

- **A failed load or send is one box with its button in it.** Reko report, Rapport, Chronik, messages, Appell,
  settings and the field page said what failed in one place and offered the retry in another, as «Erneut laden»,
  «Nochmals laden» or an underlined word. Now it is one short message with «Erneut versuchen» or «Erneut senden»
  inside. No migration.
- **The search keeps up with typing.** With many Einsätze on the board each letter shows at once, and the cards
  follow; on the phone's list too. No migration.
- **A change on another desk loads less.** An open board used to load everything again after each change; now it
  loads the part that changed. Cards, crew, vehicles and Aufträge still come together, and a board that lost its
  connection still loads everything. A changed station setting reaches the open boards at once. No migration.
- **A first Microsoft login sees nothing until an administrator allows it.** The account shows one page that
  says so; an administrator gives it a role under Einstellungen › Benutzer. Accounts that exist keep their role,
  and `SSO_EDITOR_ALLOWLIST` still makes its people editors at once. One migration.
- **Archived Ereignisse are for editors and administrators.** A Betrachter login sees running Ereignisse only – in
  lists, exports, prints, photos and live updates.
- **Crew phones and Reko links end 48 hours after archiving.** The phone says whom to call and what it has not sent
  yet; nothing is deleted. Opening the Ereignis again brings the access back. A photo that waits on a phone is now
  kept for 90 days instead of 14. Standby box: photos of archived Ereignisse now need `STANDBY_SYNC_TOKEN` on both
  sides ([docs](docs/STANDBY.md)).

- **Polish for wet hands, night and the wall.** Buttons on the phone are 44 px, also sideways; amber
  and green stay readable at night. The wall map is drawn larger (18 px labels at 1920 px, 24 px at
  2560 px); every pin keeps its Einsatz number, the address shows where it has room.
- **A failed load says so.** «Nicht geladen» with «Erneut laden» instead of an empty list, and
  «Server nicht erreichbar» instead of the login form.
- **A question before something is lost.** Deleting a photo, checking out a person who is still
  assigned, removing a «Danach», signing out with unsaved text. A released Reko offers «Rückgängig».
  Ctrl, Cmd and Alt combos stay with the browser: `Ctrl+Backspace` no longer deletes an Einsatz.
- **One word per thing**, on the screen and in the printed journal: frei / gebunden, disponiert,
  zuweisen, Anforderung, übermittelt. The notification says «Abholung geregelt», like the board.
- **«Verbindung verloren» stands in the page head.** The top row turns amber and says «Stand 09:55:12» with
  the button beside it, on every page, the wall and the phone (there with the status bar). It was a band
  above the page that pushed everything down when it came and up again when it went.

- **A failed load gives one message, not a pile.** Lists that fail with the same error share one toast, and
  none shows while the page itself says it, so «Erneut laden» on the phone board stays free.

- **The Regie says what the KP owes, and a broken-down vehicle stays down.** Without a field
  step, a Regie row and its sheet name the KP's move and how long it waits («KP: disponieren ·
  wartet 6:20», «KP: abschliessen» after a Reko «nicht relevant», «KP: Ersatz disponieren»).
  After «Fahrzeug fällt aus» the vehicle's chip on the card and in the sheet says «ausgefallen
  (Übung)», assigning it again in the same Übung is a 409 (`training_vehicle_down`), and the
  sheet's breakdown tile greys out by the menu's rule. A running Automatik with nobody checked
  in (or a check-in still trickling) says so beside the switch. The pickup inject is «Abholung
  nötig» / «Abholung disponiert» everywhere, and the help says what an Übung shares (simulated
  positions) and names the «heisse Phase». API: `RegieIncident.kp_move` / `kp_waiting_since`
  and `AssignmentResponse.down_in_exercise` (additive). No migration.
- **«Jetzt verschieben» of a vehicle takes its Fahrer along.** Moved from one Einsatz, the
  vehicle's Fahrer leaves the old crew with it, in the same transaction; the rest of the crew
  stays. The two-step path (an Auftrag, several holders, a closed source) still moves the
  vehicle alone. A Fahrer who led the old
  card hands the lead on there, as any moved person does. Before, the Fahrer stayed on the old
  crew while driving the vehicle on the new card – booked twice.
- **A vehicle that broke down near the address has not arrived.** In an Übung it stays parked where
  it broke down; within the GPS radius of the Einsatz that counted as «vor Ort» and asked to set the
  card «Im Einsatz».
- **Small things from the sign-off of 22.12.2026.** «Jetzt verschieben» of a vehicle names the Fahrer
  when they move along («TLF 1 mit Fahrer Muster Pia verlässt …»). The Regie says «KP: Im Einsatz
  setzen» once the field arrived on a card still Unterwegs. In the Appell on a phone the round mark
  sits on the middle of the name.
- **An alarm older than 24 hours is no longer auto-attached.** Divera keeps alarms open for
  days, and the poll put last week's alarm on tonight's Ereignis. Measured from the sender's own
  alarm time (`started_at`, Divera's `ts_create`); the alarm stays in the Alarmeingang for a
  manual attach. An alarm without a time attaches as before.
- **The crew and material picker says what it commits.** Its footer reads «Abbrechen» and «3 Änderungen
  übernehmen» (the ticks added and taken off); with no change, only «Schliessen». After a vehicle lands
  on an Einsatz or an Auftrag, a driver list that does not arrive says so, on the phone too – «Fahrer
  von TLF nicht geprüft» with «Fahrer prüfen», which looks again – instead of skipping the driver
  question silently.

- **An empty Übung says what comes next.** On an Übung board with no Einsatz, «Eingegangen» stays
  open and says that the Übungs-Steuerung injects the Einsätze, and how to enter one yourself. The
  setup checklist no longer opens by itself in an Übung. `/training` on a real Ereignis asks
  «Welche Übung?»: the open Übungen to switch to, «Neue Übung starten» (desk only; the new Übung
  opens the Übungs-Steuerung) and the way back to the board – instead of a red dead end.

- **Next.js 16** (from 15.5; security releases for 15 end on 31.01.2027). The frontend still
  builds and runs its dev server with webpack (`next build --webpack`, `next dev --webpack`):
  Turbopack, the 16 default, ignores the `?raw` rule that inlines the boot screen's snail, and
  every server render threw. No operator action.
- **The board's questions take the next step instead of asking.** Moving a card into «Reko»
  without a Reko person opens the Reko picker (the Reko people, then everybody else checked in);
  into «Reko abgeschlossen» without a report opens the Reko form. «Ressourcen fehlen» lists the
  assigned people (EL first), vehicles with «bleibt vor Ort | kehrt zurück», and material. Enter
  gives the main answer in every question; a question that cannot be undone keeps Abbrechen.
- **The board's Reko form saves every field at once** («Synchronisiert – hh:mm») and is filed
  the moment «Einsatz relevant?» is answered, wherever the card is – like a crew's report. A
  status move files nothing. There is no save button any more.
- **Three window sizes, one place.** Questions, pickers and short forms are 512 px, forms
  672 px, work surfaces fill the board; questions and forms open at the same height and grow
  downwards. A picker opened from a work surface is a step of it («← Zurück», Esc back).
- A vehicle already on another Einsatz: «Auf beiden führen» is the main answer; a vehicle that
  drives an Auftrag asks whether the Einsatz becomes a stop of it.

- **Wrong Feld-Codes are counted per phone and per address, and never change the code.** Five
  tries, then 1, 5, then 15 minutes of waiting, said on the phone; the count lives in the
  database (`feld_code_attempts`), so a restart gives nobody a fresh budget. The automatic
  rotation after 30 wrong codes against one Ereignis is gone – anybody with the poster could
  use it to lock every crew out. «Neuer Code» by hand stays.
- **The Appell is a bottom sheet on the phone**, each person on two lines – the full name, then
  since when, the Einsatz and where – instead of a centred dialog that cut every assigned name.
  «Alle abmelden» stays on the desktop.
- **Einsatz detail: «Status» is a select under the Merkmale**, in board column order and with
  the same questions as dragging the card, instead of the row of status buttons – the Kräfte now
  fit in the first view. Dragging cards is unchanged.
- **Material on an Auftrag counts as gebunden everywhere** – Material sidebar, its counter, the
  status wall and print – as personnel already did. The «frei» numbers drop where material
  rides on a route (e.g. 22 → 21). A wall opened by share link gets no Auftrag data and still
  shows such material as frei.
- **Board cards**: the card's buttons sit in the age row, so the address uses the full width
  (most addresses now fit one line at 1920 px). A column with less than about 96 px in view
  counts as hidden and gets its chip in the top bar.
- **Durations and counts read the same everywhere**: «2h 30'» instead of «2.5h», «seit Eingang
  45'», «Mannschaft · 3», «10 offen · 9 in Arbeit».
- **Lagekarte**: a label that would cover another moves to the free side; the incident list
  sorts Hoch → Mittel → Niedrig, then oldest first; every pin carries the priority mark and a
  status ring. Auftrag colours draw darker so the white stop numbers stay readable – stored
  colours too, at display time. «Reihenfolge optimieren» needs two stops with coordinates and
  says so.
- **Walls**: the search and the back arrow fade after 10 s without input and come back on the
  first mouse move or `S`. On `/display/board` a column head says «⏱ 2 ≥ 60'» (how many, since
  when) instead of a red dot, and chips wrap instead of ending in «…»; a column says what is
  below («+3 weiter ↓»). On `/display/status` the Reaktionszeiten start folded, so about ten
  Einsätze fit instead of three.
- **User menu**: «Anzeige» holds Kennzahlen and Display-Übersicht – the three walls are opened
  from `/display`; «Befehle & Kürzel» shows its keys on one line. The command palette reads
  «Befehl suchen oder zuweisen …» with the typing grammar on a line under the input.
- **Vehicles on the Lagekarte say their state**: online is a solid blue pill, offline a dashed
  grey one; vehicles in one place are one pill «6 Fahrzeuge | 4 offline». A pill that would cover
  an Einsatz or lie under the map's buttons and legend steps aside with a thin line to its real
  position, and labels keep clear of pills. The list on hover shows five vehicles, scrolls, and
  opens beside the map's buttons where the map has room, else on the pill's other side. On a
  phone a group's pill is short («6 Fz. | 4 off»), so it finds room beside the Magazin; its list
  keeps the full words. Lines to an Einsatz come from online vehicles only. While the «ohne
  Koordinaten» list is open, the legend folds.
- **The public demo shows vehicles** (`DEMO_MODE=true` without Traccar): fixed positions, the
  vehicles of open Einsätze at them, an Auftrag's at its current stop, the rest at the Magazin,
  some offline; an assignment moves
  its vehicle within 10 s. Only the map sees them – no GPS automation, no geofence.
- **Every side panel can be dragged wider or narrower** at its edge – Personal, Material and the
  Einsatz detail on the board, the right rail of `/map` (list, Reko-Modus and Routenplanung share
  one width), Benachrichtigungen and the Alarmeingang. Widths are remembered per device; a
  double-click restores the default.
- **Panels open the same way**: every side panel and bottom sheet slides in from its own edge
  in about a tenth of a second (instantly with reduced motion); bottom sheets come out from
  behind the footer. The Checkliste is a bottom sheet like the others, and it no longer opens
  itself over an open Alarmeingang.
- **Phone**: «Mannschaft zuweisen» is a bottom sheet.
- **Settings**: «Allgemein» is grouped (Station, Karte und Anzeige, Einsatzrapport); the
  station coordinates show and save six decimals.
- **Contrast and hit areas** across board, detail, map, dialogs, walls and `/feld`: text that
  missed WCAG AA and controls smaller than 24 px (44 px on a phone) were brought up to it.
- **The phone views the board; it no longer edits it.** On a phone the Einsatz sheet shows status,
  Meldung and Melder as text (the Melder as a tel: link), without tap-to-edit and without
  «WhatsApp-Nachricht kopieren»; Settings are read-only apart from «Dieses Gerät» and «Problem
  melden»; /events only switches the Ereignis (no new, archive, restore or delete); the
  Routenplanung has no «Route optimieren», reorder or stop changes; and the GPS release/arrival
  asks and «Abholung disponiert?» do not open. «Neuer Einsatz» (Übung included) and the Appell
  stay usable. The desktop is unchanged.
- **The phone feels like KP Front**: a tapped button, row, chip or card gets an instant ink wash
  (nothing moves), the board keeps its scale and fields stay at 16px on a phone. Public forms and
  help allow pinch zoom, and the map keeps its own gestures. The selected tab in the bottom nav has
  more air. «Mehr» → «Kennzahlen» opens again on the phone, as a bottom sheet.
- **«Sortieren» in the Einsätze funnel on the phone**: Status (default), Neueste zuerst or Längste
  Wartezeit, remembered per device.
- **Phone dialogs tidied after a sweep at 360/393 px**: the Personal sheet, Dienstzeiten, Links &
  QR, Fahrzeuge (a tap opens the Einsatz), the Einsatztagebuch field, «Alle Ereignisse», /check-in,
  the ⌘K palette and the Kennzahlen table no longer cut or spill text.

### Fixed

- **A link opens after the login.** A link to an Einsatz, a place on the map or a settings page used to end on
  the board when the session had ended. The page behind the link opens now, with password and with Microsoft.
  No migration.
- **Back on the phone closes what is open.** With an Einsatz or one of the sheets «Personal», «Meldungen» and
  «Mehr» open, the back gesture left the board. It closes the Einsatz or the sheet now; the search and the place
  in the list stay. The help names the right menus for the Alarmeingang on the phone, the audit export and the
  two map settings. No migration.
- **A very large board opens on a slow computer too.** With several hundred Einsätze it could stay on «Wird
  geladen …» for good. No migration.
- **On `/feld`, a report that did not arrive is said on the list too.** A crew that sent «Einsatz beendet» or a
  Meldung and went back to the list never saw that it had failed. Its row says so now, with «Erneut senden».
- **Typed text survives a reload on `/alarm` and `/feld`.** When the phone dropped the tab, a half-filled alarm,
  «Neuer Schadenplatz» or Meldung was gone. A changed correction asks before it closes.
- **An address, pin or priority that was not saved goes back on the card.** The board kept showing it, although
  no other board, printout or crew had it.
- **A Reko or a list of Sperrungen that did not load says so**, with a button to try again. The Reko showed
  «noch keiner» or an empty form that never saved, the Karte «Noch keine Sperrung».
- **Sending again after a lost answer no longer makes two.** A new Einsatz on the board, «Neuer Schadenplatz»
  on `/feld` and a message to a crew carry an id of their own, so the server knows the repeat. The message to
  Divera says that it may have arrived. Migration: one new column on two tables.
- **A second tap on the name on `/feld` no longer sends the phone back to the code.** The tapped row shows that
  it works. So do «Einchecken» and the rows of the check-in.
- **«Vor Ort» for a Gerät is not lost without a word** when an Einsatz is closed: a failed write names the Geräte
  and sends them again.
- **Settings that did not load say so, with a button.** Fahrzeuge, Material and Personal read «none configured»,
  and one switch of the Checkliste could overwrite the station's list.
- **A failed new Auftrag keeps its name; exports and a correction on `/alarm` end after a time limit.** The
  window for attaching an alarm says when the Ereignisse did not load.
- **An alarm with a wrong position still comes in.** Coordinates that are no WGS84 degrees (Swiss grid
  metres, for example) made KP Rück refuse the alarm, from Divera, FireHub and `POST /api/alarms`. It
  comes in now, and its card has no pin until somebody sets one. KP Front takes such an alarm too.
- **A broken character no longer keeps an alarm out.** A zero byte or half an emoji in the title, text or address
  made KP Rück refuse it. The character is dropped now, and the alarm comes in.
- **A broken character no longer stops a form.** One zero byte or half an emoji, from a paste for example, kept
  a whole Reko form, Rapport, message, Einsatz or Einsatztagebuch line from being saved. The character is
  dropped now, and the rest is saved. Settings, station data and imports still refuse it. No migration.
- **«Verschieben oder vormerken?» keeps the keyboard after a failed answer.** V, D and Enter did nothing
  then, and a key could reach the board under the question.
- **A photo that waits for the network survives a reload.** On the Reko link, on `/feld` and on the
  board, waiting photos were lost with the page, although the screen said that nothing gets lost.
  They stay on the device now and go to the KP by themselves when the same person opens the same
  Einsatz again. A device that cannot store photos says so. No migration.
- **A Reko note that an older version never sent shows again.** It stayed on the phone after an
  update, unseen. The Reko form now shows it in a box. «Übernehmen» puts it in the form and overwrites
  nothing; from then on it is saved like typed input. An answer that differs from the form stays in the
  box. «Verwerfen» deletes the note after a question. Nothing goes to the KP without a tap. After an update
  from v0.6.0 or earlier it needs a new Reko link to the same Einsatz. No migration.
- **A photo whose confirmation got lost arrives once.** The automatic retries stored it up to three times.
- **Every danger of the Reko is on the paper and in the message.** The Einsatzzettel left out
  «Brandgefahr» and the free text «Weitere Gefahren»; the free text was missing on `/feld`, in the
  Funkdurchsage and on the A4 print too. The Gefahren line on the Zettel wraps now; for that a
  station updates its print agent.
- **Everything on a slip starts at the left edge.** Address, «RAPPORT», QR code, code, reference, date
  and «ENDE» stood in the centre, the rest at the left. All slips look the same now: Einsatzzettel,
  board slip, QR slip, Abholliste and test print. The board slip has the state of a vehicle in
  brackets: «[ ] TLF (Belegt)». A station updates its print agent for this.
- **The WhatsApp text says when the Reko could not be read.** It looked complete without the Reko.
  Now the text itself and a message name the gap. The dialog after «Disponiert» copies the same text
  as the detail: it never had the Reko.
- **The first «Hoch» of a new Ereignis rings.** The board took the first card on an empty board for
  part of the first load.
- **Papers and exports list what an Auftrag holds.** Crew, vehicles and material of an Auftrag were
  missing at its stops on the board slip, in the Einsatztagebuch and in the audit Excel, and the slip
  called them free. The Lageblatt left them out at a stop that has resources of its own. The
  Einsatztagebuch marks them with the Auftrag; the audit Excel has one row for each, with the numbers
  of the stops. A change on an Auftrag now also makes the automatic paper print again.
- **Every paper names one Einsatzleiter per stop, the one of the board.** After «Wir übernehmen», a
  change of the Einsatzleiter on the Auftrag left the old one on the Zettel, the board slip, the
  Lageblatt and the Einsatzbericht, or marked both.
- **A board slip without «Einsätze» says that the list was left out.** It printed «Keine aktiven
  Einsätze.» while some were open. A station updates its print agent for this.
- **«Lageblatt Auto-Download» keeps its time on a busy board.** Each update of the Ereignis started
  the wait again, so it could stay out for hours.
- **Einstellungen › Warnungen shows and keeps the values of the station.** Without an Ereignis, or
  while the values still loaded, the card showed the built-in values, and one change wrote all of
  them over the station's. The card has no fields until the values are there, and a change sends
  only itself.
- **The last words of a Rapport are sent, or the form says that they are not.** Words typed while a
  save ran, or after «Rapport abschliessen», were lost when the form closed. `/feld` sends on
  closing too, not only every 30 s. A save that fails is said in the form, or in a message when the
  form is closed. «Abschliessen» waits for a save that is still on its way. A Rapport that is closed
  and opened again at once keeps its newest words, also while an older save is still on its way. At
  the KP, a Rapport whose text is deleted is empty for the others too; the old text came back.
- **A Rapport that did not load is never emptied.** `/feld` sent the empty form over the Rapport of
  the KP 30 s after a failed load.
- **A Rapport that comes back from the device is sent by itself.** It stood in the form as if the KP
  had it. Only what was changed on the device goes on top of the KP's version. Where both wrote in
  the same field, the KP's text stays and the form shows the one that is not in it, until somebody
  closes that note with ✕.
- **After «Trennen», the Restliste no longer shows a unit at the other card's address.** When a
  merge is undone, the material goes back to its own Einsatz, and the other card's «Vor Ort» answer
  no longer counts for it.
- **A Rapport saves when one of its materials left the station in the meantime**, on the board and
  on `/feld`. The answer stays, with the name of the material if the Rapport was saved before; if
  not, the row says «Unbekannt».
- **Users: a blank user name and the deletion of a used account are refused with the reason.** An
  account that the history names can be deactivated, but not deleted for good.
- **A save that lost against another one in the same moment is repeated by the server.** When two
  people saved at once, the database could cancel one of them (a deadlock); the operator got an
  error and had to save again. The server now repeats it once and logs it («cancelled by a database
  deadlock»). Uploads and the standby sync are left out.
- **A storm that runs longer than a day stays on the start screen.** An Ereignis is offered
  there when something happened in it in the last 24 hours, not only when it was opened in that
  time; an older one shows its date («eröffnet 20.12. 14:05»). With a storm warning in force KP
  Rück no longer offers a second Ereignis for a running storm.
- **«Angekommen» and the rest of an Auftrag count only once they are saved.** When the move
  from the card or the bell is refused, the question comes back; «weitere Stopps disponiert»
  shows after the save and counts only the saved stops.
- **A half-typed «Neuer Einsatz» survives a reload.** The draft is kept in the tab with every
  change and goes when the form is empty – an address emptied after a failed create no longer
  comes back with the Ereignis.
- **An alarm that gets its coordinates seconds later has a point on the map.** Divera's first
  version of an alarm can come without a place; KP Rück took only that one. When the same alarm
  comes again with coordinates – by webhook or in the next poll – a card without a point gets it.
  A point somebody set or moved is never changed, nor a card whose address was edited. When the
  repeat names another address, its point is not used: the card still shows the first address.
- **An Auftrag's unit left at the last stop is on the Restliste.** Material sent with an Auftrag
  was asked about at the last stop, but the answer «Vor Ort» was lost: the pump was missing from
  the Restliste, the printed Abholliste and the Magazin list on `/feld`. It stands there now with
  the last stop's address, and «Abgeholt» takes it off.
- **A card handed over to KP Front stays handed over when it is merged into another card.**
  The surviving card keeps the mark («an KP Front hh:mm»), so «An KP Front übergeben» on it
  sends nothing a second time. «Trennen» takes the mark back off the surviving card, unless
  another handed-over card is still merged into it.
- **A Divera alarm and a /feld «Zusammenführen» at the same place no longer block each other.**
  The attach flags the open card as «mögliches Duplikat» while the Meldung from the field is
  being merged into that card. Each waited for the other, and the database aborted one of the
  two writes. Now both go through.

- **«TLF 1 vor Ort» also for a vehicle on an Auftrag.** The bell and the Verlauf line came only for
  a vehicle on the Einsatz itself. It counts at the stop it is nearest to. And the roster sync no
  longer switches off somebody who is out with an Auftrag.

- **`/feld` names an Auftrag's vehicle where it named only the Einsatz's own.** «Von mir gemeldet»
  says «Disponiert · Pio», and a crew waiting for its Abholung reads which vehicle is coming, also
  when the KP put that vehicle on the Auftrag.

- **Hand-over to KP Front: the alarm time, the version KP Front has, the Übung.**
  - KP Front gets the alarm's own time (Divera `ts_create`, the generic intake's `started_at`, the
    earliest of merged alarms) instead of when the card was made; the confirm calls the row
    «Alarmierung». A card typed in here still sends its creation.
  - The card stores the version KP Front opened (migration: `incidents.kp_front_handoff_fingerprint`),
    and the preview says `sent`: `same`, `changed` (e.g. the address moved since) or `unknown`
    (KP Front kept an earlier version).
  - In an Übung the confirm says how to rehearse it: «Nur Übung · In KP Front ‹Übung› wählen. Ort
    und Meldung vorlesen. Ankunft und Rückfahrt per Funk abgleichen.»
  - A «Mittel» card reads «Mittel → Normal in KP Front». The alarm-intake guide now says what a
    relay to both apps sends: `priority` `HIGH`/`LOW`, no `type`.

- **One alarm rings once also when Divera's answer gets lost.** Without an answer, KP Rück sent the
  same alarm again after 15 seconds, up to three times, and each try could ring as a new alarm. Now
  it looks first if the alarm is there. If it is not, or the look fails, it sends again as before: a
  missing alarm is worse than a double one.
- **«Aufgebot senden» waits for a slow Divera, and never says «failed» when it does not know it.** The
  board gave up after 20 seconds without a word, and the button was ready again, while the server
  still sent the alarm. Who pressed again could alarm twice. Now the board waits until the server is
  done, one minute at the most (`ALARM_TIMEOUT_MS`). After 5 seconds the window says that it is still sending, and it can be
  closed. Without an answer it says that the alarm has maybe arrived, and to look in Divera first. The
  API answers this with the new code `alerting_no_answer` (502).
- **An alarm no longer waits for a Divera that does not list its alarms.** The look for an earlier
  alarm could take 48 seconds, and without an answer nothing was sent. Now it takes 5 seconds at the
  most, and then the alarm goes out.
- **KP Rück changes only its own alarm at Divera.** An alarm that is sent again updates the one from
  before. It took the newest alarm of Divera's list, without a look at the number. Now the number
  must be exactly the one of the Einsatz.
- **The Divera poll finds a missed alarm behind 50 known ones.** Each poll took the 50 newest
  open alarms and stopped, known or not: with more open alarms than that (a storm night), the
  oldest one a webhook missed never reached the pool. The cap now counts only the alarms a poll
  takes in. `DIVERA_POLL_MAX_ALARMS` keeps its name and default.

- **Archiving an Ereignis decides on what is there now.**
  - An archived Ereignis takes no new Einsatz or Auftrag: a desk that still shows the board gets
    «Das Ereignis ist archiviert – es kommt nichts Neues mehr dazu.» (409 `event_archived_no_new`).
    The same holds for a Meldung from `/feld`, the public alarm link and the Übungs-Generator.
    Corrections to what is there stay allowed.
  - The same 409 for a check-in, a Pendenz, a new Abholung, a restored and an unmerged card.
    They wait for an archive under way like a new card, so one sent in the same moment no longer
    slips past its check. A plain Verlauf line, a check-out and clearing an Abholung stay allowed.
    A crew whose Abholung is refused reads «Abholung nicht gemeldet» and asks by radio or phone,
    without an «Erneut senden» that fails the same way.
  - The archive dialog sends the check it showed (Restliste `revision`, new). Changed since – a
    new card, a late check-in, an open Pendenz – nothing is archived: the dialog shows the new
    check, «Seit der Prüfung geändert – bitte erneut prüfen.» (409 `event_archive_check_changed`).
  - The dialog names open Rapporte of closed cards, «2 Rapporte offen · 1 Entwurf», with
    «Rapporte prüfen» to the board's Rapporte. Like open Einsätze, they put the focus on
    «Abbrechen»: Enter does not archive.

- **The vehicle picker says a tap is the assignment.** Vehicles apply on the tap, crew and
  material on «Fertig» – the vehicle dialog now reads «… zugewiesen · Antippen gilt sofort» and
  closes with «Schliessen» instead of a «Fertig» that commits nothing. The keys 1–9 press the
  Nth tile of the list: with «Zu Fuss» first, «2» is the first vehicle (it was the second), and a
  closed module's items no longer count, and a disabled tile counts but does nothing. Progress bars tell a screen reader their value
  (Astra kp-rueck-18, kp-rueck-24).
- **Search finds an Einsatz by its number and by its Auftrag's resources; the Ereignis list shows
  more and says when it shows fewer.** On the board, the phone, the wall screens and a share link, «14» or «#14» finds
  Einsatz 14 (the whole number – «1» does not find it), and a stop of an Auftrag is found by the
  route's vehicles, people and devices («TLF»), not only by its name; a share link knows the
  route's name only. The Ereignis list (and its search) stopped at the 100 most recently active
  Ereignisse without a word: it shows the 500 most recent now, says «Liste und Suche umfassen die
  500 zuletzt aktiven von 640 Ereignissen.» when there are more, and `GET /api/events/` reports the
  real `total`.
- **Text fields: what the server holds, and no silent loss on reload.** After «Inzwischen
  geändert», the board shows the other writer's text at once, so «Diese Fassung übernehmen» shows
  it even when the board could not reload (it used to show the refused text). Closing or reloading
  the window now also asks while a text is still being saved or waits behind such a save, and
  when the texts not yet sent are too long to go out as the page closes – such a text used to be
  lost without a question.
- **«Jetzt verschieben» moves in one step.** A resource held by one Einsatz moves through the
  transfer: either it lands on the target or it stays where it was, with the reason
  («… nicht verschoben»). It used to be released first and said «verschoben» before the assign
  – a target closed in between left it on no card. Where it still takes two steps (several
  holders, an Auftrag, a Reko, a closed source), a failed assign now says «… freigegeben, aber
  nicht zugewiesen». A Fahrer gives up the role only once the move went through, and a move
  fulfils the target's «Danach» for that resource.
- **Reopening an Einsatz leaves what moved on to an Auftrag.** «Wieder öffnen» puts back only
  the resources that are not Jetzt anywhere else – an Auftrag counted too. A vehicle that went
  to an Auftrag after the close used to come back onto the reopened card as well: on two at once.
- **A member who leaves and comes back keeps the first stint's hours.** A second check-in to the
  same Ereignis overwrote the first arrival and kept the old departure, so 01–03 plus 04–05
  printed 01:00 in the Ereignis report. Each finished stint is kept now; the report lists one row
  per stint and rounds the Einsatzstunden once per person over all their stints. The returning
  row no longer carries the old departure. Automatic migration
  (`event_attendance.earlier_stints`, default empty).
- **Divera in the Verbindung menu says when the alarm poll is not getting through.** A refused
  access key (Divera answers 200 with `success: false`) counted as a good, empty poll, and one
  good poll ever kept the dot green – also after the loop had stopped. A refusal is a failed poll
  now; the menu shows «Abruf gestört · letzter Erfolg 02:11» after two failed polls or two missed
  intervals (judged on the server clock), and «Noch kein Abruf» until the first one. The log has
  one line when the poll starts failing – the HTTP status or error type, never Divera's message –
  and one when it recovers. `GET /api/divera/polling/status` adds `consecutive_failures`,
  `started` and `stale`.
- **«Fahrzeug fällt aus» in der Übung leaves the real vehicle ready.** The inject marked the
  shared vehicle row «Nicht einsatzbereit», and nothing cleared it: the real TLF stayed out of
  every real Ereignis after the drill. Now the Übung only raises «Übung · TLF fällt aus – Ersatz
  disponieren» and writes the fact on the Einsatz; the same vehicle does not break down twice on
  one assignment.
- **The Übung's Regie finishes a breakdown and drives every vehicle out.** A vehicle that breaks
  down in the Übung stays on the map where it broke down, instead of jumping back to its real
  tracker in the Magazin. Every vehicle on a card drives out on its own clock – a replacement or a
  reinforcement too, also while the first one still rolls or the card is already «Im Einsatz».
  Where no drive is simulated, «Fahrzeug vor Ort» files «Angekommen» only; moving the card to «Im
  Einsatz» is the KP's move, as after the GPS arrival. With the Autopilot on, about one closed
  Einsatz in five gets no Rapport, and the Regie shows «Rapport bleibt aus» on it.
- **An Übung that ends takes its simulation with it.** Archiving an Übung, or the Regie moving
  to another one, stops its simulated drives and its trickled check-in, ends the ⏸ and switches
  the Autopilot and the Automatik off. Before, the drives masked the real position of their
  vehicles for up to 30 minutes – after a ⏸ until the backend restarted – and both switches
  stayed «an».
- **A paused Übung no longer prompts on a real Einsatz.** A paused simulated position keeps the
  time of the ⏸, so GPS automation reads it as stale. A regular card sent «Unterwegs» with a
  vehicle that has a simulated drive stops every drive, as a real alarm already did.
- **«Fertig» in the crew and material picker no longer undoes the other desk.** The picker
  copied the ticks when it opened: whom another desk added meanwhile was released at «Fertig»,
  whom it released was assigned again. Now «Fertig» commits only this desk's own ticks, and skips
  those the board already shows.
- **The board loads once when it opens.** The page's own refresh joins the provider's first load
  instead of queueing a second one behind it; later opens refresh as before. The socket's first
  room join checks the sync version instead of loading; a rejoin after an outage reloads in full
  as before. The version now also sees who is linked to Divera and the Feld requests on the
  cards. A request to a collection route (`/api/personnel/`) no longer goes 308 → 307 through
  the proxy: Next keeps the trailing slash; a page address with one (`/map/`) still gets a 308
  to the one without. One board open on the local stack: 88 API responses → 46 (29 redirects →
  0, the board snapshot 2 → 1).
- **«An KP Front übergeben» makes no second Einsatz for an alarm KP Front already has.** A Divera
  alarm reaches both apps; the hand-over now names it (`upstream_source` + `upstream_id`, both or
  neither, in `docs/alarm-intake-conformance.json`), and KP Front answers with its Einsatz. A card
  typed in from a call names the one alarm merged into it. The confirm shows the alarm and says
  that KP Front may keep its own Einsatz. The intake here accepts the pair and ignores it.
- **The Ereignis PDF is the «Einsatztagebuch (PDF)»** – button, PDF title and file name
  (`einsatztagebuch-…pdf`). «Einsatzrapport» is KP Front's signed Rapport of one Einsatz.
- **A member who leaves and comes back keeps the first stint's hours.** A second check-in to the
  same Ereignis overwrote the first arrival and kept the old departure, so 01–03 plus 04–05
  printed 01:00 in the Ereignis report. Each finished stint is kept now; the report lists one row
  per stint and rounds the Einsatzstunden once per person over all their stints. The returning
  row no longer carries the old departure. Automatic migration
  (`event_attendance.earlier_stints`, default empty).
- **Storm night: what one operator sees, the next one sees too.**
  - With an Abschnitt filter on, a new Einsatz in «Eingegangen» without an Abschnitt shows under
    every filter until somebody sorts it; the pill says «Nord · +1 ohne Abschnitt».
  - Open Pendenzen: a count on the «Verlauf» button, a block «Offene Pendenzen» on page 1 of the
    Lageblatt, and a row «2 Pendenzen offen» with «Im Verlauf zeigen» in the archive dialog. New:
    `GET /api/events/{id}/journal/pendenzen`; the Restliste carries `open_pendenzen` (additive).
  - The Ereignis list no longer counts deleted and merged Einsätze («17 Einsätze» for a board
    with 10).
  - «Ressourcen übertragen» shows each target's Einsatz number and finds it by the number.
  - The Setup-Checkliste no longer opens by itself over a board that has an Einsatz: on a second
    device its message rows showed unticked. The footer's «Checkliste n/m» stays.
- **«Jetzt verschieben» moves in one step.** A resource held by one Einsatz moves through the
  transfer: either it lands on the target or it stays where it was, with the reason
  («… nicht verschoben»). It used to be released first and said «verschoben» before the assign
  – a target closed in between left it on no card. Where it still takes two steps (several
  holders, an Auftrag, a Reko, a closed source), a failed assign now says «… freigegeben, aber
  nicht zugewiesen». A Fahrer gives up the role only once the move went through, and a move
  fulfils the target's «Danach» for that resource.
- **Reopening an Einsatz leaves what moved on to an Auftrag.** «Wieder öffnen» puts back only
  the resources that are not Jetzt anywhere else – an Auftrag counted too. A vehicle that went
  to an Auftrag after the close used to come back onto the reopened card as well: on two at once.

- **The Übungs-Automatik does what its switch says.** It feeds the Übung it was switched on for
  (not simply the newest one), its «heisse Phase» counts from the switch-on instead of from when
  the Ereignis was created, and at the maximum it switches itself off – the page shows «aus» and
  why, instead of «an» while nothing comes. A check-in trickled over minutes can be stopped. The
  switch has its own endpoint now (`PUT /api/training/events/{id}/autogen`); the generic settings
  PATCH refuses `training_autogen_enabled`.

- **`just dev-stop` and `just dev-clean` no longer touch the production stack.** Both also ran
  `docker compose down` on `docker-compose.yml` – `dev-clean` with `-v`, which deletes the
  station's database and photos. They act on `docker-compose.dev.yml` only now, and that file
  pins its own compose project (`kp-rueck-dev`): in a clone named `kp-rueck` it used to share
  the production project, so even its own `down` removed the production containers. To stop
  the station, use `just down`. For developers: the dev volumes are now always
  `kp-rueck_postgres_dev_data` and `kp-rueck_tileserver-dev-data`, the names a clone called
  `kp-rueck` already used, so its dev database and tiles stay. A clone in a folder with another
  name used `<folder>_…` volumes: its next `just dev` starts on an empty database (re-seed or
  `just dev-sync`). Run `just dev-stop` once before the next `just dev`: it stops and removes
  the dev containers still filed under the old project, whose names would block the new ones.
- **Reko reports** autosave only edits to a successfully loaded report. If two tabs leave
  drafts for the same report, the phone offers each version with its time and changes.
  After a lost response, the next save carries the crew's latest edits. Older incident-wide
  drafts stay on the device and require manual attribution to a crew member.
- **Crew and equipment availability** includes Auftrag assignments and excludes deleted
  Einsätze. A stale board cannot promote a released Einsatzleiter. Retrying a release preserves
  the original departure time in the journal and PDF.
- **Shared wall displays** take the event name, exercise marker, cards and availability counts
  from the same snapshot. A temporary outage before the first load shows a retry message.
  After a successful load the wall keeps the last picture and shows its age. Expired links
  leave the operator's login intact.
- **The wall board fits its type to the open columns.** At 1440 px, «Talstrasse 11» and
  «Im Einsatz» each fit on one line with six columns open. Folding columns can make room
  for larger type.
- **Check-in kiosks** refresh the event roster using their check-in link, including changes
  made at other kiosks. A connection loss preserves the guest name an editor is typing, and
  submission resumes when the roster is current. Field forms support pinch zoom on phones.

- **On Railway, every browser shared one rate-limit and Feld-Code bucket.** The frontend's
  proxy reaches the backend through its public domain, and that edge rewrites X-Forwarded-For to
  «frontend, edge node», so the address the backend took was the same for every browser. With
  the new `CLIENT_ADDRESS_SECRET` (same value on both services) the proxy names the caller (from
  the `X-Real-IP` its own edge set) and the backend believes it only with the secret. `GET /api/diag/client-address` (admin) shows which address the backend takes.
  Compose stacks need nothing: their proxy reaches the backend directly.
- **«QR drucken» for Feld in the Setup-Checkliste printed a slip without the Feld-Code and the
  expiry**, so whoever scanned it reached a code prompt they could not answer. Both print buttons
  (Checkliste and «Links & QR») now build the slip the same way, and the Feld slip always carries
  the current code and the day the link stops working.
- **`scripts/standby-follow.sh` no longer updates a standby box it could not ask.** When the
  «does this box lead an Ereignis?» query failed or answered nothing, the script read that as «not
  leading» and updated and restarted the stack – possibly in the middle of an operation. It now
  goes on only on a clear «0»; otherwise it logs one line and tries again next round.
- **The standby sync no longer deletes an Einsatz for sharing a place with another one.** When
  the hosted board and the box each added a stop at the same place of one Auftrag, the sync took
  the hosted one for a duplicate and deleted it (with its Reko and Schadenplatz rows). Only a
  real copy is removed now; a stop at a taken place moves to the next free one, a second
  Einsatzleiter stays in the Mannschaft and is listed as a conflict, and anything else waits
  instead of being deleted.
- **A clash in a later takeover is listed again.** Its conflict entry used to be identified only
  by the clashing values, so the same clash in a later outage matched the old, decided entry and
  was dropped without a word.
- **An Ereignis a standby box leads can no longer be deleted on the hosted board.** The box
  kept working on it and synced into an Ereignis that was gone. The hosted board now answers
  «Dieses Ereignis wird gerade auf KP Rück Offline geführt …»; take it back with «Hier
  übernehmen» first.
- **The first Tagebuch entry on a standby box after a takeover failed** (`journal_entries_seq_key`):
  replication copies the hosted board's sequence numbers but not the sequence behind them, so the
  box handed out 1, 2, 3 … again. The box now numbers its own entries far above the hosted board.

- **A switched-off KP Front relay no longer stops the agent's KP Front worker.** With no
  `PRINT_AGENT_SECRET` set on the server, KP Front answers 403 «Druck-Relay deaktiviert»; the
  agent used to treat that like a wrong secret and stop that worker for good. It now logs a
  warning, backs off and prints as soon as the secret is set. A wrong secret still stops it.
- **A dialog with a long line stays inside its edge** («Ereignis archivieren?» ran past it).
- **Names on the status wall no longer fall apart letter by letter.** Beside a long
  destination («→ Bahnhofstrasse 1, Coop Center») a Personal or Material name could be squeezed
  to nothing and set one letter per line; now the destination moves to its own line.
  Section heads and long addresses on the status wall wrap instead of ending in «…».
- **The map no longer flickers while a panel beside it is resized.**
- **«Beenden» in a narrow Routenplanung rail** turns into a plain ✕ instead of wrapping.
- **Checkliste titles** wrap instead of being cut off beside their buttons.
- **Reverse geocoding found no address at all**, so /feld «Standort übernehmen» left the
  address empty: swisstopo's address layer labels a hit with its numeric id, and the address is
  now built from its street, number and postcode.
- **The Autopilot no longer plays the part of a Trupp on an Auftrag.** A Trupp assigned to the
  Auftrag (not to each stop) that works its stops from /feld now counts as Mitspieler there, as
  it does on /feld: the Autopilot leaves the stop alone, and checks again just before each step.
  «Jetzt» still runs it. The Regie sheet counts the Auftrag crew, so «Neuer Schadenplatz» is
  open to them instead of «Kein Trupp zugewiesen», and the simulated reports come from them.

### Security

- **Share links can be taken back.** A check-in, viewer or alarm link that reached the wrong
  people used to work until it expired (the alarm link: 30 days); the only stop was a new
  `SECRET_KEY`, which ends every link and Feld device at once. An editor can now revoke every link of one kind for
  one Ereignis: `POST /api/events/{id}/share-links/{checkin|viewer|alarm}/revoke`. The links
  stop at once and a newly generated one works. In the board's «Links & QR» sheet an editor
  does both with the circular arrow in the row of Check-in, Alarm erfassen or Wandanzeige
  («Link neu erzeugen»): it asks once, then the row shows the new link and QR code. Existing
  links keep working until they expire or are made new.
  Automatic migration (three counters on `events`).

- **Microsoft sign-in identifies an account by its Entra tenant ID and object ID, and refuses
  guests.** The login used to find the account by e-mail, a value that can change, and it gave
  every account in the tenant a viewer login – B2B guests and invited personal accounts too. Now
  the immutable `tid` + `oid` pair is stored on the account at its first Microsoft login. An
  account from before is linked once by its e-mail (compared without regard to case); for that
  one-time link, an e-mail that belongs to an account of another Microsoft identity is refused.
  A new member whose e-mail prefix is already a username gets a numbered username instead of a
  refusal. A guest or external account gets a 403 unless its
  object ID is in the new `SSO_GUEST_ALLOWLIST`. Members of the tenant sign in as before; a
  new one waits for an administrator (see «Changed»). Automatic migration (`users.microsoft_tid`,
  `users.microsoft_oid`).
- **Short machine secrets stop a production boot.** `STANDBY_SYNC_TOKEN`, `PRINT_AGENT_TOKEN` and
  `ALARM_WEBHOOK_SECRET` must be at least 32 characters when they are set (`openssl rand -hex 32`),
  the same rule as `SECRET_KEY`. Until now a short value only logged a warning. See the upgrade
  note.
- A test now reads every registered API route and fails for one that has neither a logged-in
  user nor an entry on an explicit list of open routes with its gate (71 today: signed links,
  tokens, webhook secret, public by design). A boot refused over a setting's length or
  strength no longer prints the value beside the message.
- **Dependency updates.** `next` 15.5.29 (GHSA-7qx7-33qx-rqx2, GHSA-f3mh-rxg3-f5g2 and one more
  advisory against ≤ 15.5.28). The print agent's ESC/POS extra needs **Pillow ≥ 13.0** (the open
  advisories against Pillow 12 are fixed only there) and Python 3.11+, and its image now installs
  exactly what the committed `tools/print-agent/uv.lock` pins. Backend: FastAPI 0.163, pydantic
  2.14, asyncpg 0.32, alembic 1.20 and patch updates.

- Standby conflict values, including resolved conflicts, require an editor. A viewer can see
  how many open conflicts remain.
- Removed the unused translation source watcher from the frontend's production dependency
  tree, eliminating its affected `picomatch` dependency (GHSA-fc5q-39xc-vjpf).

- **Passwordless local login is refused on Railway.** It is a compose-stack feature: the
  loopback-only listener and the header strip that make it safe are Caddy's, and a Railway
  backend is its own public origin with neither. Setting `LOCAL_AUTOLOGIN_USER` /
  `LOCAL_AUTOLOGIN_SECRET` there now stops the boot with that reason, instead of running a
  version where the shared secret alone stands between the internet and an editor session.
  Nothing changes for the compose stack, and nothing was ever enabled on Railway.

### Removed

- **`MASTER_TOKEN`, the static bearer token with full admin rights.** It belonged to no user, so
  the audit trail could not say who made a write with it, and nothing in the project used it.
  The variable is no longer read and the token no longer authenticates a request. A script that
  used it signs in with an editor or admin account instead (`POST /api/auth/login`, example in
  `docs/PRINT_AGENT.md` «Remote Configuration»).

- **`GET /api/vehicles/{id}/status`.** `GET /api/vehicles/status?event_id=` returns the whole
  fleet in one call, each vehicle with every Auftrag and Einsatz it serves (`deployments`,
  `kind` `auftrag` | `einsatz`). A script that called the old route gets a 404.

- **Six API endpoints nothing called**: `GET /api/events/{id}/stats` (the Kennzahlen are
  `/figures`, the Dienstzeiten `/personnel-activity`), `GET /api/events/{id}/special-functions/types`,
  `GET /api/audit/resource/{type}/{id}` (filter `GET /api/audit` instead),
  `GET /api/incidents/{id}/history` (the status changes are in `/timeline`),
  `POST /api/incidents/{id}/release-all` (completing an Einsatz still releases its crew), and
  `POST /api/admin/seed-training` (`python -m app.seeds.training` seeds the training templates). A script
  that called one of them gets a 404 or 405.

- **Nine more API endpoints:** `GET /api/divera/incidents/{id}/responses` (`/api/divera/events/{id}/responses`
  answers for the whole Ereignis), `GET /api/help/topics` and `POST /api/help/export-pdf` (no replacement: the help is a
  page of the app), and six of the Übung: `simulate/divera`, `simulate/reko/{id}`, `simulate/reko-arrived/{id}`,
  `simulate/field-complete/{id}`, `gps-sim/start` and `gps-sim/speed` (the Regie runs the Übung, `…/regie` and
  `…/regie/step/{id}`).

- **The Railway ↔ local sync** (Einstellungen › Synchronisation, `/api/sync/*`, the sync dot
  in the user menu). It needed a write login to the hosted database on the local box, never
  copied settings, and dropped Einsätze it could not place without saying so. A migration drops
  its history table `sync_log` and its four settings (`railway_database_url`, `sync_*`,
  `auto_sync_on_create`); a configured connection string is deleted with them. `DEPLOYMENT_ROLE=staging`
  now blocks outbound alerting only.

## [0.9.0] – 2026-10-30

### Added

- **«Kennung» for people who share a name** (Settings › Personal, Excel column `kennung`):
  a Jahrgang or Personal-Nr., shown on the board only where two people have the same name
  («Meier Alex · 1985»). A second person with the same name needs one; the Divera and roster
  syncs keep same-name pairs and the board flags them until somebody adds a Kennung.
- **Two operators typing in the same text field no longer overwrite each other silently.** If
  somebody else saved Meldung, Notizen, Kontakt … in the meantime, the field keeps your text
  and asks in amber: «Meinen Text speichern» or «Diese Fassung übernehmen», quoting the other
  text and who wrote it.
- **Search keyword «ohne fahrzeug»** on the board finds dispatched Einsätze without a vehicle.
- **Phone: checking someone out on the check-in kiosk can be undone** («Rückgängig» in the toast).
- **`TRUSTED_PROXIES`** in `.env`: behind a second proxy, set it to that proxy's address together
  with `TRUSTED_PROXY_COUNT=2` (docs/RUNNING-BOTH.md) – Caddy passes the real client on.
- **Passwordless local login for the machine the board runs on** (`LOCAL_AUTOLOGIN_USER` +
  `LOCAL_AUTOLOGIN_SECRET` in `.env`, both empty by default = off). The notebook in the command
  post opens `http://localhost:8081` straight into the board; LAN, VPN and phone clients still
  sign in normally. Compose publishes that second Caddy listener on `127.0.0.1` only – that bind
  is the trust boundary – and the public site strips the header it stamps on, so nobody off the
  machine can claim to be it. Named account, non-admin only (the boot refuses an admin), and in
  the audit log as a `login_success` row reading `{"method": "local_autologin"}`.
  [docs/DEPLOYMENT.md §10](docs/DEPLOYMENT.md#10-passwordless-local-login-the-stations-own-machine).
- **«Erstellen und nächsten erfassen» on «Neuer Einsatz»** (#214). The arrow beside «Einsatz
  erstellen» (or Ctrl/⌘ ↵) creates the card and leaves the dialog open and empty with the cursor
  in the Einsatzort, for a run of calls. Einsatzart, Telefonisch/Vom Feld and the Auftrag carry
  over. «Einsatz erstellen» itself is unchanged.
- **Arrow keys move the selection between cards** (#215). Enter or Space opens the selected
  card. Sideways keeps the row and skips empty and folded columns; Alt+← / Alt+→ stay the
  browser's back and forward.

### Upgrade notes

**Nothing is mandatory.** Both migrations run on boot like any other and each has a downgrade;
every new setting is optional with a working default.

- **Migrations** (in order): `e4b7c1d9a3f6` adds a nullable `seen_status` to
  `status_transitions` – the status a stale board still showed when it moved a card, so a
  conflict can be named instead of guessed; `bff3241e12af` adds a nullable `kennung` to
  `personnel`. Nothing is backfilled.
- **Caddy now publishes a second listener on `127.0.0.1:8081`**, whether or not the
  passwordless local login is configured, so the one machine that runs the stack can be given
  a password-free address later without a second update. If something on your host already owns
  that loopback port, `docker compose up -d` fails to bind: set `LOCAL_PORT` in `.env` to a free
  port. The port inside the container stays `8081`, and nothing else has to change. The bind
  address is deliberately `127.0.0.1` and must stay that way – see `DEPLOYMENT.md` §10.
- **New optional settings** (`.env.example` documents each): `LOCAL_AUTOLOGIN_USER`,
  `LOCAL_AUTOLOGIN_SECRET`, `LOCAL_PORT`. Leaving them untouched keeps the board exactly as it
  is today, with a login form on every address.

### Changed

- **The server refuses assignments the board already greys out**: archived or «nicht
  einsatzbereit» vehicles and material, anything onto an archived Ereignis, and personnel or
  vehicles onto a closed Einsatz (material may still go there). Standard-Aufträge skip such
  equipment. The board shows the server's reason.
- **Writes are never retried automatically.** A lost answer used to replay a POST, which could
  create a second Einsatz or send an alarm twice. Reads still retry.
- **`PATCH /api/incidents/{id}` no longer takes `?expected_updated_at=`** (nothing used it, and
  it did not hold under concurrency); the per-field `text_base` replaces it.
- **Address search looks near the station first** (sweep 2026-10): «Bahnhofstrasse 22» offers
  Therwil, Witterswil, Arlesheim instead of Naters VS; Enter with no suggestion highlighted keeps
  what you typed. The typed address no longer disappears on the next tap on the phone.
- **«Neuer Einsatz» starts empty after Ctrl ↵ and after «Abbrechen»**; the previous call's
  address no longer carries into the next one.
- **«Hierher verschieben» also releases the driver role**, and the sidebar shows where a driver is
  («Fahrer Mowa · 12 · Ringstrasse 11»).
- **One word for releasing: «freigeben»** (toast, chip, completion, gates).
- **Offline: one message.** While the «Verbindung verloren» banner shows, no red toast on top;
  elsewhere «Server nicht erreichbar – angezeigt wird der letzte Stand.»
- **Error messages from the server are German** (about 150 were English, e.g. «Event not found»).
- **Colour and contrast**: secondary text is brighter in dark mode, coloured text darker in light
  mode; red appears only for priority and danger; one focus outline everywhere; the map legend
  button reads «Legende»; Aufträge get colours the board doesn't use for status (blue, cyan,
  lime, indigo, brown, teal – stored routes keep theirs); bound people in the sidebar keep the
  where-line at full strength.
- **Phone**: the search finds the Meldung; Feld's button says «Neuer Schadenplatz» and the chain
  «Status an den KP»; the Hoch card matches the board's; «EL» instead of a star (also on `/feld`);
  a sent Reko names the address instead of an ID; a dead Reko link shows one calm card; the phone
  «Neuer Einsatz» asks before discarding typed text.
- **On the map, keys 1–5 pick the same vehicle as on the board**, and «An Auftrag verteilen» asks
  first and warns on a closed Einsatz, as on the board.
- **The Auftrag picker shows each stop's status in the board's words** (it read «BEENDET / RÜCKFAHRT»).
- **A status change records the status it really replaced.** When two operators move the same
  card seconds apart, the move from the board that was out of date is refused and «Gerade
  geändert» says who moved the card and when; «Trotzdem …» applies it, and the Verlauf marks it
  «war schon … (vor n s)». Migration: `status_transitions.seen_status` (automatic).
- **Without a chosen Ereignis, the start screen lists the Ereignisse opened in the last 24 h**;
  «Öffnen» (↵) goes into the most recently active one. Older ones are behind «Alle Ereignisse».
- **Columns out of view are named in the top bar** («Rückfahrt 2 ›», «‹ Eingegangen 5»,
  «Im Einsatz 2 · 1 Hoch ›»), not laid over the board; a click scrolls there, and a card can
  be dropped on a chip.
- **Dispatching without a vehicle or crew asks with a second press**: the first press names
  what is missing («Ja, ohne Fahrzeug disponieren»), the second dispatches. The vehicle row
  offers «Zu Fuss». «Trotzdem disponieren» is gone.
- **«Neuer Einsatz» and the Einsatz detail share one field order**, with the switches as one
  row of «Merkmale» chips at the end.
- **Wall display:** a denser card (bigger address and age, the whole Meldung), an Auftrag's crew
  printed once per column, and a font size that adjusts so every column fits. On a phone the
  board and status columns stand under one another.
- **Status colour only where crews are out:** Reko is violet and Im Einsatz fuchsia; the other
  five columns (and their dots on the wall and in the route stops) are grey. Niedrig is grey
  instead of green, so green means only «frei / verfügbar».
- **Amber means «schau hin» only:** the EL badge and «n gebunden» are neutral, and a bound
  person or material shows a hollow ring (frei stays green).
- **Feld: «Rapport abschliessen» asks only when Kurzbericht or Mannschaft is missing**, and each
  row in the question jumps to its section.
- **«Rückfahrt» replaces «Beendet» everywhere** (#215). The column, the status on every card,
  the phone filter, the wall display, the Feld status and the print all use one word for
  `returning`. The phone filter now has one row per status, in board order.
- **Some actions are admin-only now** (#217): Excel import «Ersetzen», Divera sync that removes
  stale people, permanently deleting an Ereignis, and the audit log. *An editor who used these
  needs an admin account or an admin to do it.* Dismissing a notification needs an editor. A
  viewer types the Feld-Code instead of being let through by their session, and `/display` is a
  quiet surface (no toasts, sidebar or command palette).
- **The current page in the top navigation looks current, not unavailable** (#215): it sits
  lifted in a track like a tab bar; an item you cannot open without an Ereignis stays faded.
- **Confirmation prompts put «Abbrechen» next to the action** (#215), and a prompt whose write
  failed stays open with its button live again instead of disappearing behind a red toast.
- **One verb for assigning: «zuweisen».** A request from the field now says «Mannschaft
  zuweisen» (it said «Personal zuteilen» and opened «Mannschaft zu Einsatz zuweisen»), and the
  Einsatztagebuch filter «Mittel» is now «Ressourcen», so it no longer reads like the priority.
- **`/feld` says «Stopps»** for the stops of an Auftrag (it said «Stops»).
- **The tile scripts read `TILES_NAME` from `.env`**, like compose and `just tiles-status`, so a
  station that renamed its tiles file no longer gets a download under the default name.
- **Icons redrawn by lucide 1.x** (#181). The GitHub report route shows a CircleDot icon,
  because lucide dropped brand icons.
- **Railway: no more `railway.json`.** Railway stops reading config-as-code files on
  2026-12-01, so the builder, start command, healthcheck, restart policy, replica count and app
  sleeping now live only in each service's settings. `backend/railway.json` and
  `frontend/railway.json` are gone. *If you run KP Rück on Railway, set the values in
  docs/RAILWAY.md §3.2/§3.3 (and staging's two differences, §8.2) on your services before your
  next deploy.* Compose is not affected.

### Fixed

- **Two people with the same name are two people on the board** – both appear in the crew,
  both count as assigned, releasing one releases that one (and the same for vehicles).
- **Equipment held by an Auftrag can no longer be archived or deleted**, and an assignment
  arriving while it is archived waits for the archive instead of slipping past it.
- **«Freigeben» only releases an assignment of the Einsatz it names** (a stale id was 204 and
  released somebody on another card).
- **Completing a stop while somebody reorders its Auftrag no longer deadlocks** – all writers
  take their row locks in one order.
- **A blank name or a bad sort order in an Excel import refuses the file** with the row and
  column, instead of being stored and breaking the roster for everyone; `0` is a valid order.
- **Invalid edits are a 422 with the field, not a 500** – updates follow the same rules as
  creating (lengths, coordinates in range and only as a pair, no null for required fields).
- **Expired print jobs can be read again** (they answered 500).
- **Closing the tab no longer lets an older save overtake a newer one.**
- **Shared wall displays include every incident**, including the 501st and later cards,
  and their Kennzahlen count the complete event.
- **Station-defined special functions can be removed** through the same API that assigns them.
- **Backup scheduling survives a failed run.** Photo restores extract before replacing the
  existing volume, so an extraction failure preserves the originals.
- **The high-priority pulse uses its intended dark-theme colours and size.** Its keyframes
  are valid top-level CSS rules.
- **A request that fails partway leaves nothing behind**, and the board is told only after a
  write is saved (before, earlier steps of a failed request stayed, and a 200 could precede the
  commit). The Excel «Ersetzen» import is one transaction.
- **Photo uploads from `/feld` in demo mode** no longer answer 500.
- **Reloading the Warnungen settings no longer resets the station's notification settings** to
  the defaults.
- **The weather radar shows frames again** (#213). MeteoSwiss renamed its radar files on
  13.10.2026 and every frame failed; the poller now takes the names from MeteoSwiss's own index.
- **The map no longer logs a CSP error on every load** (#212): the radar placeholder is a real
  image on the site instead of a broken `data:` URL.
- **A cold load of the board or the map no longer re-renders the whole page** (#211) – React
  error #418 on about one load in five in the production build.
- **A failed audit export says so** (#210) with a toast «Audit-Export fehlgeschlagen»; before,
  the button just went back and no file came.
- **Keyboard on the board** (#215): Enter on a button inside a card activates that button
  instead of opening the card, and the focus ring shows on Hoch cards too.
- **Rate limits, lockouts and the audit log see the real client** (#217): the frontend's
  `/backend-api` proxy passes `X-Forwarded-For` on instead of replacing it with its own address.
- **Screen readers name the per-user actions in Einstellungen** (#215): «Benutzer Meier
  bearbeiten» instead of five unnamed buttons per row.

### Security

- **PDF and Excel exports treat operational text as data.** Event names cannot load images
  through PDF markup; spreadsheet cells containing `=` prefixes remain literal strings.
- **Excel imports bound decompression and row counts**, stream cells, and reject XML entities.
- **New backup artifacts use private OS permissions.** Existing backups retain their prior
  permissions; review their access controls as described in `docs/DEPLOYMENT.md` §6.
- **Thermal print text cannot supply printer commands.** Control characters in alarm and
  report text are removed before ESC/POS output; printed Rückfahrt uses the board's wording.
- **Next.js 15.5.28** (GHSA-2464-fhr4-w9xw, critical: remote code execution in the image
  optimizer with SVGs; GHSA-p3m5-59mp-jv5r, high: denial of service via Server Actions) and
  **Pillow 13.0.0** (GHSA-78g4-xqwv-q3g8 and further heap overflows when opening an uploaded
  image; GHSA-g7cr-3p24-7wf7: heap overflow when saving a JPEG with a large ICC profile and a
  comment, which the photo thumbnails do).
- **Dependency advisories**: certifi 2026.10.19 (GHSA-6q48-6c7w-9gw2, #216), Mako 1.4.3
  (GHSA-5639-2j2p-m4mx, #207). A print job's detail (it carries the Feld link and code) needs an
  editor (#217).

## [0.8.0] – 2026-10-10

### Added

- **Einsatztagebuch on the board** (`J`, «Tagebuch» in the footer, the command palette, «Mehr»
  on the phone). One append-only log per Ereignis, like KP Front's Verlauf but simpler – no
  playback, no voice. The board writes its own rows as things happen (status changes,
  resources assigned and released, Meldungen from and to the field, Reko reports and the Reko
  arriving, Divera alarms, Einsatz created/deleted/restored/merged, and the field facts:
  arrived, done, pickup needed/done – set and taken back –, Rapport filed, a request from the
  field set *in Arbeit*, *erledigt* or reopened), in the same
  transaction, whichever path made the change. The bell is not a source: a notification is
  rebuilt and de-duplicated as the board sees fit, so a GPS «vehicle on scene» does not appear
  in the log. A one-line input takes what belongs to no card («Gemeindepräsident informiert»);
  `⇧J` (also «Tagebuch-Eintrag schreiben» in the palette) opens the log with the caret in that
  line, already linked to the selected card. A chain button at the front of the line links an
  Einsatz by number or address, without special syntax; `#14` and `#garten` remain shortcuts for
  number and address/type, the linked Einsatz sits in the line as a chip (⌫ in the empty line
  takes it off). Every row carries date and time. Nothing is edited or deleted: a wrong line is
  corrected by a new one, and the line says «korrigiert hh:mm» with the old wording a click
  away. Filters Alle / Manuell / Feld / Status / Mittel (one funnel on the phone). Viewers read,
  editors write.
- **The PDF's Einsatztagebuch reads the same log** – single source. It now also prints the
  Meldungen, the field facts and the manual lines; a corrected line prints its newest wording
  at its original time with «korrigiert hh:mm; ursprünglich: «…»». Lines of an Einsatz that was
  deleted or merged stay in the record and say so in the Einsatz column («(gelöscht)»,
  «(zusammengeführt in «…»)»).
- **Requests from the field are work items, not just notifications.** Every Meldung a crew sends
  on `/feld` – a chip, a typed sentence, an Abholung – now has a state: *offen* → *in Arbeit*
  (optional) → *erledigt*, with who and when. It sits on the incident card as a compact line
  («Material: Tauchpumpe Gr. ×2 — offen»), in the detail's Feld tab with *In Arbeit* /
  *Erledigt* / *Wieder öffnen*, and in a new «Vom Feld – offen» section at the top of the
  notification sidebar, which keeps it until somebody handles it. **Closing the notification no
  longer makes a request disappear**: it marks it «gesehen» (the crew reads «Vom KP gesehen»), and
  only *Erledigt* takes it off the card and the sidebar; *Erledigt* also closes the notification.
  The bell counts open requests; *Gesehen* on the request acknowledges it without handling it, and
  «Alle schliessen» leaves requests alone. Handling it in one place updates the others and the
  crew's phone («KP: in Arbeit», «erledigt · 14:32 · Name»); two operators acting on the same
  request at once get «inzwischen geändert» instead of overwriting each other, and «Nochmals
  senden» on a phone never creates a second request. Completing an incident closes its open
  Meldungen; Material, Verstärkung and Abholung stay open until somebody handles them.
- **«Material nötig» and «Verstärkung nötig» are structured.** On `/feld` they open a small
  picker – the material from the station's inventory (or typed), how many, a note – so the KP
  reads «Tauchpumpe Gr. ×2» instead of prose. On the board, *Material zuteilen* / *Personal
  zuteilen* opens the usual assignment dialog for that incident, searched for the item, and marks
  the request *in Arbeit*. The Abholung is the same work item as the amber chip: *Erledigt* in the
  sidebar and «Abholung disponiert» on the chip are one action. A request taken over the radio can
  be recorded from the board (`POST /api/incidents/{id}/field-requests`, «im KP erfasst»).
  Requests stay in the audit log and the incident's Verlauf exactly as Meldungen did.
- **Assign by typing: «14 tlf meier» in ⌘K.** Every Einsatz now has a small number, counted per
  Ereignis and shown before the address – on the board and wall cards, in the detail header, on
  the Lagekarte labels, in the Doppelbelegung prompt and wherever an Einsatz is named, and on the
  A4 status print (whose map pins now carry the same number). On the board the command palette
  reads what follows it – spaces only, no special characters, in any order (the Einsatz can also
  be named by its address or Einsatzart: `bachweg 3 tlf meier`, `bachw tlf`; two Einsätze on one
  street ask which, a house number alone stays an Einsatz number): `14 tlf meier` puts the TLF and
  Meier on Einsatz 14, `14 einsatz` / `14 dispo` move it, `14 hoch` sets the priority, `14` opens
  it, and `meier` or `tlf` alone shows where they are. Names match first name, last name or both,
  by their beginning, without caring about umlauts (`muller`, `mueller`); a name found only
  through a typo, or a first name and a surname of two different people, asks before anybody is
  assigned. Status words are German or French. A line under the input shows exactly what ↵ will
  do; words it does not know are greyed, and a word that fits two things (two Meier, «Hoch» the
  person and the priority) lists both instead of guessing. `⇥` completes the word being typed
  (`14 kell` → `14 Keller Marco`, `grenz` → `Grenzweg 1`; ⇥ again the next candidate, ⇧⇥ the
  previous one). Without a leading number ↵ stays with
  the ordinary commands («neu» is still «Neuer Einsatz»). ↵ goes through the same path as dragging
  – Doppelbelegung and driver questions, one at a time – and the receipt has «Rückgängig», which
  also puts back what a «Hierher verschieben» took off another Einsatz. The numbers are assigned
  by the database (migration `d9a4c2e7b1f3`, existing Einsätze numbered in creation order), so
  every way an Einsatz is created gets one, and a number is never reused within an Ereignis.
- **A second report about the same Schadenplatz is no longer a second card.** «Neuer Einsatz», the
  Alarmeingang's «Anhängen» and `/feld`'s «Neue Meldung» now ask, before a card is made, whether an
  open Einsatz of the same Ereignis stands within 50 m or at the same street and house number
  («Hauptstr. 6» and «Hauptstrasse 6, 4104 Oberwil» are one door). An amber line says
  «Möglicherweise dasselbe wie Hauptstrasse 6 · 40 m · vor 6'», with a small sketch of the two pins
  where there is room, and two answers: «Zusammenführen» appends the report – Meldung, Melder,
  Telefon, sender and its reference – to that card's Notizen as a Nachtrag and fills an empty
  Melder, «Trotzdem neu» puts the line away. Closed and deleted Einsätze and other Ereignisse never
  match. Automatic doors never merge on their own: an alarm from the webhook, the poller, the
  public `/alarm` form or a bulk attach becomes its card as before and is marked «Mögliches
  Duplikat von …» with «Zusammenführen» and «Kein Duplikat» right on the card. Every merge is
  undoable – «Rückgängig» on the toast, «Trennen» in the card's Verlauf – and audited on both
  cards; the merged report keeps its own (hidden) row, so its source and source reference stay
  answerable. Any OPEN card can be merged into another open one, and its work moves along: crew,
  vehicles, material (active and released), Reko reports with their photos (copied, never moved),
  the Schadenplatz-Rapport, the KP's messages to the crew and the Nachbarhilfe / Am Warten /
  Zu Fuss flags; «Trennen» moves them back, leaving anything changed by hand since as it is. A
  person or vehicle on both cards keeps ONE assignment (the surviving card's; the other comes
  back with «Trennen»); two Einsatzleiter – the surviving card's stays; two Rapporte are both
  kept, the event report prints the second under «Schadenplatz-Rapport von #7
  (zusammengeführt)». The surviving card takes the higher of the two priorities, and the merged
  card's status if that was further along (a status transition «Trennen» undoes); the merged card
  keeps its number while hidden. A card with work on it asks first and names what moves; the
  Einsatztagebuch writes «Übernommen von …», a Reko link sent for the merged card files into the
  one that stays, and Reaktionszeiten, Kennzahlen and «Tätigkeit ab/bis» count the place from its
  first report – the merge is not a dispatch. Closed Einsätze are never merged, on either side.
  A Meldung from `/feld` that was merged stays in the reporter's «Von mir gemeldet» as
  «Zusammengeführt in …».
  Migration `d2a9e6f41c83` adds two nullable columns to `incidents`; it runs on boot.
- **Requests from the field move with a merge.** Every
  request of the merged card («Material nötig», «Verstärkung», a message, an Abholung) moves to the card that stays, open or already handled, with its
  history (who asked, «gesehen», «in Arbeit», «erledigt»); its bell entries follow, the
  Einsatztagebuch says «Anfrage übernommen von …», the Verlauf of the card that stays shows the
  messages that came with them, and a crew that was on the merged card finds the card that
  stays on `/feld`. One Abholung per Einsatz: if both cards wait for a car, the one that stays
  keeps its Abholung open with both notes («2 Personen + 3 Personen beim Bach») and the other is
  answered by the merge; if only the merged card waited, the card that stays now does.
  «Trennen» moves everything back – a joint Abholung handled in the meantime stays handled for
  both.
- **«Anrückend»: who answered the Divera alarm, in the Appell and the Personen-Leiste.** The
  Divera poll already fetched every alarm's Rückmeldungen and threw them away. They are now kept
  as a plain yes/no and shown above the roll-call and at the top of the personnel sidebar: one
  line of counts («4 kommen · 2 kommen nicht»), then the names of everybody coming who has not
  checked in yet, with their Grad and one click to check them in – yes or no, nothing more: no
  answer times, no arrival estimate, no Divera status words, no notes. «Kommt nicht» is its own
  muted group marked with ✕ and the words – not red, and check-in is still offered in case
  somebody misclicked. A Divera answer never checks anybody in by itself. Answers from Divera
  members nobody on the roster is linked to are only counted; answers that are neither yes nor no
  («Rückruf erbeten») are ignored. Without Divera, or on an Ereignis with no recent Divera alarm,
  nothing changes on screen. Which of the Einheit's own statuses mean «kommt» / «kommt nicht» is
  read from their names; a station whose names are unusual sets `divera.response_classification`
  (see `docs/ALARM-INTEGRATIONS.md`). Only alarms of the last 6 hours count, the newer alarm wins
  per person, and anybody who already checked in on the Ereignis – or checked in and went home –
  stays out of the list. Editors and admins see it; the viewer role does not. Stored is only who
  said yes or no (no times, notes or Divera ids), deleted 48 hours after the alarm and when the
  Ereignis is archived (`PRIVACY.md`). No new Divera request per poll; the status names come from
  the Mannschaft sync's `/pull/all`, at most once every 6 h or when an answer uses a status not
  seen before. Migration: two nullable columns on `divera_emergencies`.
- **Kennzahlen: the Lage and the Reaktionszeiten on screen, not only in the PDF.** «Kennzahlen» in
  the user menu (key `Z`, also in the command palette and the phone's «Mehr») opens a window over
  the page – any page – with Meldungen, offen (per priority),
  in Arbeit and erledigt; the time from Eingang to **Disponiert**, **Vor Ort** and **Abschluss**
  as median and P90 per priority; the oldest «hoch» Meldung still waiting, with its age (a click
  opens it); and one bar per priority for Eingang → Disponiert. How the times are counted is
  behind an ⓘ beside «Reaktionszeiten». On a training Ereignis the same
  view is the **Übungsauswertung**; any past Ereignis has it under Ereignisse → ⋯ → Kennzahlen;
  and the status wall (`/display/status`, share link included) carries it as a foldable section
  above the Einsätze. The numbers come from the same computation as the PDF's Reaktionszeiten
  table (`services/reaction_times.py`), so the wall and the debrief cannot disagree. The figures
  have their own light route, `GET /events/{id}/figures` (incidents + transitions, nothing else),
  since the board and the wall reload them every 10 s.
- **Dienstzeiten: who is here, for how long, and how much they have done.** «Dienstzeiten» under
  the Personen-Leiste's counter, in the phone's Personal sheet and in the command palette opens an
  overview of everybody checked in, longest on duty first: since when, time on duty (counted from
  the check-in; amber from the station's «Personalermüdung» setting, 4 h by default, red from one
  and a half times that), the number of Einsätze worked in this Ereignis (an Auftrag counts once,
  a drag that was undone within two minutes not at all), «Eingesetzt» (time on an incident or
  Auftrag since check-in, overlaps once) and «Pause» (present but on nothing), and where they are
  now. Every column sorts by a click on its head (again for the other way round), and «Alle ·
  Frei · Im Einsatz» plus a name filter narrow it (on the phone: the search field and one funnel,
  which also holds the sort). `GET /events/{id}/personnel-activity` carries `assigned_minutes`.
  The person rows themselves stay as they were. A view, not a planner – nobody is scheduled or
  alerted from it.
- **Weather on the map: rain radar and official warnings.** A «Wetter» switch in «Ansicht» (on
  `/map` and the wall display `/display/map`) lays MeteoSwiss's precipitation radar over the map,
  under every marker and route, with a small panel bottom-left: ▶ plays the last hour in 5-minute
  steps, the scrubber picks a frame and says how old it is («vor 40 min»), plus opacity, the
  colour key and «Quelle: MeteoSchweiz». Official warnings for the station's location appear as a
  chip in the map's top-right corner whether the radar is on or not – MeteoSwiss warnings (via
  MeteoAlarm) and Alertswiss notices such as a cantonal fire ban. The chip names the warning in the
  source's own word and how long it holds; a tap shows the full text exactly as published, with
  region, validity and the source. Nothing ever waits on the weather: the backend fetches it on
  its own schedule, each source fails on its own, and data that has stopped updating is greyed
  out with its time («Veraltet – Stand 17:05») instead of passing for current. Uses the station
  coordinates from Settings → Allgemein. Needs outbound internet to `data.geo.admin.ch`,
  `feeds.meteoalarm.org` and `www.alert.swiss`; `WEATHER_ENABLED=false` turns it off (stations
  outside Switzerland, or without outbound access).
- **Roster snapshot: read the personnel list from a file the station publishes.** Set
  `ROSTER_SNAPSHOT_SOURCE` to an `https://` address (optional `ROSTER_SNAPSHOT_TOKEN`) or a path,
  and the backend polls that `roster-snapshot/1` file hourly. People are matched by the
  snapshot's key, then by any identity it lists (an existing Divera link is reused, never
  rewritten), then by a unique name; a failed fetch or an invalid file changes nothing; a run
  that would deactivate more than 20 % of the available people is held until an admin releases
  it (`… roster_snapshot_sync run --force`); nobody is deleted, and «deactivated» is
  unavailable plus a mark, so an operator's own «unavailable» is never undone. The last run
  shows under Einstellungen › Integrationen. Any tool can write the file –
  `scripts/roster_snapshot_from_csv.py` turns a spreadsheet into one and drops every column that
  is not part of the contract. The reading rules are byte-identical with KP Front's
  (docs/ROSTER-SNAPSHOT.md). *No action needed – without a source nothing is fetched and the
  Divera sync is unchanged.*
- **Station index: one address for all station data.** `STATION_INDEX_SOURCE` (+ optional
  `STATION_INDEX_TOKEN`) points at a station's `index.json`, which lists its data files by kind
  with checksums (`station-index/1`); the roster is read through it, and a file that does not
  match the index's sha256 is refused. `scripts/station_index_build.py` writes the index for a
  folder. `vehicles`, `groups` and `keywords` are reserved kinds – listed, reported as not read
  yet. KP Front reads the same index with byte-identical code (docs/ROSTER-SNAPSHOT.md §1a).
  *No action needed – see Upgrade notes.*
- **Archiving an Ereignis says what is still open – and can check everybody out.** The archive
  dialog lists what closing the Ereignis would cut off: Einsätze not yet at «Abschluss» (with
  «Auf dem Board zeigen»), open Abholungen, material still at a Schadenplatz and people still
  checked in. A ticked-by-default «automatisch abmelden» checks everybody out at the moment of
  archiving, so «Ereignisende» and the roster agree to the second. While something is open the
  button reads «Trotzdem archivieren»; if the list cannot be loaded, the plain confirmation is
  shown instead of blocking the archive.
- **«Rückgängig» after taking a resource off.** Releasing a person, vehicle, material, Auftrag
  stop or route resource shows «… gelöst · Rückgängig». The undo assigns it again through the
  normal path (availability, Auftrag, permissions, Doppelbelegung); if somebody has put the
  resource elsewhere in the meantime it stays there and the toast says where.
- **«Neue Version verfügbar» and one version label.** When the server runs a newer build than
  the open page, a quiet «Neue Version verfügbar · Neu laden» appears (checked every five minutes
  and when the tab comes back). Wall displays reload themselves once per new build, and only once
  the new build has answered twice, so they never loop. The version reads the same everywhere –
  «v‹Version› · ‹Commit› · ‹Datum›» under «Abmelden», in the help and in the problem report. The
  account block (name, login name, role) is one block in the desktop user menu and the phone's
  «Mehr» sheet, and every «Abmelden» asks once and lands on the login.
- **kp-rueck.ch in Rumantsch Grischun** (`/rm/`), from a translation by a native speaker; a note
  stays on the page until a Romansh-speaking firefighter has proofread it.

### Upgrade notes

**Nothing is mandatory.** Every new setting is optional with a working default, and the nine
migrations run on boot like any other; each has a downgrade.

- **Migrations** (in order): `b7c2e5a1d4f8` copies any remaining `personnel.divera_user_id` into
  `personnel_external_identities`, then drops the column (see Removed); `c4e8a2f61d97` adds the
  Feld-Code failure counter to `events`; `a1c7e4f09b32` and `f3b9d2c47e15` add nullable
  `subject_keys` and `params` columns to `notifications` (nothing backfilled – notifications from
  before the update keep their German sentence until they age out); `d9a4e7c21f05` creates
  `field_requests` and gives every **open Abholung** its work item; `d2a9e6f41c83` adds two
  nullable columns to `incidents` (duplicate / merged into); `d9a4c2e7b1f3` **numbers every
  existing Einsatz** per Ereignis in creation order (deleted ones included) and installs the
  database trigger that numbers new ones; `a9d3f1c7e2b5` adds two nullable columns to
  `divera_emergencies` for the «Anrückend» answers; `d5f1a7c3e9b2` creates `journal_entries`.
- After `d5f1a7c3e9b2` the **first boot fills the Einsatztagebuch** from what the database
  already holds (`services/journal_backfill.py`), so the PDF of an existing Ereignis keeps every
  line it printed. The backfill runs on every boot and only adds what is missing – it also picks
  up what an old instance wrote during a rolling update. Meldungen vom Feld whose audit rows were
  already swept by `AUDIT_RETENTION_DAYS` cannot be recovered; from now on the log is kept for as
  long as the Ereignis exists, independent of the audit retention.
- **The weather layer is on by default and makes outbound requests.** The backend fetches from
  `data.geo.admin.ch`, `feeds.meteoalarm.org` and `www.alert.swiss` from the first boot; set
  `WEATHER_ENABLED=false` outside Switzerland or where the backend must not reach the internet.
  The backend image is about 74 MB larger (numpy + h5py for the radar files).
- **New optional settings** (`.env.example` documents each): `ROSTER_SNAPSHOT_SOURCE`,
  `ROSTER_SNAPSHOT_TOKEN`, `ROSTER_SNAPSHOT_INTERVAL_MINUTES` (60),
  `ROSTER_SNAPSHOT_MAX_DEACTIVATE_PCT` (20) – blank source = off; `FELD_CODE_MAX_FAILED_ATTEMPTS`
  (30, 0 = off) and `FELD_CODE_FAILED_WINDOW_SECONDS` (3600); `SETUP_TOKEN_REQUIRED` (blank =
  automatic) and `SETUP_TOKEN` – only for a board nobody has claimed yet; on the print agent,
  `PRINT_TZ` (Europe/Zurich) and `PRINT_TZ_LABEL` («Ortszeit») – **a print agent outside
  Switzerland's time zone sets `PRINT_TZ`**, because the slip no longer follows the host clock.
- **Station index** (new, optional): nothing to do. `ROSTER_SNAPSHOT_SOURCE` keeps working; a
  station that wants the one-address setup publishes `index.json` (written by
  `scripts/station_index_build.py`) beside its roster file and sets `STATION_INDEX_SOURCE`.
- **`docker-compose.yml` pulls `postgres` and `caddy` from AWS ECR Public**
  (`public.ecr.aws/docker/library/postgres:16-alpine`, `…/caddy:2-alpine`) instead of Docker Hub
  – the same official images, without Docker Hub's anonymous pull limit. Nothing to migrate:
  `docker compose up -d` recreates the two containers once and the database stays on its
  volume. A box whose outbound traffic goes through an allowlist needs `public.ecr.aws` on it.
  The optional backup service still pulls `postgres:16-alpine` from Docker Hub.
- **`KP_TELEMETRY_DSN` now defaults to empty = off.** An install that had opted in to crash
  reports sent them to the maintainer's server, which is retired; to keep receiving reports,
  set it to a GlitchTip/Sentry you run.
- **«Material nötig» and «Verstärkung nötig» left the default `/feld` chips** – they are the
  structured requests now. A station that kept them in its own chip list does not see them
  twice.
- **Print agent:** update the backend first, then the agent. A config that still lists a
  `kp-front` backend, or old `KP_*` variables, keeps printing KP Rück's slips (see Removed).
- **Home-screen app on iOS:** to get the new icon and the full-screen fix, remove the app from
  the home screen and add it again, then log in once more.

### Changed

- **Footer sheets share one header.** Rapporte (and the new Tagebuch and Dienstzeiten) used a
  smaller title with an inline subtitle; every footer sheet now has the frame, title size and
  line underneath of Fahrzeuge, Aufträge, Links & QR and Drucken, and Drucken lost the only icon
  in a sheet title.
- **The bell speaks French too.** A notification used to be one German sentence composed on the
  server, which the board then took apart again with regular expressions to lay it out – so a
  French-speaking KP read German in the bell, the toasts and the Warnungen panel. Every
  notification now also carries the facts it is made of (place, person, minutes, column, …), and
  the board says them in the device's language: «Récupération nécessaire» / «Hauptstrasse 1 ·
  saisi au PC». What the crew typed and what a training inject says stay as written. German
  reads as before, with the board's own column names («Disponiert / Anfahrt») where the sentence
  used the printout's. The `/feld` phone's and the Reko form's error messages («Bitte den Code neu
  eingeben.», «Diese Einsatzstelle ist dir nicht zugeteilt.», an invalid Reko link, photo size and
  type) are in the crew's language as well, and the
  installed app announces the device's language (`fr-CH`) instead of always `de-CH`. Italian
  stays German until its translation is complete.
  *After the update:* notifications raised BEFORE it carry no facts, so they keep showing their
  German sentence, in every language, until they age out – an open one until it is dismissed or
  resolves itself, a dismissed one when it drops out of the bell's 24-hour history. Nothing is
  rewritten; new notifications are in the device's language from the first one on.
  Toasts and the bell also read in one order now – what, then where · who: «Verstärkung nötig» /
  «Hauptstrasse 1 · Meier Hans», with the source (Feld, Reko, …) as the icon,
  and a tap anywhere on the toast opens the Einsatz. API: `GET /api/notifications/` rows gain
  `params` (null on old rows); `/feld` error bodies gain a stable `code` beside the unchanged
  German `detail`.
- **One look with KP Front: a chosen thing is slate, not red.** Filter pills, toggles, switches,
  the current status in «Status ändern», chosen rows and the selected card used the fire-red of
  the «Hoch» priority, so a click made things look more urgent. «Chosen» is now a slate wash
  with a slate edge, the focus ring is slate, and the main button is ink; red is left for
  «Hoch», errors and destructive actions (a red outline, never a red fill). Phone cards lose
  their status tints – «Hoch» keeps its tint, border, dot and pulse exactly as before, and the
  board's coloured column lines stay, because they are the status key. The type is Sora (as on
  kp-rueck.ch and in KP Front) with one 12 px corner throughout; every field in a form has the
  same height and inset, toggle rows no longer jump when their note appears, disclosures slide
  open instead of popping, and the settings sidebar marks only the current section.
- **Phone forms work with the keyboard up.** A bottom sheet stands on the iOS keyboard and fills
  exactly the visible band, with its buttons above the keys – «Neuer Einsatz» on the phone is
  now such a sheet instead of a dialog whose button sat under the keyboard. Sheets close with a
  swipe down (the unsaved-changes question still asks), labels sit above their fields on every
  phone form, and lists end above the bottom bar instead of behind it. The phone's Einsatz list
  has one «Neuer Einsatz» action in a footer and one funnel filter with counts instead of a row
  of status chips. On the phone's Lagekarte, labels appear only from zoom 16 and never pile up,
  and «open this Einsatz» – from the map list, a marker, a toast or the bell – always opens the
  standard Einsatz sheet for the device.
- **Toasts: one quiet surface, staying as long as the text needs.** Every toast is the same
  neutral surface with the tone in its icon (only errors are tinted red); actions such as
  «Rückgängig» sit beside the text; a thin line shows how long it stays. The lifetime follows the
  length of the message (about 3 to 10 s, longer with an action) and the «Anzeigedauer» setting
  scales it. On the phone, toasts sit above the bottom bar, an open sheet and the keyboard.
- **One loading signal, always with words.** The app starts behind KP Front's firefighter snail,
  which arrives once per launch – also across the Microsoft sign-in – and stays until the session
  is decided and the page's first data is in (waiting for data at most 8 s), so «Kein Ereignis
  ausgewählt» or empty columns no longer flash. A start that hangs says «Start dauert länger als
  gewöhnlich» with «Neu starten» after 9 s. The old start screen's percentage, which crept up at
  random, is gone. Inside the app every wait shows the same small «shell trail» with what is being
  loaded; with reduced motion, dialogs fade instead of sliding and nothing spins.
- **«Gespeichert» means the server has it.** The Einsatz's text fields (Meldung, Kontakt,
  Telefon, Notizen and the Nachbarhilfe and Am-Warten notes) show «Wird gespeichert …» while a
  change is on its way and «Gespeichert – hh:mm» only once the server confirmed the newest text.
  A failed save keeps the typed text with the reason, «Erneut speichern» and «Text kopieren»; a
  reload or another device's change no longer overwrites it, and closing the panel over unsaved
  text asks first. The «stale» banner shows «Stand hh:mm:ss» and clears only after a successful
  load, not merely because the connection is back.
- **Forms say what is missing where it is missing.** «Einsatz erstellen», «Weiter» on `/alarm`
  and `/feld`, and the other main buttons no longer grey out: pressed too early, they show a red
  line under the field that is missing and put the cursor there; amber lines advise without
  blocking (a phone number with the wrong number of digits). Empty lists say why – «Keine
  Treffer für «xyz».» with «Suche leeren», a filter that hides everything with «Filter
  zurücksetzen», «Noch niemand eingecheckt.» with the check-in link – instead of the false «Alle
  Fahrzeuge sind bereits zugewiesen». Search fields have a full-size ✕, and on a small screen the
  assignment dialog folds its filter chips into one «Filtern» menu.
- **On a touch screen, a tap on a person or vehicle chip opens a menu.** The ✕ that removed a
  chip was invisible on a tablet but still live, so a tap could take somebody off an Einsatz.
  A tap now opens a small menu – «Details öffnen», «Als Einsatzleiter markieren» where that
  applies, and the red «Vom Einsatz entfernen» set apart. With a mouse nothing changes.
- **`/feld` on a phone that is logged in to KP Rück skips the Feld-Code.** Somebody signed in
  on the board is not who the code keeps out: with a valid session (any role) the poster link
  goes straight to the name picker. The link itself is still required, an expired link stays
  expired, and a wrong code stays wrong. `/feld`, `/check-in`, `/reko` and `/alarm` no longer
  zoom on a double-tap or when a field is focused.
- **The printed reports follow the 07.09. field test.** Einsatzrapport: «Ereignisbeginn /
  Ereignisende / PDF erstellt» on the cover, which now says «Einsatzrapport Gesamtereignis»;
  the station's name leads the footer; «Eingesetztes» and «Anwesendes Personal» side by side,
  with the Einsatzstunden (and the rounded figure, same rule as KP Front) once the Ereignis is
  closed; Fahrzeug- and Material-Übersicht with one row per assignment; coordinates in decimal
  degrees; URLs, e-mail addresses and the Melder's phone number as tappable links; «Quelle: KP»
  for cards made on the board. A new **Kommandant** setting (Einstellungen) is printed next to the
  signature line. Lageblatt: Reko findings in German sentences instead of raw keys, rows that grow
  with their content instead of overprinting the next one, full dates in every time cell, the
  station logo as letterhead, and «Wer» names the Offizier leading a Trupp again (Offiziere were
  sorted last).
- **The Einsatzzettel prints local time, labelled.** The thermal slip printed the time as the
  print agent's host saw it – UTC in a container – without saying so. It now prints station time
  («Ortszeit», Europe/Zurich unless `PRINT_TZ` says otherwise), marks a training, and ends with
  the job's `Ref:` and «--- ENDE ---».
- **Route suggestions say what they are.** The optimise menu is headed «Vorschlag nach
  Luftlinie · Planungshilfe», each start point (Magazin, vehicle GPS, first stop) shows where
  and how old it is before you pick it, and the built-in fallback says «Ersatzstandort». Running
  clocks read «1d 10h» from one day on, with the full duration in the tooltip.
- **A vehicle nobody drives is pointed out on Aufträge too.** Adding a vehicle without a driver
  to an Auftrag now asks for the driver like the board does; the Auftrag shows «Kein Fahrer ·
  Fahrer wählen», and Disponiert, the WhatsApp text and the A4 print say «ohne Fahrer». Nothing
  is blocked.
- **A problem report leaves by GitHub or e-mail, and nothing is sent automatically.** The
  maintainer's report server was retired in September, so «Einstellungen › Fehlerberichte» no
  longer pretends to send: it asks which way the report should go – a prefilled GitHub issue form
  or an e-mail – saves a «Diagnose-Datei» with the last sanitised errors to attach, and opens the
  route. The backend keeps the last 50 crashes in memory for that file (`GET /api/diag/export`,
  any logged-in user); nothing leaves the deployment unless you point `KP_TELEMETRY_DSN` at a
  GlitchTip/Sentry of your own.
- **German wording follows the station's.** The last visible «Event», «Walk-in», «Squad» and
  «Training» are «Ereignis», «Laufkundschaft», «Trupp» and «Übung», and the help explains the
  difference between «Beendet/Rückfahrt» and «Abgeschlossen». The transfer confirmation names
  both Einsätze and how much moves with it.
- **KP Rück has a real home-screen icon and can be installed.** «Zum Home-Bildschirm» on an
  iPhone showed a screenshot of the page: the icon was an SVG, which iOS does not accept there,
  and there was no web manifest, so Android offered no app at all. There is now a PNG set (180 for
  iOS, 192 and 512 for Android, a maskable 512 that survives Android's round crop) and a manifest
  named «KP Rück» that opens full-screen. The mark is the sibling of KP Front's map and pin – same
  ink tile, same red, same illustration style: the magnet board on its easel, one card red because
  something is running. No lettering in the icon; the phone prints the name under it. The login
  shows the same mark (it had a generic flame), and so do kp-rueck.ch's header and favicon.
  Favicon, login mark, home-screen icon, manifest icons and the site's mark are drawn in one place
  (`scripts/build-icons.mjs`, with its own small cut for 16 px tabs), and a test fails if they
  drift apart. Opened from the home screen the app runs without the address bar and, on iOS, with
  its own storage: log in once more after adding it. The installed app has a solid strip under
  the status bar in the app's own colour scheme, and no longer the soft blur iOS 26 lays over the
  top of a home-screen web app. A phone that added the app before keeps the old icon until it is
  removed and added again (iOS caches it).
- **Files shared with KP Front are checked from both sides.** Five CI jobs compared five sets of
  files with KP Front's `main`, and only from this side: telemetry, alarm keywords, roster
  contract, alarm intake and snail. One job, «Shared files match KP Front», now does all of it.
  It reads `shared/MANIFEST.json`, which lists every shared file with its owner and sha256 and
  replaces the hash literals in the tests. It runs the stdlib `scripts/check_shared.py`. KP Front
  runs the same job against this repository. Each side compares against the other's branch
  of the same name, else its `main`, so a paired change is green in both PRs at once.
  `scripts/check-snail-drift.mjs` is gone, and `shared/README.md` says how to change a shared
  file. *No action needed.*
- **Under the hood: the three biggest frontend files are split up, and CI no longer trips over
  Docker Hub.** `lib/api-client.ts` (2,875 lines), the board's operations context (2,632) and the
  board page (2,807) were taken apart test-first and without changing behaviour – method bodies
  moved verbatim – into one client class per resource, a sync hook with action factories, and
  one hook per cluster of board actions; every import and the API contract test stay as they
  were. The «Visual» check – screenshot regression tests on nine frozen states – is required on
  `main` since 2026-10-10. The gate got faster (cheap bcrypt in tests, the E2E smoke in parallel,
  coverage floor 87), `just fat-perf` plays a large, long Ereignis in from real user actions, and
  the nightly E2E suite matches the app again. CI pulls Postgres and its service images from AWS
  ECR Public and the image builds resolve Docker Hub through `mirror.gcr.io`, because Docker
  Hub's anonymous pull limit failed jobs at random; the production compose file follows (see
  Upgrade notes). Three tests that failed at random are fixed – two found a phone-number
  fragment inside a UUID or timestamp, one a bottom-bar timer that fired after the test had
  ended. *No action needed.*
- Dependency updates across the frontend, backend and CI, and newer base images: TileServer GL
  5.6 (was 4.10) for the tileserver image, Python 3.14 for the print-agent image.

### Removed

- **The print agent no longer serves KP Front.** KP Front removed its station print relay (A4
  PDFs through CUPS; prod never sent it a job), so the agent's KP Front half went too: the
  `kp-front` protocol, the CUPS output, the old `KP_BASE_URL` / `KP_PRINT_AGENT_SECRET` /
  `KP_PRINTER` variables, and `cups-client` in the `kp-print-agent` image. KP Rück's thermal
  slips print exactly as before. Nothing to do on update: a config file that still lists a
  `kp-front` backend, or a box with the old `KP_*` variables, keeps printing KP Rück's slips and
  says in the log which entry can go. A bare-Pi install of the agent now asks for Python 3.10,
  which the thermal printer's packages already needed.
- **The deprecated `personnel.divera_user_id` column is gone.** Provider identity has lived in
  `personnel_external_identities` since 0.4; the column stayed one compatibility release as a
  dual-write and is now dropped. The migration backfills any remaining column values into the
  identity table *before* dropping, so the update needs no parity check and runs automatically
  on boot (its downgrade restores the column from the identity rows). The personnel API now
  carries a `divera_linked` flag instead of the raw id – the send dialog only ever needed «is
  this person alarm-addressable», never the provider-side id. *Only if you script against the
  API:* `divera_user_id` no longer appears in `/api/personnel` answers and is ignored when
  sent; link people to Divera through the Mannschaft sync.
- **`POST /api/diag/report` is gone**, with the maintainer's report server it fed (see
  «A problem report leaves by GitHub or e-mail» above). The default `KP_TELEMETRY_DSN` is now
  empty, which means off.

### Fixed

- **Opening a footer sheet no longer hides the board's scrollbar.** A scroll lock set
  `overflow: hidden` on the board under every open sheet, which removed its horizontal
  scrollbar and left a bare strip at the bottom right. The sheet's backdrop already keeps the
  board still; the lock is gone.
- **A footer sheet closed by clicking its own button opens again with one click.** The
  closing press landed on the backdrop, which vanished under the pointer, so no click followed –
  and the «swallow the next click» guard stayed armed and ate the next real one («Dienstzeiten»
  needed two clicks to reopen).
- **A failed load no longer looks like an empty board.** A board whose first load failed showed
  empty columns, and a failed reload could empty a board that had been full. Now the last good
  state stays on screen with a red «Stand hh:mm – Aktualisierung fehlgeschlagen», a board that
  never loaded says «Einsätze konnten nicht geladen werden» with «Erneut laden», and «Verbindung
  verloren» (amber) appears only when the connection is actually down. Reloads triggered in quick
  succession no longer overlap or land out of order, display pages keep polling in a background
  tab, and dates and times follow the device's language (de-CH / fr-CH).
- **One alarm attached twice no longer makes two Einsätze.** Two operators – or the auto-attach
  and an operator – attaching the same alarm at the same moment could each create a card. The
  alarm is now locked while it is attached and a repeat answers with the existing Einsatz; the
  Divera webhook's race answers like FireHub's and `/api/alarms` (acknowledged, not 409).
- **The time-on-duty warning counts from arrival and rings once, not per person.** It measured how
  long somebody had been on their *current* assignment, so moving a person to the next
  Schadenplatz reset them to zero – somebody seven hours in, just moved, never showed up – and
  Aufträge were not counted at all. It also raised one warning per person, with a sentence that
  changed every hour, so a long night rang the bell for each name every hour. It now counts from
  the check-in and is ONE notification naming everybody past the threshold, longest first («3
  Personen seit über 4 h im Einsatz: …»), rewritten in place as people cross it. Dismissing it
  acknowledges the people it named; anybody else past the threshold (crossed later, came back for
  a new shift, a lowered threshold) raises a new one, as does the re-alarm interval if one is set.
  It goes away by itself once nobody past the threshold is checked in any more. Several boards
  polling at once can no longer raise it twice.
- **Reaktionszeiten in the Einsatzbericht count a skipped column and the last Abschluss.** A card
  dragged straight from Eingegangen to «Im Einsatz» had no «→ Disponiert»; it now counts as
  dispatched when it first reached any dispatched status. A reopened incident printed its first
  «Abgeschlossen»; the Abschluss is now the closing that stuck, and empty while it is open again.
  A Meldung closed without anybody going out still has no reaction time. An incident created
  already dispatched (/feld «Wir übernehmen» writes no status change for it) counts as dispatched
  at Eingang instead of at the crew's arrival, and a move taken back within two minutes (a
  mis-drag) no longer counts as reaching that stage.
- **Board cards update when only a detail changes.** A column redrew only when one of a
  hand-kept list of fields changed, and that list missed some the cards show (Melder phone,
  Abholung, the Nachbarhilfe note, vehicle call signs, the displayed address), so such a change
  from another device could stay invisible until the next unrelated update. Popovers and tooltips
  stay inside the window on all four edges.
- **The print agent no longer prints a slip twice.** It now claims one job, prints it and reports
  it before taking the next; a lost «printed» report is retried instead of the job being handed
  out again, and the backend accepts a repeated report quietly.
- **A self-hosted station in production mode can use its Railway sync again.** `/sync/config`
  decided «this is the Railway instance» from `ENVIRONMENT=production`, so every self-hosted
  station running in production mode had its sync settings hidden and «Von/Zu Railway» disabled.
  It now detects Railway from Railway's own runtime variables. The Railway instance itself shows
  «Zentrale Instanz» instead of calling itself offline, and a station without a sync target shows
  «Nicht eingerichtet».
- **Undoing a route optimisation can no longer overwrite another device's change.**
  «Rückgängig» restored the remembered stop order unconditionally, wiping a reorder made
  elsewhere in the meantime; it now says «Nicht mehr rückgängig machbar – Auftrag geändert»
  (API: `POST /incident-groups/{id}/stops/reorder` takes an optional `expected_ids` and answers
  409 when the order changed). Routes also start from the configured station coordinates again –
  an empty `gps.station_lat` setting had hidden them, so routes started from the fallback.
- **A busy board no longer asks the server once per card for every change.** Looking for new
  Reko reports, the board fetched every Einsatz's reports one by one, and did it again after
  every reload, so each change made by another device cost one request per card on every open
  board (about a tenth of all traffic on prod). It now asks once, with the summary it already
  loads for the whole Ereignis. On a long Ereignis (378 Einsätze) an idle board sends 40
  requests a minute instead of almost 800, and another device's change shows a third sooner.
  A new Reko report also lists «Brandgefahr» among its dangers again.
- **The board search finds «hoch» and «Im Einsatz».** Priority and status were matched on the
  internal codes (`high`, `active`) rather than the words on the card, so «hoch» or «einsatz»
  found nothing while a fragment like «in» or «com» found every card in a column. The search now
  reads the same labels the board shows, in the device's language (German or French); the code
  still works as a whole word. A finished Reko is found by typing «reko» – before, any query that
  was a piece of the word («r», «e», «ko») matched every card with a Reko.
- **↵ in ⌘K runs the best match.** Typing «neu» and pressing ↵ opened «Einstellungen»: the
  palette ranked commands only within their section, and «Navigation» comes first, so any
  loose match there (n…e…u in «Einstellungen») beat «Neuer Einsatz» further down. The whole
  list is now ranked by how well each entry matches, and the highlighted top row is what ↵ runs.
- **`G K` opens the board again.** The chord had moved to `G B` while help and ⌘K kept showing
  `G K`; both work now, the hints come from the same table, and `?` opens the command palette on
  every signed-in page. Shortcuts stay quiet while typing or while a dialog or menu is open.
- **«Zu spät, bitte per Funk» on /feld shows again.** Correcting a Meldung the KP had already
  taken over said «Meldung konnte nicht abgesetzt werden» instead of telling the crew to use the
  radio: the phone looked for «409» in the error text, which never contained it. It now reads the
  answer's status and code.
- **A /feld address that is not the poster's link asks for the QR code, not the digits.** Opening
  a bookmarked or forwarded /feld address after unlocking answered every code with «Falscher
  Code»; no code could ever work there. It now says to scan the QR code on the poster again.
- **The viewer share link from the API opens the display.** `POST /api/viewer/generate-link`
  returned `link` / `full_url` as `/viewer?token=…`, a page that does not exist – anyone (an
  integration, a script) using the URL as returned landed on «Seite nicht gefunden». It now
  returns `/display?token=…`, the overview the board's «Links & QR» sheet already hands out, which
  forwards the token to the board, map and status wall pages. The sheet now uses that `link`
  instead of building its own.
- **Every screen fits its width.** A sweep of 54 screens with their menus and dialogs, from 360
  to 1920 px, light and dark, removed every sideways scroll and every cut-off text (76 and 17
  before): the Ereignisse list shows its Einsatz count again, the wall board breaks long words
  with a hyphen instead of cutting them and never truncates the time, dialog headers leave room
  for their ✕, and addresses and names wrap instead of ending in «…».
- **The Ereignisse page says when something failed.** Creating, archiving, restoring or deleting
  an Ereignis that failed only logged to the browser console; it now shows the usual «…
  fehlgeschlagen» toast with the reason, and a typed name survives the failure.
- **Status changes written in one go keep their order in the history.** They all carried the
  same timestamp (the transaction's start), so the Verlauf could list them in any order.
- **Two leftovers from the 08.09. field test.** A focused row in the attendance list no longer
  sticks out 2 px past its neighbours, and kp-rueck.ch in French no longer says the demo runs in
  German.

### Security

- **The Feld-Code rotates itself when it is being guessed.** Wrong codes were only counted per
  address (five per quarter-hour), so a poster link tried from many addresses could work through
  all 10,000 four-digit codes. Now every wrong code against an Ereignis counts towards one
  ceiling, stored in the database so a restart does not reset it: at 30 within an hour
  (`FELD_CODE_MAX_FAILED_ATTEMPTS`, `FELD_CODE_FAILED_WINDOW_SECONDS`) the code is replaced and
  the board shows a warning – «Feld-Code für … nach zu vielen Fehlversuchen neu erzeugt». Nobody
  in the field is logged out; phones that still have to unlock need the new code from the Links &
  QR sheet. The migration adds two columns to `events` and runs automatically.
- **An internet-facing board no longer belongs to whoever finds it first.** A board started
  without `ADMIN_SEED_PASSWORD` is claimed at `/setup` by its first visitor – right on a LAN, a
  race against scanners with a public domain. With a `DOMAIN`, on Railway or behind https, the
  backend now prints a one-time **Einrichtungscode** into its log at startup and `/setup` asks
  for it (`docker compose logs backend | grep -A1 Einrichtungscode`). LAN installs are unchanged.
  `SETUP_TOKEN_REQUIRED=true|false` overrides the inference, `SETUP_TOKEN` sets your own code.
  Boards that are already set up are not affected.
- **The Divera access key can no longer end up in an error message or the log.** A failed Divera
  request answered `502` with the HTTP client's error text, which contains the request URL with
  `?accesskey=…`, and the same text went to the log. Errors now carry only status and type, the
  HTTP client logs at WARNING, and a log filter blanks `accesskey=` in every record and
  traceback. If your backend logs are kept or shipped somewhere, consider rotating the Divera
  key.
- **Login no longer tells which usernames exist.** An unknown or Microsoft-only username was
  answered faster than a wrong password; both now take the same time. Password hashing runs off
  the server's main loop, and a password longer than 72 bytes is refused with 401 instead of a
  server error.
- **MapLibre GL updated to 6 (6.11 at release), closing a critical XSS advisory**
  (GHSA-jrc7-96c5-q579). The map library's HTML sanitizer could be bypassed through a live
  `NamedNodeMap`, so attacker-controlled text reaching a popup or attribution could execute
  script. The fix is only shipped from 6.4.1 on, so the map stack moves from MapLibre 4 to 6 and
  `react-map-gl` from 7 to 8 with it. Nothing changes on the board: same basemaps, same offline
  fallback, same markers. One thing to know for a very old command-post machine: MapLibre 6
  requires **WebGL 2** and no longer falls back to WebGL 1. A box that cannot do WebGL 2 gets the
  map's existing «kein WebGL» panel with its retry button – the rest of the board is unaffected.
- **`/health/detailed` no longer repeats error messages.** Outside production the endpoint
  answers without a login, and a failed component's entry carried the exception text, which can
  include a database URL or a host name. It now names only the error type; the full error goes
  to the backend log. (Production never served this endpoint.)
- **Dependency advisories closed:** sharp 0.35.5 (bundled librsvg, CVE-2026-96889, high);
  Next.js 15.5.27 (GHSA-f87g-xv8r-7p7x, GHSA-4jqv-mc3x-m676, GHSA-mcj8-r9mp-w47p); anyio
  4.14.2 (CVE-2026-63374, CVE-2026-64847); PyJWT 2.15.1 and pypdf 6.19.0 (PYSEC-2026-4140 …
  4160); and, through bounded pnpm overrides, undici 8.11.2, brace-expansion and source-map-js
  1.2.2 (GHSA-68fv-2mgg-jv7q).

## [0.7.0] – 2026-09-07

### Security and deployment

- **One-time credential reset on upgrade.** Existing login sessions, field device/picker credentials and Reko form links are invalidated. Sign in again, enter the field code again, and regenerate old Reko links. Printed posters, event codes, reports and photos remain intact. Later routine upgrades do not repeat this reset.
- **Authentication and field access hardened.** Microsoft login uses browser-bound single-use state, PKCE and nonce verification; username fallback is removed. Logout and account changes apply to socket delivery. Field claims cannot be replayed or switched to another person, and viewer accounts cannot mutate Reko reports or photos.
- **Address search uses an authenticated configurable backend provider.** Swisstopo is the default, with a shared request budget and bounded cache. Operators can disable lookup or configure a permitted Nominatim instance. Public Nominatim autocomplete is rejected; training seeding no longer makes external address requests. See `PRIVACY.md` for data-sharing details.
- **Self-hosting starts the installed release.** Launchers require matching exact version pins; upgrades use complete release files and all matching images. A failed pre-migration snapshot blocks an upgrade. Review `docs/DEPLOYMENT.md` before updating an existing installation.
- **Production safeguards.** Proxy requests have bounded size and duration, runtime secrets and backups are excluded from images, credential-bearing query strings are removed from application access logs, and production dependency/security checks run in CI.

### Added

- **FireHub (Tercero) alarms, without a second integration to learn.** A station on FireHub
  points its «Einsatzstart»/«Einsatzende» webhooks at `POST /api/firehub/webhook` and gets the
  same board every other intake path gives: a start lands the alarm in the pool and auto-attaches
  it to the active Ereignis; an end is **noted in the Einsatztagebuch** (audit log) and never
  moves the card — closing a Schadenplatz, and releasing its personnel and vehicles, stays the
  operator's decision. It is a payload adapter over the existing provider-neutral intake, not a
  new pipeline: no server-side key, no DB migration, deduped on the **stable `opsID`** (never the
  volatile `opsNumber`), authenticated with the same `alarm_webhook_secret` as the generic
  webhook — passed as `?secret=…` in the URL, because FireHub's schema and headers are fixed. The
  address is composed from `street` + `city`; FireHub sends no coordinates yet, so the pin is
  geocoded. Listed as a discoverable dispatch-system choice in the capability registry
  (`GET /api/integrations`). See `docs/ALARM-INTEGRATIONS.md`.
- **The field surface is one door for everyone in the field** (plan 26). `/feld` used to show a
  person only the Schadenplätze they were personally assigned to. That rule could not see the
  people it most needed to: a **driver** holds no assignment row at all — the *vehicle* is
  assigned and the Ereignis says who drives it — and a **Magazin** person is assigned to nothing
  anywhere. Both were invisible to the page and absent from its person picker. "Mine" is now the
  union of four sources — own assignment, Reko auftrag, a vehicle you drive while it is out, and
  material still on site — resolved in exactly one place so the picker and the authorization
  check cannot drift apart.

- **A Feld-Code on the door.** The `/feld` link *was* the credential: whoever held the URL could
  read the whole person picker and write as any crew in the Ereignis. Defensible for a poster
  inside a locked vehicle hall, indefensible for an Einsatzzettel that leaves in a vehicle and
  stays valid for thirty days. The link now buys only the right to be asked for four digits; the
  code is shown on the board and belongs on the printed poster next to the QR. Entering it and
  naming yourself binds the device to one person, and from then on the server refuses to let it
  act as anybody else. For a lost phone there is **Alle Geräte abmelden**, deliberately separate
  from **Neuer Code** — a new code disturbs nobody already in the field, and conflating the two
  is how the emergency brake gets pulled at 02:00 by mistake.

- **Reko is filed from the crew's own page.** A Reko auftrag appears in the field list and opens
  the Reko form directly, the way the old per-incident link did.

- **A crew can report a Schadenplatz and take it on.** «Neue Meldung» puts what somebody is
  standing in front of onto the board, with their name on it. If they say they will do it, the
  crew's Auftrag simply gains a stop — resources belong to the route and already cover it, so
  nothing is transferred and the job they are on keeps its own status. On a single job, that job
  and the new one become a route.

- **The roll call reaches the field.** Checking in from the crew's own page — the tablet at the
  door keeps its page, this is the individual half, and it writes the same attendance record.
  Checking *out* is deliberately not offered: abmelden from a phone in a vehicle edits the list
  the KP is keeping, and the one person who cannot see that list is the one holding the phone.

- **Roles are data.** A station can add a Verkehrsdienst without a migration. What a role *does*
  stays in code — the table lets you name a role, not invent a permission model. Ships with
  **Telefondienst**, which makes the phone desk a role rather than a page: the same «Meldung»
  sheet writes down a call, with the Melder, landing as a phone report.

- **The KP can answer.** «Meldung an den Trupp» — a short free-text message from the incident's
  Meldungen thread to the squad's `/feld` page, the mirror of the Meldung vom Feld. One
  direction, no chat: a timestamped sentence with the sender's name, kept in the incident's
  Verlauf and the Einsatztagebuch like the crew's own words.

- **The field sees that the KP acted.** An open Abholung on `/feld` now says «Vom KP gesehen»
  once the warning was dismissed and «KP hat Mowa disponiert» once a vehicle was dispatched
  after the request — and when the KP clears the request, the crew reads «Abholung disponiert»
  instead of watching it silently vanish. All derived from what the board already does; no
  operator ever clicks an acknowledge. The detail header also carries the board's status as one
  quiet labelled word («KP: Disponiert»), which is the ack for everything else.

- **The Einsatzzettel prints the Feld-Code under its QR.** The slip's second QR opens `/feld`
  with that Schadenplatz preselected, and since the code exists that link on its own opens
  nothing — a crew scanning it in the rain met a prompt they could not answer, because the code
  is on the board and the board is where they are not. Link and code now travel on the same
  piece of paper, which is also why a lost slip is answered with **Neuer Code** rather than a
  shrug. An older print agent simply prints the QR as before.

- **The first visit sets up the board in the browser.** A board booted without seeded passwords
  starts *unclaimed*: the login page sends the first visitor to `/setup`, which creates the admin
  account and claims the board – from then on the page refuses everyone. The line this follows is
  the one the settings screen already drew: what is read before the app can serve a page stays in
  `.env` (signing keys, database URL), everything after that belongs in the browser. Seeding
  passwords via `ADMIN_SEED_PASSWORD` keeps working exactly as before; the status probe fails
  open in seconds, so a broken backend still shows the login page rather than a spinner.

- **Download, double-click, done.** `deploy/` carries three launchers – `Start KP Rück.command`
  (macOS), `Start-KP-Rueck.bat` / `start-kp-rueck.ps1` (Windows) – that check for Docker, write a
  minimal `.env` with generated secrets, pull the published images and open the browser on the
  new setup page. Together the two make a station's first boot terminal-free.

- **The caller keeps a receipt, and can correct the alarm while it waits.** The phone-intake
  form (`/alarm`) answers with a receipt – what was reported, when – and the receipt can amend
  the alarm as long as it sits unconverted in the pool, instead of forcing a second alarm for a
  corrected house number. And the form refuses to send without an Einsatzort – address or pin,
  with a hint naming what is missing – because a Schadenplatz with no location is the one thing
  this form must not produce. Priorität, Einsatzart and Hinweise fold behind «Details ergänzen»;
  the Melder stays visible.

- **Archive and readiness stop sharing one status column.** Vehicles and materials carry
  «archiviert» separately from «nicht einsatzbereit» now, each with its own control and a note
  field for the defect. A broken pump no longer has to choose between disappearing from the
  board and looking fine: it stays listed, marked, and the wall Statusanzeige paints it amber
  with its note instead of green. Archived resources leave the board and the pickers but keep
  their history. The Excel import/export carries both columns. (Migration runs automatically.)

- **The Schadenplatz-Rapport offers the roster and the fleet.** Reconciling who was actually
  there stops being free text against memory: the form offers the event's own personnel,
  vehicles and material as checklists. And the phone survives being offline – a Rapport or Reko
  typed in a dead spot keeps its draft, photos wait in a visible upload queue, and everything
  goes out when the network returns; a cellar is not a fault.

- **The Einsatzzettel prints on the first dispatch – once, and also in drills.** The slip used
  to depend on somebody remembering the context-menu print in the first minutes; it now prints
  itself the first time an incident is dispatched, exactly once, and drills print it too –
  Übung is chrome, the paper flow is part of what is being drilled.

### Changed

- **Ein Wort pro Sache – «Board», «Ereignis», «X fehlgeschlagen».** A consistency pass read every
  German string in both KP apps – 3 245 here, 3 862 in KP Front – and the call sites behind them.
  The main screen answered to four names («Board», «Kanban Board», «Kanban-Ansicht», «Zum Kanban»);
  it is **Board**, and the navigation chord follows it: **G B** instead of G K. «Ereignis» is the
  only word for an Ereignis – kanban and the user menu carried the same sentence in two languages,
  «Kein Event ausgewählt» beside «Kein Ereignis ausgewählt». Errors read «X fehlgeschlagen», which
  was a 48:46 split running down the middle of a single settings page. Progress is passive («wird
  geladen …»), so the sync badge no longer reads «Synchronisiert» while it is still working – which
  is what it says when it is done. Ellipses are «…» with a space, Check-in loses its capital I and
  gains its hyphens. **Personal** stays the Stamm and **Mannschaft** the people on this Einsatz –
  KP Front had those two swapped and moved to this reading. A new record is «erstellt», a list entry
  «hinzugefügt»: Material, Person and Fahrzeug now say what Gruppe already said. French follows the
  same rules – it had kept the «Erreur lors de …» / «Échec …» split the German just lost.

- **Die G-Navigation gibt es noch einmal, nicht viermal.** Changing G K to G B meant editing four
  copies of the same vim-artige Zustandsmaschine. They are one hook now, with the page it sits on
  passed in instead of «already here» baked into the table. No behaviour change beyond the key
  itself – but the next shortcut change costs one line rather than four, and /events lost sixty
  lines that were pure duplication.

- **Die Übungssteuerung is laid out like the evening it runs.** Personal einchecken became its
  own card instead of an afterthought in the generator, the Automatik moved into the generator
  card it actually steers, and every Inject says in a sentence what it does to the board — an
  «Inject» menu of seven bare verbs is a menu nobody dares press during a drill. The incident
  rows stop overlapping their own buttons on a small screen, generated locations stop repeating
  themselves, and a simulated Rückfahrt says out loud when the Magazin has no coordinates
  instead of quietly doing nothing. Generated Reko and Rapport texts derive a plausible
  Massnahme from the figures they invented, so a drill reads like a drill and not like filler.

- **Notifications point at the thing they are about.** Clicking one keeps the sidebar open and
  highlights the card it names rather than dropping the operator on the board to find it
  themselves; the texts use the same short addresses the cards do. «Reko vor Ort» rings for the
  first time (including for a simulated arrival), a Meldung vom Feld rings the bell, and a
  new-incident notification stops repeating itself once the incident has visibly moved on.
  «Auf der Karte öffnen» now works for a closed incident too — it is rendered and focused once,
  without touching the filters the operator set.

- **Field reports move the card themselves.** «Angekommen» puts the Schadenplatz in EINSATZ,
  «Einsatz beendet» in BEENDET / RÜCKFAHRT — announced by the toast, recorded field-originated
  in the Verlauf, strictly forward, and never into `complete` (closing stays the operator's,
  with the release cascade and the material gate). The old «verschieben?» nudge survives only
  where it is genuinely ambiguous: an operator logging a radio message may be recording
  history, not news.

- **The WebSocket works on split-origin deployments.** The Socket.IO connect authenticated via
  the session cookie, which never reaches the backend when the API lives on its own domain
  (Railway, kp.fwo.li → kp-api.fwo.li) — every connect was rejected and clients silently lived
  on the 5-second polling fallback. The client now fetches a 60-second connect token
  same-origin and passes it in the Socket.IO auth payload; the backend accepts either
  credential, so same-origin stations are untouched.

- **The sidebar tooltip stopped claiming an Einsatz that does not exist.** Hovering a person's
  status icon now names the incident (short address) or the Auftrag they are actually on, or
  their function («Fahrer Mowa», «Telefondienst») — the bare «Im Einsatz» is gone for mere
  function holders.

- **The board footer's QR buttons became one "Links & QR" sheet**, each row naming who the link
  is for, on desktop and mobile alike. Clicking a QR enlarges it — for the recurring case of
  somebody standing in the KP without the poster — and the enlarged Feld QR carries the code,
  since the QR alone no longer gets anybody in. Check-In and Anzeige keep their own buttons —
  one carries the Appell, the other picks which display to show — and are therefore *not* in the
  sheet: the same link in two places with two different sets of controls is how an operator ends
  up in the wrong one.

- **«Wo» on a field Meldung is the board's own location field.** Search, suggestions and a map to
  tap, instead of a box to type a street into one-handed in the rain. **Standort übernehmen** is
  reverse-geocoded into it: a coordinate is not something the KP can read out over the radio.

- **One dispatch payload now really does work against both KP Rück and KP Front.** The two apps
  had converged the *shape* of `POST /api/alarms` and left the *limits* apart, with nothing
  comparing them — so a relay built against one met a 422 from the other on its second
  integration. `source` is now capped at 16 characters here, matching KP Front's column (nothing
  shipped is longer than `training`), and the reserved-slug sets are a real union rather than a
  claimed one: `feld` was reserved here and free there. The portable subset is pinned as cases in
  `docs/alarm-intake-conformance.json`, byte-identical in both repositories, together with the
  payloads the two legitimately answer differently so that list cannot grow unnoticed. A new
  `alarm-contract-drift` CI job is the only thing that compares the two copies — the same split
  the telemetry, alarm-vocabulary and roster-snapshot contracts already use. ⚠️ **If your
  dispatch system sends a `source` slug longer than 16 characters, shorten it**; it was accepted
  before this release and is refused now. `docs/RUNNING-BOTH.md` §3 has the five rules that keep
  a body portable — it previously said the opposite, that the payloads were not interchangeable.

- **The board reads in one grammar.** The columns become headers – a 2px accent rule instead of
  a pastel wash – and the roster sidebar reads **frei/gebunden**: availability groups it, ranks
  abbreviate (settable in Einstellungen) into their own column, and same-name material answers
  as one row per kind and depot («2 Stück»), its popover naming every place once. The detail
  panel, the new-Einsatz modal and the Reko/Feld/Verlauf tabs all read in one Zeilengrammatik –
  label left, value right, one chip style for every resource kind, whitespace and headings
  instead of hairlines – and a whole row adds, not a 24px glyph inside it. The incident UUID is
  gone from the detail; nobody reads a UUID off a screen. **The wall boards wear the same column
  treatment**, so the KP board and the wall are one grammar.

- **Settings became five groups that say where a change lands.** Every section is the same
  SettingCard/SettingRow grammar now, «Dieses Gerät» leads, and every row says whom it reaches
  and whether it can do anything – a printer row without a configured printer, a sync button
  without a personnel provider, say so instead of offering a dead control. Search jumps to the
  matched row with a flash. **Alarmierung splits at the direction an alarm travels:**
  Ausalarmierung (WhatsApp-Vorlagen, Divera) and Alarm-Eingang (Alarmtext bereinigen,
  Webhook-Schlüssel, die Meldungs-Chips) – Alarmierung was ~2500px in one scroll, and «Alarmtext
  bereinigen» hid under a heading that did not say its direction, which is why nobody found it.
  The station's coordinates have one home; automation, Übung and the map read the same Magazin.

- **The map rail rows are filters.** Slim rows under OFFEN/AKTIV/BEENDET headings that toggle
  their group on and off; a tapped marker pins its hover card (second tap closes); the legend
  starts open on a desktop and collapses to an ⓘ; stacked vehicles cluster into a counting
  pill; Auftrag colours come from the route everywhere. Adding an already-dispatched Einsatz to
  a route asks first.

- **The moves that cost something are dialogs that name the price.** Closing an Einsatz names
  the crew, vehicles and material it will release; moving a dispatched one backwards asks before
  it re-announces; a drop that double-books raises the Doppelbelegung dialog naming where the
  resource currently is – including an Auftrag, which used to answer «dort zuerst freigeben»
  and send the operator off to do by hand what the dialog does in one click.

- **Übung is chrome on every surface** – the map, the events page, the pool and the displays
  carry the same marker instead of each finding its own – and a real alarm arriving inside a
  running Übung wears a badge saying exactly that, instead of blending into the drill.

- **The events page leads with the running Ereignis.** The selected event is a search-immune
  banner with Restliste, board link and its actions; every other event is a slim row with an
  always-visible «Auswählen»; the archive folds behind «Archiv (N)».

- **The route editor sees every Einsatz.** The stop picker always lists incidents standing on
  another Auftrag – their route's coloured badge says where they are, instead of a hide-toggle
  whose only job was hiding – and the editor's map shows open incidents as pins a click adds as
  a stop. A routed card's context menu leads with its Routen-Editor.

- **The Feld door proves the place before asking for the code.** The code screen names station,
  Ereignis and Übung, and the fourth digit submits by itself. The actions became a journey
  chain: done steps carry their time, the one owed step is the one red button, and «Kommt ihr
  selbst zurück?» sits directly under the beendet line.

- **The map runs on MapLibre GL.** Every map surface – the Lagekarte, the wall display, the
  Routen-Editor, the Einsatz picker, the Standort picker and the printed sheet – draws through
  one shared base map on the GPU instead of Leaflet's DOM tiles. What that buys the operator is
  the thing a magnet board never had to explain: zoom is **continuous**. The wheel no longer
  jumps a whole tile level and drops the street the KP was looking at half a screen away.
  Everything else is deliberately unchanged on day one – the same markers, the same permanent
  labels with their leader lines, the same collapsed vehicle stacks, the same hover cards. It
  also puts KP Rück on the same map engine as KP Front, so a fix found in one app applies to
  the other. Leaflet is gone from the frontend entirely.

- **Offline maps draw the vector tiles they always were.** The MBTiles a station downloads are
  vector; until now they were rendered to PNG by the tile server and shipped as pictures. The
  map reads them directly, which is why an offline station now gets crisp labels at any zoom
  rather than a blurred screenshot of the level below. A station whose tileset is genuinely
  raster – including the empty bootstrap stub on a fresh box – keeps the old path.

  ⚠️ **If you use offline maps, update your checkout, not just the images.** The tile server now
  needs `TILES_PUBLIC_URL=/tiles/`, which is in the tracked `docker-compose.yml` – so a station
  that only runs `docker compose pull && docker compose up -d` gets containers that never see it,
  and the offline map draws nothing at all (online maps are unaffected). `git pull` – or
  `git checkout` of the tag you are running – before the two commands, as [`docs/DEPLOYMENT.md`
  §4](docs/DEPLOYMENT.md) now says. **No tile re-download is needed:** the MBTiles you already
  have are the vector tiles this reads.

### Removed

- **`/reko-dashboard` is gone.** ⚠️ Its links now 404. It was the same page as the field surface
  — pick your name, see your rows, open a form — and a Reko trupp uses `/feld` like everybody
  else now. Nothing else was lost: the four endpoints the board used were never that page's and
  moved to `/api/reko`.

### Fixed

- **Belegt heisst belegt – auf einem Auftrag, in einer Funktion, hier.** Five people driving a
  Sturm route read as «verfügbar» in the sidebar, and the wall Statusanzeige said «5 verfügbar /
  0 im Einsatz» while the board in the same room had them greyed out – route crew lives on the
  Auftrag and the reconciliation never saw it. The sidebar, the wall, the Zuweisen dialog and
  the «N frei» footer now all read the same occupancy predicate, function holders included; the
  dialog's only exception is deliberate – a person already on *this* target is selected, not
  busy. Dropping a Modul-Block with three Geräte asks once about all three instead of asking
  about one and silently dropping the rest.

- **A printer without an address refuses jobs at the door.** A print job against a printer with
  no configured address answers an error immediately instead of queueing work that dies later in
  the background, looking like a printer fault.

- **A Meldung is clickable from every page, and lands on the tab it is about.** Away from the
  board, the notification sidebar's click navigates to the board with the incident highlighted
  and the right tab open, instead of dispatching an event nobody was listening to; a click on a
  card in a folded column unfolds the column first.

- **A real alarm stops every simulated drive.** An incoming real alarm halts the training GPS
  simulation instead of letting simulated vehicles keep painting the live map.

- **Railway deployments restart themselves.** The policy was `ON_FAILURE`, which only restarts
  a container that *crashed* – a graceful exit 0 reads as work finished and nothing starts it
  again, which is how a board can serve 502 until a human opens the app. Production is `ALWAYS`
  on both services now; the change takes effect on the next redeploy (`docs/RAILWAY.md` §7.1).

- **The row says where the crew is in its own evening** — «Anfahrt», «Vor Ort», «Rückfahrt»,
  read off the crew's own taps. A Schadenplatz somebody had finished sat at the top of the list
  looking exactly like the one they were driving to. The board's own status stays off the rows,
  deliberately: «Disponiert» is the KP's word for a decision they made, and a crew standing in
  the water reads it as a claim about themselves. The journey is the part that *is* about them.
  On an Auftrag the chip names only the stop actually being driven to or worked; the stops
  behind it stay on the list, numbered and dimmed, because a route drawn in one weight answers
  «du hast drei Stopps» when the question was «wo bin ich».

- **A squad on an Auftrag had no line on the map.** Their vehicles belong to the *route* and
  hold no assignment on any single stop, and the layer only ever read the stops' own vehicles —
  so the one squad the KP had sent out as a single job was the one squad the map drew as
  nowhere. Each route vehicle now draws one line, to the stop being worked. And «Distanz» drew
  labels in open country with nothing to measure: a distance is a property of a line, so it
  brings the line with it now.

- **Clicking through the sidebar threw away the operator's zoom**, flying to zoom 16 on every
  card, so working down a list zoomed in, out and in again. The scale is kept and only clamped
  when it is outside the band where a marker can be read at all.

- **A Materialwart who is also out on a Schadenplatz opened `/feld` to 38 rows of inventory**,
  with their own two-stop Auftrag buried underneath where nobody scrolls — which reads as "the
  field view shows no Einsätze". Their own work leads now and the table follows it, folded, with
  the count it would otherwise state in its first line. For somebody with nothing else on, the
  inventory still *is* the page.

- **A crew assigned to an Auftrag saw nothing at all.** Resources assigned to a *route* cover
  every stop on it — which is how a storm night is actually run, the KP puts the squad on the
  route rather than on each tree — but the field surface only ever read per-incident rows. Those
  crews got an empty list while standing on the job. It surfaced through «wir übernehmen das
  gleich», which appended a stop and then showed the reporter nothing, and the same button left
  the new Schadenplatz in *Eingegangen*, where the board reads it as an unhandled alarm while the
  crew is already driving to it.

- **Ticking somebody present in the Appell did not add them to the sidebar.** The board's roster
  is everybody checked in, so the write was correct and simply told nobody until something else
  happened to reload the board.

- **A Reko trupp was being asked to file a Schadenplatz-Rapport for a place it had only looked
  at.** A Reko person is assigned with an ordinary assignment row, and only the event-wide
  function said otherwise — a statement about the person, not about that Schadenplatz. Rows now
  record *why* somebody is on an incident, and only a working crew owes a Rapport. Ending an
  Einsatz and requesting an Abholung are limited the same way; arriving and sending a Meldung are
  not, because a Reko trupp does both.

- **The printed map came out blank on an offline station.** It asked OpenStreetMap for its tiles
  directly, ignoring the station's Karten-Modus – so exactly the station that cannot reach the
  internet printed a sheet with markers on an empty frame. The print map now takes its basemap
  from the same setting as every other map. While there: printing from dark mode framed the whole
  sheet in black, because the page background was never forced back to white for paper.

- **A map that loses its GL context comes back on its own.** A driver hiccup, a suspended laptop
  or a browser reclaiming graphics memory used to leave a permanently blank rectangle where the
  Lagekarte was, with no hint that anything had happened – and on the wall display nobody is
  standing there to press reload. The map now rebuilds itself and resumes the view the operator
  was on, rather than re-framing them somewhere else.


## [0.6.0] – 2026-08-16

### Security

- **A crash report could carry an integration credential out of the building.** The telemetry
  sanitiser is vendored from KP Front, and KP Front's copy had been tightened while this one
  had not – so for a while the two apps stripped different things, which is the exact failure
  the cross-repo CI job exists to catch. The copies are identical again, and this side now
  strips what the other already did: the credential words a station can set from the browser
  (`accesskey`, `access_key`, `vapid`, `credential`, `passwort`, and the same words inside a
  longer identifier such as `stt_api_key`), and – the one that mattered – the whole URL rather
  than its host. `healthcheck_ping_url` is a credential whose secret is the *path*: the old
  order kept the basename, which is right for a stack frame and precisely wrong here, so the
  ping token left inside `…/<token>`.

- **Any editor could rewrite the alarm webhook secret, and its value went into the audit log
  in clear text.** The key that authorises writing incidents onto the board was masked in
  `GET /api/settings/`, refused by name on the single-key route – and then writable by every
  editor through the generic `PATCH /api/settings/{key}`, because it was in `DEFAULT_SETTINGS`
  and on no denylist. Write-without-read on a credential: an editor could pin it to a value
  they chose, or simply break the station's dispatch integration, and the handler wrote the old
  and the new value into the trail on the way past – a log read by more people than the
  settings table is, and exported into after-action reports. The generic route now refuses it
  for everyone, credential values are redacted from the audit entry whatever route wrote them,
  and reveal/rotate is admin-only, rate-limited, and audited as *that somebody looked*, never
  with the value.

- **⚠️ A Viewer-Link now shows what the Reko found, photos included.** Until now the share
  board said only *that* a Reko had happened; it now carries the Reko summary – relevant
  yes/no, the dangers, the effort estimate, the Kurzbericht – and the photos of the damage,
  which are the useful half of a Reko. That is a real widening of what the token exposes, and
  it is deliberate: a link handed to the Gemeinde or to a Nachbarwehr is worth little if the
  one thing it will not show is what the officer actually saw.
  **Decide with that in mind who gets the link.** It is still the same 24-hour, event-scoped
  token, still read-only, and it has always shown addresses, crews and the Meldung.

  Withheld from a link whose only gate is the token, and staying withheld: **`other_notes`**,
  free text that regularly names residents; the **submitter's identity**; and the photos of a
  **draft** Reko – an unsent report is not part of the shared situation. Photos of a
  Schadenplatz-Rapport live in the same directory on disk and are **not** reachable with a
  viewer token either: `GET /api/photos/{incident}/{file}` serves a file to a token only when
  the incident belongs to that token's event **and** a submitted Reko report lists the
  filename. Anything else answers `404`, never `403`, so a forwarded link cannot be used to
  probe which photos exist in a neighbouring Ereignis. Every token-door access is written to
  the audit log with `via: viewer_token` and no user – "nobody was signed in, somebody held
  the link" is the provenance.

- **A Viewer-Link no longer carries the caller's name and phone number.** `/api/viewer/data` is
  gated by nothing but a token in a URL, and a URL gets forwarded, screenshotted and taped to a
  wall – yet it was serving whole incident rows, `contact`, `contact_phone` and `internal_notes`
  included. The person who reported a flooded cellar is not part of the situation; the address
  is. The shared payload is now an **allowlist** on both sides of the wire, built from what the
  display actually draws, so a column added to the incident table can no longer reach a shared
  link on its own – which is the property that matters in a year, not the two fields removed
  today. Operator ids, workflow flags and the Divera user id go with them. Vehicles and
  materials stay whole on purpose: a radio call sign is painted on the truck.
  Also still withheld after that pass: the pickup note (unbounded operator free text) and
  whether the KP has filed its Rapport – that is the office's state, not the situation's.
  **What the wall display kept:** which crew member leads, and that a crew is waiting to be
  picked up (a boolean and a timestamp, naming nobody). Both were collateral in the narrowing
  and are back, because a shared board that cannot show "this squad is standing at the kerb" is
  missing a fact about the incident.

- **A `/feld` link can now be bound to one person.** Every person-scoped `/feld` endpoint
  enforces the binding, and a token whose binding is unreadable is rejected outright rather than
  quietly widened to the whole event. Nothing mints a bound link yet, so every printed poster
  and Einsatzzettel keeps working exactly as before.
  ⚠️ **This does not make `/feld` an identity.** An unbound link – which is what both the wall
  poster and the printed Einsatzzettel carry – is a credential for the **whole Ereignis**:
  `/feld` hands any holder the full crew picker, so whoever has the link can read, and write as,
  any crew in that event. That is the price of one shared QR, it is now written down where the
  code says it rather than promised otherwise, and closing it needs a decision (personal links,
  or a PIN). Practical consequence unchanged: collect the printed slips at the end of an
  Ereignis – see [`docs/SETUP.md`](docs/SETUP.md) §7 and the token table in
  [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

### Added

- **Standard-Aufträge: the board opens with the Aufträge you always open.** «Sturmholz»,
  «Absperren», «TLF-Backup» – the same handful of Aufträge get typed out at the start of every
  Lage, with the same colour and the same equipment, by somebody who has better things to do in
  the first ten minutes. They are now station configuration (Einstellungen → Standard-Aufträge):
  name, colour, a standing note, and the vehicles and material the Auftrag normally brings along.
  A switch per Vorlage decides what happens next – **on** means every new Ereignis opens with
  that Auftrag already on the board, empty and ready for stops; **off** keeps it in the
  Aufträge-Fenster as a one-click Vorlage, which is what a rarely-needed «TLF-Backup» wants.
  A station that never opens the section is unaffected: no templates means a new Ereignis still
  starts with an empty board.

  Two deliberate choices. **Equipment that is already committed elsewhere is attached anyway** –
  the station named that TLF on purpose, and the board's conflict warning exists to say *this
  Auftrag is short a vehicle* out loud rather than to be routed around. And a template names
  equipment only, never **people**: who is on a squad is decided per Lage from who actually
  turned up. Aufträge created from a Vorlage are ordinary Aufträge afterwards – editing the
  template never reaches back into a running Lage, and deleting one leaves what it created
  standing.

- **Things that needed a terminal now have a screen.** The rule this follows: anything read
  before the app can serve a page stays in `.env` – the signing keys, the database URL, the
  port Caddy binds – and everything after that belongs in the browser, because the person who
  runs a station on a Tuesday evening is not the person who installed it.
  - **The alarm webhook secret** can be revealed and rotated by an admin (Einstellungen →
    Alarmierung). Setting up a dispatch integration used to mean `SELECT value FROM settings
    WHERE key = 'alarm_webhook_secret';`, which four documents taught. Rotation is refused with
    an explanation when `ALARM_WEBHOOK_SECRET` pins the value in `.env`, rather than reporting a
    success that would hand the dispatcher a dead secret.
  - **Station name and map coordinates** are editable. They were seeded to *"Feuerwehr
    Musterstadt"* at 47.5596/7.5886 and had no control anywhere, so every station inherited
    somebody else's placeholder – and these do more than centre the map: they bias and sort
    address search, which is the daily annoyance nobody traces back to a setting.
  - **The Excel import shows what it would destroy.** A balance sheet per resource – now, from
    the file, deleted, after – and below it the two kinds of harm kept apart, because they are
    not the same: assignments left pointing at deleted resources can be cleaned up afterwards,
    while check-ins, Spezialfunktionen and alerting-account links are removed by a database
    cascade and come back only from a backup. The mode is chosen before the file and defaults
    to **Anhängen**; `Ersetzen` is refused outright while resources are assigned on a running
    incident or an Auftrag.

- **The Standby-Info goes out through Divera, as a Mitteilung and not as an alarm.** «KP-Rück
  ist aktiv, bitte Telefon mitnehmen» used to be a text copied out of the Checkliste and pasted
  into WhatsApp by hand. It can now be pushed straight from the Checkliste – as a Divera
  *Mitteilung*, which is the honest shape for it: it arrives as a notification in the app, it
  never touches a pager, and it is not the siren-grade event a real Aufgebot is. WhatsApp stays
  next to it, unchanged, for the stations that do not run Divera.
  **Nothing is sent by pressing the button.** It opens a confirmation carrying the message and
  the unit's Divera-Gruppen with **none of them selected** – a Mitteilung meant for «Pikett»
  must not become a push to the whole Feuerwehr because a default said so. «Alle im Standort»
  is available, one deliberate click away and marked as what it is. The API refuses to guess
  either: the recipient choice is a required field, groups must be named, unknown group ids are
  rejected, a training event simulates the whole flow without leaving the building, and a
  deployment whose role forbids alerting refuses Mitteilungen exactly as it refuses alarms.

- **A station decides which steps its Checkliste has, and who each link is for.** Einstellungen
  → Checkliste switches a step off – a brigade that never hands out a Reko-Link should not stare
  at a row it will never tick, and a hidden step leaves the progress badge too, instead of
  standing there as a permanent 11/12. Each step also carries a line the station writes itself:
  «Für jeden Trupp, der ausrückt · 1 Ausdruck pro Fahrzeug». That was the question the checklist
  answered least well – *Link kopieren* says nothing about how many slips to print or who is
  supposed to hold one – and the number is a property of the Magazin, not of the software.

- **The side panel's Ressourcen-Liste takes drops.** On a wide board the incident opens in the
  panel rather than in the modal, and until now the panel could only be looked at: assigning
  somebody meant carrying the chip back across the board to find that incident's card. The
  block accepts people, Fahrzeuge and Material directly, with everything the card already does
  – the Doppelbelegung-Rückfrage for a resource that is busy elsewhere, the Reko-Slot for a
  Reko-Person, and an incident inside an Auftrag routing the assignment to the Auftrag.

- **`just init` runs unattended.** `--yes --lan` or `--yes --domain kp.example.ch`, for a
  runbook or an SSH session that may drop. Passwords come from `ADMIN_SEED_PASSWORD` /
  `VIEWER_PASSWORD` or are generated and printed once. It detects that the port it is about to
  write is already in use, names the holder when it can – a KP Front stack, usually – and offers
  a free one instead of writing a `.env` that Caddy cannot bind. It also moves `HTTPS_PORT` when
  443 is taken, which a plain-HTTP LAN install needed and never did: Caddy publishes 443
  unconditionally, so a correct LAN config failed to start on a port it does not even serve.
  A re-run now reports what the station is configured to do instead of only refusing, and still
  never regenerates a secret.

- **`just up` checks that somebody can actually log in.** A healthy container with an empty
  roster is the failure that looks most like success. It probes the login route and counts
  active accounts, without touching a password or spending the admin's lockout budget.

- **A station operator now has commands of their own: `just init`, `just up`, `just down`,
  `just doctor`.** Every recipe in the justfile used to be a developer's or a maintainer's. The
  one a station was told to install `just` for was `tiles-download`, and having installed it,
  the obvious next move – `just` on its own – showed a menu of `openapi`, `release` and `fmt`,
  and nothing that answered *is my station healthy?* `just init` asks three things (two
  passwords, and whether a domain points at this box) and writes a complete `.env`: the three
  secrets generated with `openssl`, and `DOMAIN` / `HTTP_PORT` / `CORS_ORIGINS` derived from
  that one answer, which is the group first installs get wrong. It refuses to overwrite an
  existing `.env`, because that file holds `SECRET_KEY` and `AUTH_SECRET_KEY` and regenerating
  either logs every user out and orphans every backup taken under the old ones. `just up`
  waits for the backend to actually answer – the first boot runs migrations and seeding, so
  the command returning is not the board being up – and then prints the URL, which no
  document had previously stated at the moment the reader needed it. `just doctor` is one
  screen: containers, `/health` and disk, whether the offline tiles are real or still the
  bootstrap placeholder, how old the last backup is and whether it worked, and which release
  is running. It is built to survive a broken stack, since that is when it gets run.

- **`docker-compose.build.yml`, so running from source stops meaning "edit a tracked file".**
  Building from this checkout was documented as commenting out `image:` and uncommenting
  `build:` in `docker-compose.yml`. That works once and then sits in `git status` until
  somebody remembers to undo it – usually the moment they next try to pull an update. The
  override changes nothing else about the stack, so what you test differs from a real
  deployment only in where the images came from.

- **The landing page speaks French, and it is generated rather than written twice.**
  `site/index.html` used to be the page; it is now the *output* of `site/index.template.html`
  plus one text file per language (`site/content/de.json`, `fr.json`). German is the base and
  every other language is laid over it, so a translation writes only what it translates, a gap
  falls back to German *visibly*, and `build.mjs` prints the coverage after every run. A third
  language is one entry in `content/config.json` and one file in `content/`; the template does
  not change. The switcher is two plain text links (no flags, no dropdown, no cookie, and
  deliberately **no `Accept-Language` redirect**), with `hreflang` alternates both ways and a
  per-language `canonical`.
  This is **one** piece of work across both repos, not two: `site/build.mjs` and `site/landing.css`
  are byte-identical with kp-front, and duplicating either would drift on every design change.
  ⚠️ **The built pages are committed**, because GitHub Pages serves `site/` verbatim: the page in
  the repo *is* the page on the web. `node site/build.mjs --check` runs in `frontend-build` so a
  stale build fails loudly instead of silently serving yesterday's text.
  The page deliberately says nothing about the app's own language: German is named only where a
  visitor meets it anyway – the **demo** runs in German and the screenshots come from it. That
  is a fact about the demo, not a claim about the product, so it stayed true when the app's
  French catalogue landed later in this same release (see *"Die App spricht Französisch"* below).
  It does carry a visible line saying no French-speaking firefighter has read the translation
  yet – that line comes off when somebody has, and it is the same reviewer the interface
  translation needs.
  French terminology follows the **CSSP** (the FKS's French name) rather than French-from-France
  usage: *signes conventionnels* not *signes tactiques*, *équipe* not *binôme*, *surveillance PR*
  not *surveillance ARI*, *assistance technique* not *secours techniques*.

- **Schadenplatz-Rapport — the paper `fahrzeugrapport.pdf` becomes a form on the phone.** A crew
  opens `/feld`, taps its Schadenplatz and fills the slip: damage type, start/end of work, the
  Kurzbericht, "übergeben an", the owner block and the Kostenpflicht counts. The draft survives
  locally with a 30-second autosave, so a closed tab or a dead spot costs nothing. Filing it
  freezes who and which vehicles were there — a later board edit cannot change a rapport that has
  been handed in.

- **A material checklist instead of a material hunt.** Every unit the board has on that
  Schadenplatz is one row with two ticks: *gebraucht* and *vor Ort verblieben*. Consumables have
  only the first — what was used up is not left anywhere. What came back is then offered in the
  incident detail as **"Material zurück – freigeben"**: one list, one click. Until now somebody
  worked out by hand which of fourteen units were still out.

- **The KP can do everything the field can.** The rapport in the incident detail is a full
  editing surface, not a read-only view: an editor creates a rapport for an incident that never
  had any field contact, fills it and files it — the normal case is a radio message. Both doors
  write the same columns, and every rapport says where it came from ("Feld" vs. "Funkmeldung");
  a KP entry leaves the personnel attribution empty rather than guessing it.

- **A rapport marker on the card.** A card with a filed rapport carries a quiet chip; one that
  reached `complete` without a rapport carries a muted "kein Rapport" marker. Not a dialog and
  not a block — during a storm, a blocking gate is a gate people defeat with empty forms.

- **Fotos vom Schadenplatz, von beiden Seiten.** The crew photographs the cellar from `/feld`;
  the operator attaches the picture that arrived by WhatsApp from the incident detail. Same
  storage as the Reko form, and deliberately not the same door — a Reko form token does not open
  the field upload, and a field token does not open the Reko one.

- **The Einsatzzettel carries a second QR.** It opens `/feld` with that Schadenplatz already
  selected, using the Ereignis token the poster already carries. The slip can only preselect the
  Schadenplatz, never the person — it is printed before it is known who drives. A printed slip is
  therefore a working credential until the token expires: collect them at the end of an Ereignis
  ([`docs/SETUP.md`](docs/SETUP.md) §7).

- **Die Restliste auf der Ereignisseite.** Three counts, each clickable through to the incidents
  behind it: *"4 von 23 Schadenplätzen ohne Rapport"*, *"3 Geräte noch vor Ort"*, *"2 Trupps
  warten auf Abholung"*. This is where somebody at 02:00 finds the gaps, because nobody clicks
  twenty-three cards individually.

- **Die Abholliste auf Papier.** The material half of the Restliste prints on the thermal
  printer: address · Gerät · seit wann, one line each — the sheet somebody takes along the next
  morning. Material left on site is a different day's job and stays separate from the
  Trupp-Abholung.

- **Der Rapport steht jetzt auch auf dem Papier, das nachher gebraucht wird.** The
  Einsatzbericht (PDF) gains a "Schadenplatz-Rapport" block per Einsatz, and the Lageblatt gains
  Schadensart, Tätigkeit, "übergeben an", "Material vor Ort" und eine offene Abholung — the sheet
  the KP prints when the screens die now carries what the field reported. A count the crew
  corrected prints **with the board's own number next to it** ("8 (vom Board: 6)"), because the
  divergence is the information: it says the board was behind reality.

- **Ein Kostenpflicht-Export für die Verrechnung.** One wide row per Schadenplatz —
  Einsatz-Nr., Adresse, Schadensart, Beginn/Ende/Dauer, Personal und Fahrzeuge (mit
  `korrigiert`-Vermerk), Eigentümer- und KFZ-Block, Material, Kurzbericht und wer den Rapport
  erfasst hat. Reachable from the export menu on the Ereignisseite. It deliberately matches no
  external format: the numbers are retyped by hand, so the sheet is built to be *read while
  retyping*. Schadenplätze **ohne** Rapport get a row too — blank, with their address, because a
  missing rapport has to be visible and nothing forces one to exist.

  Every output keeps the three answers a crew can give about a unit apart: *gebraucht*, *nicht
  gebraucht* and *keine Angabe*. "Niemand hat geantwortet" is a real answer and never becomes a
  quiet "nein". Verbrauchsmaterial has no "vor Ort verblieben" state at all — what was used up is
  not left anywhere and nobody drives out for it.

- **Der Rapport lässt sich üben.** Die Übungssteuerung bekommt drei Injects: *Rapport
  eingetroffen* für einen Schadenplatz, *Rapporte eintreffen lassen* für 80 % aller
  abgeschlossenen Schadenplätze auf einmal, und *Meldung vom Feld* über die konfigurierbaren
  Meldungs-Chips. Die fehlenden 20 % sind Absicht: sie sind die Restliste, und sie zu finden ist
  die Übung. Die Rapporte sind bewusst lückenhaft — Material teilweise unbeantwortet, der
  Eigentümerblock oft leer, ein KFZ-Block nur dort, wo wirklich ein Fahrzeug beteiligt war —,
  und alle Quoten stehen in **einer** benannten Tabelle, damit "das ist zu sauber" eine Zeile
  Änderung ist.

- **"Einsatz beendet" fragt in der Übung dasselbe wie im Feld.** *Kommt der Trupp selbst
  zurück?* — vorbelegt aus der Lage (zu Fuss oder kein Fahrzeug = meist gestrandet), vom
  Übungsleiter jederzeit überstimmbar. Und die Meldung geht neu über denselben Endpunkt, den der
  KP am Board benutzt: eine Übung löst damit endlich auch die Glocke und den Journal-Eintrag aus,
  statt still eine Spalte zu setzen.

- **Die Demo zeigt den Rapport, ohne dass jemand `/feld` öffnet.** Der abgeschlossene Einsatz im
  Demo-Sandkasten hat einen erfassten Rapport mit Materialhaken — eine Pumpe blieb vor Ort und
  steht damit auf der Abholliste, der Wassersauger kam zurück und wartet in "Material zurück –
  freigeben". Muster-Namen im Eigentümerblock.

- **What `/feld` stores about third parties is written down** in
  [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) §8. The owner block is the first citizen PII in
  KP Rück: it lives with the incident and is deleted with it, the `/feld` QR is an event-scoped
  credential that reaches it, and posters and Einsatzzettel belong in the "collect at the end of
  the Ereignis" habit.

- **Ein «Rapporte»-Rückstand in der Fusszeile.** A pill next to the other footer sheets counts
  the completed Schadenplätze that still have no filed Schadenplatz-Rapport, and opens a list
  split into **Offen** (oldest first, because the oldest is the one nobody will remember) and
  **Erfasst** (newest first). A row jumps straight to its incident. The same gap is already on
  the Ereignisseite; this is it where the work happens, on the board, without changing pages.

- **«{n} Geräte vor Ort» am Kopf der Material-Leiste.** Material a crew left standing somewhere
  is otherwise invisible on the board – it is neither free nor obviously in use. The roll-up
  names each unit, the address it is standing at and since when, oldest first, and clicking one
  opens that incident. Only shown when there is something to show.

- **The board keeps the layout you gave it.** Folded sidebars, the side panel and a dismissed
  setup checklist survive a reload, per device. Closing a sidebar you never use was, until now,
  a thing you did again after every refresh.

- **Die App spricht Französisch – Français steht jetzt in der Sprachauswahl.** `fr.json` covered
  2604 of German's 2661 keys, and the picker's gate is *complete* coverage, not *some*: 96 %
  translated showed up as no French at all. The 69 missing keys are translated, 12 dead ones
  dropped and three corrected where the German had drifted since; both catalogues now stand at
  2669 leaves. Terminology follows what the file already established – Schadenplatz = *place
  sinistrée*, Reko = *reconnaissance*, Auftrag = *mission*. The in-app help page has a French
  version too.
  Language is chosen **per device** (Einstellungen → Sprache, stored in the `NEXT_LOCALE`
  cookie), so two workstations on one Ereignis can disagree. Two honest limits: **everything the
  backend writes stays German** – PDFs, Excel exports, thermal print and API error details – and
  **no French-speaking firefighter has read the translation yet**. Italian is registered but
  empty and therefore stays out of the picker.
  ⚠️ For contributors: a German key added without its French counterpart drops French out of the
  picker entirely. The two catalogues have to stay leaf-for-leaf equal.

- **Der Speicherplatz-Alarm löst jetzt wirklich aus.** «Datenbank (GB)» and «Foto-Limit (GB)»
  were editable limits in the settings whose check behind them always returned nothing – an operator
  configured a safeguard that did not exist, on a station box where the app, Postgres and the
  photos share one disk. The two are now measured, and deliberately **never summed**: compose
  puts the database and the photos on different volumes, so one combined number would mean
  nothing. A value that cannot be measured stays silent rather than reading as "plenty of room".
  Measured at most every 5 minutes, because the notification endpoint is polled by every open
  board; with both limits off, nothing is measured at all. The warning is a warning, not a
  critical alert – a full disk must not put a dialog over the board during an Einsatz.
  **Setting a limit to 0 (or clearing the field) switches it off.** Until now the input rejected
  anything below 1 GB, so a limit could be set but never unset.

- **Die Bereitschaftscheckliste verlangt neu auch den Feld-Link.** Sie führte drei
  anmeldefreie Links auf – Check-In, Reko und Alarm – und liess ausgerechnet den weg, den eine
  Mannschaft aus dem Magazin mitnimmt. Der `/feld`-Link ist derjenige, hinter dem der
  Schadenplatz-Rapport ausgefüllt wird; er hat den Papier-Fahrzeugrapport abgelöst. Ein Trupp,
  der ohne ihn losfährt, kann gar nichts melden ausser über Funk – und niemand merkt es, bis
  er vor Ort steht. Die Zeile verhält sich wie die drei anderen: **QR drucken**, solange ein
  Thermodrucker erreichbar ist, sonst **Link kopieren**.
  ⚠️ Zur Erinnerung, weil dieser Zettel jetzt öfter gedruckt wird: ein ungebundener
  `/feld`-Link ist ein Zugang zum **ganzen Ereignis**, keine Identität – wer ihn hat, kann als
  jeder Trupp darin lesen und schreiben. Die gedruckten Zettel gehören am Ende eines
  Ereignisses eingesammelt ([`docs/SETUP.md`](docs/SETUP.md) §7).

- **Standing lines from the Leitstelle can be dropped before they reach the board.** Divera
  appends the brigade's turnout order to every alarm («Ausrückeordnung: 1. TLF → 2. PIO»); it is
  identical on every incident, so it is noise on the board and in every printout, and it crowds
  out the «Details:» line that says what actually happened. Two settings now handle that: one
  drops whole lines by prefix, the other strips a **label** and keeps the line – needed since our
  own UI already writes «Meldung» as a heading, so «Meldung: Wasser dringt …» read as the word
  twice. Order is fixed and pinned by tests: whole lines go first, labels are stripped from what
  survives. Reversed, a «Meldung: -» – what the Alarmzentrale sends when there is no text –
  would become a bare «-» instead of disappearing.
  **Both lists ship empty**: «Ausrückeordnung» is one brigade's German fire-service vocabulary,
  and a station that has never heard the word must not find a rule quietly dropping lines from
  its alarms. A station enters what its own dispatcher sends, one prefix per line, and the next
  standing line Divera grows costs a settings edit rather than a release. Applied at all three
  ingest paths (webhook, poller, generic `/api/alarms`).
  The raw emergency text and payload are kept byte-for-byte – that is the record of what the
  Leitstelle actually sent, and it is what priority inference still reads, so filtering what an
  operator sees cannot quietly change how an alarm is classified. Incidents already on the board
  are left exactly as they are.

- **Eine falsche Adresse auf kp-rueck.ch landet jetzt irgendwo.** Bisher antwortete ein
  Tippfehler mit GitHubs eigener schwarz-weisser Seite: «file not found», und sonst nichts zu
  tun. `site/404.html` sagt neu, was los ist, und bietet Startseite, Demo und GitHub an.
  Zwei Dinge bestimmen die Form. GitHub Pages liefert **eine** Datei für **jede** unbekannte
  Adresse, in jeder Tiefe – deshalb sind alle Pfade darauf absolut: ein relatives
  `landing.css` lädt auf `/tippfehler` und fehlt auf `/fr/vieux-lien`, die Fehlerseite wäre
  also genau dort kaputt, wo jemand schon auf etwas Kaputtes gestossen ist. Und dieselbe Datei
  muss zweisprachig antworten, also stecken beide Sprachen darin: Deutsch sichtbar,
  Französisch versteckt, und ein Skript zeigt die, die das erste Pfadsegment nennt. Ohne
  JavaScript bleibt Deutsch stehen – die Basissprache der Seite, ein Ausfall kostet also eine
  Übersetzung und nicht die Seite.
  Sie wird **gebaut wie jede andere Seite**, aus `site/404.template.html` plus `notFound` in
  `content/<sprache>.json`: `build.mjs` kennt neu ein zweites Template, `--check` bewacht das
  Ergebnis mit, und eine weitere Sprache kostet hier gar nichts – sie fällt aus derselben
  Textdatei mit heraus. Anders als die Landingpage kann diese Seite aber **nicht** pro Sprache
  in einen Ordner gelegt werden, weil GitHub Pages für jede Adresse dieselbe Datei ausliefert;
  sie trägt darum alle Sprachen und wählt erst beim Anzeigen.
  Der Baustein stammt aus kp-front und ist dort zuerst gelandet – `build.mjs` ist in beiden
  Repos Byte für Byte dasselbe File und bleibt es damit auch.

- **Die Landingpage spricht auch Italienisch und Englisch.** `it` und `en` stehen neu neben
  Deutsch und Französisch, alle vier zu 197/197 Texten – die Sprachauswahl zeigt eine Sprache
  erst, wenn sie vollständig ist. Damit steht kp-rueck.ch dort, wo kp-front.ch schon war.
  Die Fachbegriffe sind von der Schwesterseite übernommen, statt zweimal erfunden zu werden:
  «Milizfeuerwehr» heisst auch hier *militia fire brigade* und *pompieri di milizia*.
  ⚠️ Die italienische Seite trägt denselben sichtbaren Hinweis wie die französische: **noch
  nicht von einer italienischsprachigen Feuerwehrperson gegengelesen**. Der Hinweis kommt weg,
  sobald das jemand getan hat. Die englische Seite trägt ihn bewusst nicht.
  Die Screenshots bleiben auf allen Sprachen deutsch – die öffentliche Demo ist es, und sie
  stammen von dort; nachgestellte Bilder wären eine Behauptung statt ein Beleg. Auch das steht
  auf der Seite, statt es zu verschweigen.

### Changed

- **The two WhatsApp-Nachrichten of the Checkliste have a row each, and «Bereitschaft» is
  called «Checkliste».** Standby and Einrücken went out at different moments – the first when
  the KP goes up, the second when the crew is actually called in – but shared one row with a
  picker between them, so ticking one hid the other and the row could only ever be completed
  once. They are separate steps now, one button each. The badge in the Fussleiste says
  «Checkliste», which is what is behind it.

- **`just stop` and `just clean` are now `just dev-stop` and `just dev-clean`.** Both act on
  the development stack, and both were described in `just --list` as "stop all services" and
  "stop all services and DELETE ALL DATA". A station operator who installed `just` for the
  offline-tiles step had no way to read those as developer recipes, and `stop` had no
  confirmation prompt. **If you have either in a script or a habit, rename it.** The station's
  verbs are `just up` / `just down`.

- **`.env.example` puts everything a first install must get right in one block at the top.**
  The labelled *Required* section held five secrets, while `CORS_ORIGINS` – equally required,
  and the one whose failure mode is a board that loads and then fails at everything – sat sixty
  lines further down, below a 35-line essay on backup retention that nobody needs on evening
  one. The required block now carries the five secrets *and* `DOMAIN` / `HTTP_PORT` /
  `CORS_ORIGINS`, with a two-line decision at the top so the reader answers one question
  instead of three. Everything else moved below a visible divider. `POSTGRES_PASSWORD` ships
  empty like the other four rather than with a working-looking placeholder – in a file where
  every other required line is blank, a filled one reads as already done.

- **`HTTP_PORT` was documented as "ignored when DOMAIN is set". It is not.** It is the host
  side of `"${HTTP_PORT:-8080}:80"`, so with the shipped default and a domain configured,
  **nothing on the host listens on port 80**: `http://your.domain` is refused outright, and
  Let's Encrypt's HTTP-01 challenge has nothing to answer on. With a domain, set it to 80.

- **Der Einsatzbericht sieht aus wie der Einsatzrapport aus KP Front.** Eine Nacht kann
  zwei Dokumente hervorbringen, und die sahen aus wie aus zwei verschiedenen Produkten.
  Der Bericht übernimmt die Palette des Rapports (Tinte, gedämpftes Grau, hellgraue
  Tabellenköpfe); das satte Rot, das jede Tabellenkopfzeile füllte, ist weg – auf einem
  Dokument, das grösstenteils aus Tabellen besteht, waren das drei alarmfarbene Bänder
  pro Blatt. Der einzige warme Akzent ist der ÜBUNG-Marker. Dazu eine durchgehende
  Gliederung: jede Ebene wird von genau einer Funktion gebaut, jeder Abschnitt hat Titel,
  Linie und eine Zeile, die sagt, was darunter steht, und der Schadenplatz-Rapport ist
  neu als eigene Ebene erkennbar statt in derselben Schrift wie die Felder des Einsatzes
  darüber. Das Ereignis ist die Überschrift, «Einsatzbericht» die Zeile darüber.
  Neu am Schluss: **Unterschriften** – Ort/Datum plus Einsatzleiter und Kommandant, die
  gleichen zwei Rollen in derselben Reihenfolge wie im Einsatzrapport.

- **Der Bericht druckt nur noch, was passiert ist.** Bisher stand bei jedem Einsatz
  Kontakt, Merkmale, Personal, Fahrzeuge und Material – auch wenn es zu allen fünf nichts
  zu sagen gab. Auf einer Sturmlage waren das 188 Gedankenstriche, zwei Seiten bestanden
  aus nichts anderem. Leere Felder entfallen ersatzlos; übrig bleiben 14 «–», und die sind
  echte Zeitbereiche. Ebenfalls weg: die Spalte «Benutzer» im Einsatztagebuch und das
  «(demo-editor)» hinter jedem Statuswechsel – wer was geklickt hat, beantwortet das
  Audit-Log, das ohnehin daneben exportiert wird. Die Herkunftszeilen von Reko und
  Rapport («Erfasst von … (Feld)») bleiben, das ist keine Bedienspur.
  Dazu Wortarbeit: «Eingesetztes Personal» heisst «Personal», «{Name} freigegeben» heisst
  «{Name} vom Einsatz abgezogen», und die Reaktionszeiten stehen durchgehend als `h:mm`.
  Unter dem Strich: 12 Seiten werden zu 10.

- **One «Drucken» sheet instead of three buttons, on the key `D`.** Thermodruck, the A4
  Statusdruck and the file exports (Bericht-PDF, Lageblatt, Audit-XLSX) were three separate
  footer entries that each answered the same question – *how does this get onto paper?* They
  are now one footer sheet with three columns, opened from the footer, from `Cmd/Ctrl+K` or
  with **`D`**. The mobile bottom bar loses its separate "Thermo" entry for the same reason.
  ⚠️ **`D` was already bound, to «Seitenpanel auf Detail schalten»** – and that binding was
  dead: it was gated on the panel already being open, and the panel has had only `detail` and
  `collapsed` since the map mode went, so it set `detail` on something that was already
  `detail`. Nothing is lost except the muscle memory of anyone who kept pressing it. `I` / `\`
  still toggles the side panel, `K` still switches it to the map.

- **The Kanban search finds an Auftrag by its name.** `matchesIncidentQuery` only ever saw the
  incident, and an incident carries a `groupId`, not the route's name – so typing the name of a
  route matched nothing, on the board and on every other surface that filters incidents. Both
  search helpers now take the group lookup, so the route name is part of what a card matches on.

- **The display top bar answers `s` and `/`**, with the `S` hint on the field, the same two keys
  as the board – somebody who walks from the KP over to the wall screen does not have to learn a
  second habit. It stays silent while a field has the caret or a dialog is open: on a screen
  running unattended, a stray keystroke must do nothing at all.

- **`/display/board` is the board, not a second design of it.** The wall screen used to render
  its own card, so it silently lagged behind the one on the board: no Reko person, no Rapport
  marker, no crew or material names, no Melder, no Abholung, resources at the bottom and the
  Auftrag above the Meldung. It now renders the same card as the command post with the controls
  taken off, in the same order, and its detail shows the crew's Funkmeldungen – which reached
  the board while the wall beside it stayed silent. The shared Viewer-Link board was a third
  rendering again, showing only vehicles; it is the same card now too.
  **The wall no longer follows the operator's «Ansicht».** Kompakt exists so an operator can fit
  more cards on a board they *work* in; a wall exists to be read from across the room. The
  preset is per device and the display page has no control to change it, so a wall PC left on
  Kompakt showed nothing but addresses and nobody standing in front of it could put that right.

- **«Feld meldet beendet» moves the card to BEENDET / RÜCKFAHRT and stops there.** It used to
  open the whole completion flow – material decisions, gates, a dialog – which asked an operator
  to finish an incident whose crew is still driving home. Rückfahrt *is* the state the field
  just reported, so the move alone is the honest answer: the question is answered by the card
  being in that column, which is also why the answer now survives a reload. A crew that needs a
  lift back reports an **Abholung**, and that arrives as its own banner rather than as another
  prompt about this incident.

- **The incident detail has one action bar, and the ⋯ menu is gone.** The menu had been reduced
  to a single «Löschen» – a button behind a button – and it opened downwards into the board
  footer, where it was clipped. Every action now sits on one footer bar; in the 420 px side
  panel the icons stand alone and the label arrives on hover. **Abholung** is a banner beside
  the Feld-Meldung instead of a chip in the title row, both above «Status ändern» in the modal
  and directly under the tabs in the panel. «Abholung erledigt» no longer raises a success toast
  – the operator pressed the button and confirmed it; only a failure has something to say.

- **The card reads as three sections, and shows one time instead of two.** Kopf/Meldung,
  Ressourcen and Reko, separated by two rules and one 12 px rhythm, with the rule belonging to
  whichever block opens a section – so a section that renders nothing cannot leave a line above
  nothing. Einsatzart and the time share a row, and the time row now shows **only the mode that
  is actually selected**: picking «In diesem Status» used to print the start time beside it,
  answering a question nobody asked and crowding out the Einsatzart. The start time is one click
  away in the dropdown, which lists every mode's value anyway.

- **The board runs to the window edge.** The right edge no longer reserves an empty column for
  the reopen tabs: both are positioned out of flow, the way the Personen-Leiste's tab on the
  left always was. The detail opener sits in the top corner rather than beside the sidebar
  chevron.

- **Ein Wort pro Sache – die deutschen Bezeichnungen sind vereinheitlicht.** Material was called
  four different things (Mittel / Material / Gerät / Einheiten) while «Mittel» was *also* the
  label for medium priority, so one word meant both a resource and an urgency. Sharpest case: a
  dialog headed «Material vor Ort oder ins Magazin?» over a body reading «Entscheide pro
  Mittel». **Material** is now the category, **Mittel** is priority only, and a single countable
  item is a **Gerät** – «3 Geräte noch vor Ort» is what a crew says.
  In the same pass: «Einsatz» named both the whole thing and one of its seven columns, so a card
  could be an Einsatz in Einsatz – the column is **«Im Einsatz»** now. Aufgebot and Alarm are
  separated (the footer's «Alarm» is the *inbound* intake link, the opposite direction). Five
  names for the Reko report collapse to **Reko-Bericht**, and Personal / Personen / BESATZUNG to
  **Mannschaft**. About 20 strings gained real plural rules, replacing «Fahrzeug(e)» and
  «1 Trupps» – including a typo inside one, which rendered «Einsatze» in exactly the branch
  operators see. French mirrors every change.

- **Die Kartenränder bedeuten überall dasselbe.** Two screens hang on the same wall and
  disagreed: the coloured left edge of a card meant **priority** on the board and the share
  board, but **status** on the status display – the same stripe, two meanings, side by side in a
  command post. The edge is priority everywhere now. The status page loses nothing: rows stay
  grouped by status in board order, each group header names it in words and carries the board
  column's tint, and every row gets a status dot in that colour, so a row scrolled away from its
  header still says which column it is in. Low priority was also grey on two surfaces and green
  on all the others; there is one colour table now.

- **Spaltenköpfe sind wieder Grossbuchstaben, aber leiser.** The board's column headers had been
  set in caps deliberately; a cleanup removed it. They are back – as small spaced caps in muted
  grey, not at card-title size. A column header names a place, a card header names an Einsatz,
  and when both were drawn the same the eye stopped finding the column boundaries.

### Fixed

- **An unreachable printer no longer burns the job's retry budget.** *(Shipped in 0.6.0 but
  missed in these notes when it was cut.)* The agent has long distinguished «the printer did not
  answer» from «the printer refused the job», but the backend dropped that field and counted
  both against the three attempts – so a printer that was merely rebooting killed its jobs in 90
  seconds. Unreachable now bounds by TTL instead of attempts, and a successful **fallback print
  surfaces as a warning – «Auf Ersatzdrucker gedruckt»** – because paper coming out of the wrong
  machine is something the operator has to know, not an ordinary success toast.

- **The left sidebar's collapse handle was painted over by the board.** Both handles straddle
  the inner edge of their sidebar, so half of each hangs over the board – and `backdrop-blur`
  makes an aside its own stacking context, which means the handle's own `z-20` could not lift
  it past a *sibling*. The board block follows the left sidebar in DOM order and has an opaque
  background, so it covered that half; the right handle only ever looked right because its
  aside comes after the board. Both asides now carry `z-10`, so neither depends on which side
  of the board it happens to sit.

- **The two WhatsApp-Vorlagen in Einstellungen → Alarmierung could not be saved.** The page
  offered a Textarea for each, and every save answered 404 behind a generic «Speichern
  fehlgeschlagen» – the keys were never on the backend's allowlist, so a station that reworded
  its Standby-Info kept getting the shipped default back. Same class of bug as the one that
  once made the offline-map switch unsettable; the test that ties the settings page to the
  allowlist now names these two as well.

- **A deployment with a domain could serve login cookies without `Secure`.** The cookie policy
  was inferred from `CORS_ORIGINS` being plain `http://`, on the reasoning that a wrong value
  breaks every API call and so cannot stay wrong. That reasoning does not hold on the compose
  stack, where everything is served through Caddy on one origin and browser requests are
  same-origin: a stale `CORS_ORIGINS` there has no symptom at all. So a hand-edited `.env` that
  set `DOMAIN` and left `CORS_ORIGINS` at its localhost default produced a public HTTPS board
  handing out cookies without the flag, silently. `DOMAIN` now reaches the backend and settles
  it: a domain means TLS, whatever the origins say, and the mismatch is logged with both values
  because it is still a misconfiguration worth fixing.

- **An Excel `replace` could wipe more than the balance sheet admitted.** Aufträge own their
  resources on a second polymorphic table (`incident_group_assignments`), which was neither
  counted nor blocking – so a squad assigned to a route did not stop a replace and did not
  appear in the preview. Deleting personnel or vehicles also cascades into event check-ins,
  Spezialfunktionen and alerting-account links, which do not dangle but disappear. All of it is
  counted now, blocking where it should block, and shown as two distinct kinds of loss.

- **Twelve settings `.env.example` documents at length did nothing at all on a compose
  deployment.** Compose reads `.env` for *interpolation*; a variable only reaches the backend
  if the compose file also hands it over, and `SSO_EDITOR_ALLOWLIST`, `KP_TELEMETRY_ENABLED`,
  `KP_TELEMETRY_DSN`, `AUDIT_RETENTION_DAYS`, `AUDIT_CLEANUP_INTERVAL_HOURS`, `MASTER_TOKEN`,
  `TRUSTED_PROXY_COUNT`, `WS_REQUIRE_AUTH` and the four `LOGIN_*` had fallen off that list.
  Every one failed silently and in the permissive direction. `SSO_EDITOR_ALLOWLIST` was the
  worst of them: `SETUP.md` tells you to set it "or nobody who signs in with Microsoft can
  change anything", and setting it produced exactly that symptom anyway – with the document
  having already pre-empted the one hypothesis that would have led you to the truth. A
  privacy-conscious station setting `KP_TELEMETRY_ENABLED=0` was reading a promise the compose
  path did not keep. The backend now receives the whole `.env`, so a hand-maintained list
  cannot drift again, and a test fails if a documented variable stops reaching a real setting
  or if a documented default stops matching the code – which it immediately caught for
  `LOGIN_FAILED_WINDOW_SECONDS` (the template said 300, the code has always used 900).

- **The shipped defaults made browser login fail on a plain-HTTP LAN, silently.** `DOMAIN`
  empty means Caddy serves plain HTTP; `AUTH_COOKIE_SECURE` blank meant the backend still
  marked login cookies `Secure`; and a browser drops a `Secure` cookie on `http://`. Login
  returned 200 and bounced straight back to the form, with no error on screen and none in the
  log. The cure was `SETUP.md` §7 item 3 – a section called "the things that bite", which by
  construction you read *after* being bitten. The backend now works it out from
  `CORS_ORIGINS`: an all-plain-`http://` origin serves the cookie without the flag, and says
  which way it decided in the boot log. `AUTH_COOKIE_SECURE` stays as an explicit override in
  either direction. **Do not mix `http://` and `https://` in `CORS_ORIGINS`** – one `https://`
  entry re-arms `Secure` for everyone, which is how a station that adds a new domain alongside
  its old LAN address locks out the LAN address.

- **Offline map tiles went blank for anyone browsing their own box at `localhost`.** The
  tile URL was chosen by hostname, so a station running the stack on one machine and opening
  `http://localhost:8080` on that same machine sent tile requests to
  `http://localhost:8080/styles/…` – which is Caddy, which routes anything that is not `/api`,
  `/socket.io` or `/tiles` to the frontend. Tiles 404'd and the map stayed empty, while the
  identical stack reached by LAN IP worked. The discriminator is now the development server's
  port, not the hostname.

- **`TILES_NAME` never reached the tileserver.** A station that set it got tiles written under
  its own name and a container still looking for `basel-landschaft.mbtiles` – so offline maps
  silently stayed on the bootstrap placeholder after a successful 15-minute generation.
  Relatedly, `just tiles-status` and `scripts/download-tiles.sh` read `HTTP_PORT` from the
  shell instead of `.env`, so on the recommended domain setup (`HTTP_PORT=80`) both probes
  missed and a healthy tile server was reported as not responding – at the exact step the
  guide uses to confirm the tiles landed. `just tiles-status` also only checked for HTTP 200,
  which the bootstrap placeholder answers too, so it claimed real tiles where there were none.

- **`docs/OFFLINE_MAPS.md` was a development document handed to production operators.** Every
  verification and troubleshooting command in it – the health URL, the tileserver UI, the
  container name – existed only on the `just dev` stack, and each failure read as "the tiles
  did not install". It also stated that offline tiles were development-only, while the
  production compose stack has shipped a tileserver behind `/tiles` all along.

- **Two startup log lines sent operators after the wrong thing.** One announced that the print
  endpoints were "unauthenticated" when `PRINT_AGENT_TOKEN` was unset – they answer `403`, and
  it is the one piece of documentation an operator cannot avoid, telling them they had an open
  attack surface on a public host. The other pointed at a "Settings → Alarmierung" screen that
  does not exist, for a secret that is masked in the API and can only be set in `.env` or read
  back with SQL.

- **`docker compose --profile printing up -d` deleted your nightly backups.** Compose treats
  `COMPOSE_PROFILES` as the default value of `--profile`, so passing the flag *replaces* the
  list rather than adding to it – switching off the `backup` profile that `.env.example`
  ships. A sidecar that was never created cannot report itself unhealthy, which both guides
  call the one backup failure with no signal at all. Every place that taught the flag now says
  `COMPOSE_PROFILES=backup,printing` instead, and `docs/PRINT_AGENT.md` has the compose
  instructions it was being linked to for and never had.

- **Fünf Fehler im Einsatzbericht, gefunden beim Ausdrucken statt beim Lesen des Codes.**
  Ein roher Enum stand auf dem Papier («Stromversorgung: available») – das UI übersetzt die
  Reko-Antworten, der PDF nicht, ein archivierter Bericht hätte irgendwann
  «emergency_needed» gesagt. Die Status-Aufschlüsselung war nach dem rohen Schlüssel
  sortiert und damit in einer Reihenfolge, die für den Leser keine ist; sie folgt neu dem
  Ablauf des Boards. Zwei Spaltenköpfe brachen mitten im Wort («Eingegang / en»); sie
  heissen «Eingang» und «Ende», und die Spaltenbreiten sind neu gemessen statt geschätzt.
  `SimpleDocTemplate` polstert seinen Frame mit 6 pt pro Seite, was in der Inhaltsbreite
  fehlte: jede volle Tabelle war 12 pt breiter als ihr Frame, ragte rechts über die
  Abschnittslinien hinaus, und eine Zeile, deren Inhalt eine Neuberechnung erzwang, sprang
  6 pt aus der Labelspalte. Und die Übersichtstabelle behauptete im Docstring zwei Spalten,
  die sie nie hatte.

- **Die Anwesenheit stimmt jetzt auch in der Antwort, nicht nur im Filter.**
  `GET /api/personnel/?checked_in_only=true&event_id=…` lieferte genau die anwesenden Personen
  und schrieb bei jeder einzelnen `checked_in: false` — der Filter war längst auf
  `event_attendance` umgezogen, das Antwortfeld noch nicht. Die drei Felder
  `checked_in` / `checked_in_at` / `checked_out_at` werden neu aus der Anwesenheit **des
  gefragten Ereignisses** aufgelöst, an jeder Stelle, die Personal in einem Ereignis-Kontext
  ausgibt (Board-Roster und Viewer-Board). Ohne `event_id` sind sie leer, weil Anwesenheit
  ausserhalb eines Ereignisses keine Aussage ist.
  ⚠️ Migration `c7e4a1b9f082` **entfernt** dazu die Spalten `personnel.checked_in`,
  `checked_in_at` und `checked_out_at` samt Check-Constraint und Index. Sie wurden seit dem Tag,
  an dem `event_attendance` kam, nie mehr geschrieben — es geht nichts verloren, und eine Spalte,
  die immer «niemand ist da» antwortet, ist schlimmer als keine. Läuft automatisch beim Start.

- **Eine Aushilfe, die man im Fahrer-Dialog erfasst, ist danach auch auf dem Board zu sehen.**
  Der Check-in lief über einen frisch erzeugten öffentlichen Check-in-Link; scheiterte er, wurde
  der Fehler in die Konsole geschrieben und die Person trotzdem als Fahrerin gesetzt — die
  Personalliste blieb «Keine Personen verfügbar». Der Check-in geht neu über die eigene Tür des
  Editors, und ein Fehlschlag wird gemeldet statt verschwiegen.

- **Der Fahrer-Dialog passt auf einen Laptop-Bildschirm.** Mit offenem «Person hinzufügen» wuchs
  er über den unteren Rand und legte sich über die Fussleiste; auf 1440×760 war der Titel oben
  abgeschnitten und «Schliessen» unten nicht mehr erreichbar. Er ist neu auf die Fensterhöhe
  begrenzt, die Personenliste scrollt darin.

- **Die Check-in-Antworten führen die Tags mit.** `tags` war im Schema deklariert und wurde nie
  gefüllt, also kam jede Person aus dem Check-in ohne ihr «F» zurück.

- **The selection outline stopped vanishing on exactly the cards that matter most.** Selection
  was drawn as a ring, and the `priority-high-pulse` animation sets `box-shadow` in its
  keyframes, which wipes out every `ring-*` and `shadow-*` utility – so on a high-priority card
  you could not see which one you had selected. It is a full-strength neutral outline now.
  Hovering a card no longer strips its priority colours either, and low priority closes its left
  border instead of making it transparent, which had punched a light gap into the card outline.

- **Folding a column scrolls it back into view in both directions.** Unfolding worked, folding
  did not: the folded strip and the open column are two different elements, so the ref that
  survived the toggle pointed at the unmounted one. The scroll is done by DOM query now.

- **A toast is usable over a dialog.** Radix locks the page with `pointer-events: none` on
  `<body>`, sonner portals into `<body>` and set no value of its own – so a toast raised while a
  modal was open was drawn on top of it (z-index 999999999 against 50) and could be neither
  dismissed nor clicked. Its action button was unreachable at the exact moment it was offered.

- **Meldung und Notizen wachsen wieder mit ihrem Text.** `DENSE_CONTROL`'s `h-7` was beating the
  textarea's own field-sizing, so a long Meldung was typed into a one-line box. In the same
  pass: the Funkmeldung rows keep one height whether they are toggled or not (the block no
  longer jumps as answers come in), the Einsatzort icons sit on the line, and the address
  suggestions stopped rendering at body size.

- **Ein zugeklapptes Seitenpanel bleibt zugeklappt.** `usePersistedState` tracked "has the
  stored value been read" in a ref: the read effect flipped the flag synchronously, the write
  effect ran in the same flush and persisted the fallback *over* the stored value, and
  StrictMode's second read picked that up – so a sidebar you closed came back open. Covered by a
  regression test that runs under an explicit `StrictMode`.

- **Die Glocke behauptet nicht mehr, alles sei in Ordnung, wenn sie den Server nicht erreicht.**
  A failed notification fetch was indistinguishable from an empty list, so the panel said «Alles
  ist in Ordnung» while the backend was unreachable. The honest answer is "I cannot tell", and
  that is what it says now – with one sticky toast instead of the dozen a minute a failing poll
  would otherwise raise on top of an outage.

- **Reko-Gefahren verschwinden nicht mehr fünf Sekunden nach dem Aktualisieren.** The two board
  load paths each carried their own copy of the danger derivation and the polling one had lost
  Brandgefahr: a Reko whose only hazard was fire showed its chips on a manual refresh and dropped
  them at the next poll – on the card, the wall display and the mobile warning triangle. One
  derivation feeds both now. A card whose danger *changed* (Einsturz → Brandgefahr) also kept
  showing the old chip, because the repaint check compared how many dangers there were rather
  than which. Same class of bug fixed for a renamed Reko person, the Nachbarhilfe note and the
  vehicle call signs, all of which are drawn on the card and none of which were compared.

- **Ein 3-px-Zucken auf einer Karte gilt nicht mehr als Umsortieren.** The board wrote a new
  order to the server for a mouse twitch. "Did anything actually move?" is now answered before
  anything is saved.

- **Die Wandanzeige zeigt wieder alle Spalten.** Below 1800 px the display board's column width
  floor pushed columns off-screen – 508 px of them at 1280, so BEENDET/RÜCKFAHRT and
  ABGESCHLOSSEN were simply not there. A wall screen has no mouse, so scrolling sideways was
  never a recovery. Cards get narrower instead; nothing changes at 1920. In the same pass: any
  banner (stale data, truncation) used to push the bottom chrome exactly its own height off the
  screen, and a fresh kiosk profile had no way to pick an Ereignis – the picker lives on
  `/display`, not in the wall header, because a control that changes what a whole room is
  watching should not sit one stray click from the board.

- **Ein Viewer stolpert nicht mehr über den Rapport.** Anyone opening an incident with a
  read-only account got «Rapport konnte nicht geladen werden.» plus two error toasts, every
  time: the detail always mounted the Schadenplatz-Rapport section, whose endpoint is
  editor-only because it holds citizen data. The Reko report, the Funkmeldungen and the Verlauf
  stay visible – those are open to any signed-in user.

- **Eine auswärtige Adresse zeigt ihren Ort, nicht zweimal ihre Strasse.** A raw address came out
  as «Bahnhofstrasse 12, Bahnhofstrasse»: the formatter took the component after the street as
  the town, but the geocoder puts the house number first when there is one. For a Nachbarhilfe
  incident the town is the one thing that has to be right. Two more defects fell out of it – the
  country test never matched the multilingual «Schweiz/Suisse/Svizzera/Svizra», so the whole
  string leaked onto the card, and an address with no town repeated the street. Known limit,
  written down in both copies: a canton without districts whose name differs from its town
  (Carouge GE, Baar ZG) still shows the canton.

- **Enter tut wieder das, was das fokussierte Element bedeutet.** Merely *resting* the pointer on
  a card made the board eat `Enter` – with the Karte link focused, Enter opened the hovered card
  instead of following the link. On a dense board the pointer is over a card most of the time, so
  Enter was effectively dead for the whole keyboard UI. Related: map shortcuts fired underneath
  open menus and dialogs (`l` toggled Labels while the menu's own typeahead moved the selection),
  and `b` toggled the notification sidebar under an open user menu. And the command palette
  advertised `D` twice – the side-panel command it named has no key bound to it any more, so the
  stale hint is gone while the command stays.

- **Ein Doppelklick kann ein Ereignis nicht mehr zweimal löschen.** Measured: a double-click on
  «Dauerhaft löschen» fired two deletes, and on «Archivieren» two archives. Delete takes every
  incident under the event with it and has no undo. The confirm button now disables with a
  spinner on the first click, Cancel disables with it, and the dialog refuses to close while the
  request is out – otherwise Esc dismisses it and the whole thing can be fired again.

- **Eine grosse Mannschaft begräbt die Karten unter sich nicht mehr.** A card with 30 crew
  measured 771 px, so its own header scrolled away and every card below it became unreachable.
  Crew and material cap at six chips with a «+N weitere» that opens the detail: 771 px → 355 px.
  Four more things in the same pass: the sidebars claimed «0/0 verfügbar» while still loading
  (asserting there is no crew and no material) and blanked the list on a search that matched
  nothing while the footer still read «10/17» – both are now honest, with a named empty state
  and a reset; a fresh station's material sidebar was just an empty box and now points into the
  settings; the Auftrag row on a card crammed 107 px of text into 49 px with no way to recover
  it by hovering, and takes two lines now; and the footer strip dropped Rapporte, Drucken,
  Übungs-Steuerung and Ansicht off its right edge whenever the notification sidebar was open –
  whatever does not fit moves into an overflow menu, verified from 1024 to 2560 px.

- **Vier Stellen in der Dokumentation, die einem Selbst-Hoster einen Abend oder einen Fehlkauf
  gekostet hätten.** The in-app help said the thermal printer is **58 mm** – it is **80 mm**
  (48 characters in Font A, verified on the machine), and a station buying from that sentence
  would have bought a printer that wraps every line. The same help described a six-column
  workflow ending in an «Archiv» that does not exist: there are **seven** columns, and
  archiving happens on the *Ereignis*, not on a single incident. It also still documented a
  «Meldung» switch and a map mode in the side panel, both of which the «Ansicht» menu and the
  separate map page replaced. And [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) called the
  Viewer, Check-In and Reko tokens "long-lived" when all three last **24 hours**, gave the login
  token 24 h when it is **8 h**, and omitted the two 30-day tokens (Alarm and Feld) entirely –
  that is the table somebody reads to decide who gets which link, so it now lists every token
  with its real lifetime.

- **Die Testsuite ruft nicht mehr den produktiven GPS-Server an.** Anybody running `pytest` with
  a populated `backend/.env` was making live requests to the station's Traccar box on every run.
  The suite now blocks real outbound sockets outright, so a test can neither depend on the GPS
  server being up nor add load to it.

- **Jeder Einsatz auf dem Board zeigte «Oberwil (BL)» – die Ortschaft, die der Formatierer
  entfernen soll.** Two reasons, both invisible against the addresses it had been tested on.
  Home-city matching normalised away a *postcode*, so «4104 Oberwil» matched «Oberwil, BL» while
  «Oberwil (BL)» and «Oberwil BL» did not – the brackets and the bare suffix defeated the
  comparison. And Divera delivers the town **before** the street, the inverse of the Nominatim
  shape the ordering logic was written for, so even a recognised town was read the wrong way
  round. Canton abbreviations are now recognised from the list of 26 as a standalone trailing
  token, and the street – identified by carrying its own house number – leads the output, with
  everything else following in the order it arrived. Where that is ambiguous (no house number
  anywhere, or two components carrying one) the address is passed through untouched: an
  unformatted address is untidy, a mangled one sends a crew to the wrong place.
  The canton is compared rather than discarded, so «Oberwil BE» – a different municipality – is
  no longer swallowed by a home city of «Oberwil, BL», and a foreign town keeps its canton.
  Fixes 9 of the 18 addresses in production and leaves the other 9 byte-identical; two were
  losing data outright («Oberwil (BL), Grenzweg 1, BLT Tramdepot» rendered without its street).

- **Eine Mannschaft zu Fuss liest sich auf dem Handy nicht mehr als «Keine Fahrzeuge
  zugewiesen».** The phone's incident sheet had no notion of «Zu Fuss», so a crew that walked to
  the address rendered as having no vehicles – not a missing detail but the opposite of the
  truth, on the surface people read when they are away from the board. The empty line is now
  gated on both facts. The sheet also dropped the driver-stay marker the board and the wall carry
  per vehicle, which decides whether that vehicle can be moved and changes without the incident
  changing; it is now shown there too, as state only – the toggle stays where the operator is
  actually running the board. Extracted as `DriverStayGlyph` rather than hand-rolled a third
  time: the two existing copies had already drifted, drawing «zurück» on the board and nothing on
  the wall for an assignment carrying no answer. Nothing is the honest reading, so that is what
  the shared one does.

- **`K` erreicht die Karte auch bei eingeklappter Seitenleiste.** The key navigates to `/map`,
  but was still gated on the side panel being open – a leftover from when it switched that panel
  into a map mode that no longer exists. So with the panel collapsed it did nothing at all,
  silently, while the command palette went on advertising it. The hint was right; the binding was
  wrong. `K` still stands down while typing, under an open menu and under a modal.

## [0.5.0] – 2026-08-08

> ⚠️ **Operator action for anyone running the Divera webhook without a secret.** It now answers
> `403` instead of accepting the alarm. Set `ALARM_WEBHOOK_SECRET` in `.env` before updating —
> see the Security section below and [`docs/ALARM-INTEGRATIONS.md`](docs/ALARM-INTEGRATIONS.md).
> This is why the release is 0.5.0 and not a patch: the table above promises that a PATCH is
> always safe to take, and this one is not.

### Security

- **The Divera webhook accepted alarms when no secret was configured.** Both inbound alarm
  paths write to the same Lage, so both must answer the same way. They did not: the
  provider-neutral `POST /api/alarms` failed closed, while the Divera adapter guarded with
  `if webhook_secret:` — an unset **or emptied** secret skipped the check entirely and left an
  unauthenticated write endpoint open. `alarm_webhook_secret` is in the settings PATCH
  allowlist, so any editor could reach that state from the UI without meaning to.

  Both now go through one check and fail closed: **no secret configured → `403`.**

  ⚠️ **Breaking for a deployment that runs the Divera webhook without a secret** — it will
  start answering `403` until one is set. That is the intended direction: a station that has
  not configured a secret has not authorised anyone to create incidents on its board. Set
  `ALARM_WEBHOOK_SECRET` in `.env` (the environment wins over the database value) — see
  [`docs/ALARM-INTEGRATIONS.md`](docs/ALARM-INTEGRATIONS.md).

- **Stored credentials were readable through the settings API, and the sync target host was
  freely settable.** `GET /api/settings/` now masks secrets, and reading
  `alarm_webhook_secret` directly answers `403` — otherwise any signed-in user, including a
  pure viewer, could read the key that writes incidents onto the Lage.

- **Vehicle positions were readable without a session.** `GET /api/v1/traccar/{status,positions}`
  took no authentication and the router carried no dependency, so live positions were available
  to anyone who knew the path. Both routes now require a session. *(Shipped in the previous
  release; recorded here because it was never written down.)*

- **One header was enough to claim another IP.** The rate limiter and the audit log both
  trusted a client-supplied forwarding header, so per-IP limits could be evaded and audit rows
  attributed to an address of the caller's choosing. The client IP is now derived from a
  configured trusted-proxy depth. *(Also shipped previously and unrecorded.)*

### Added
- **The capability registry now shows what you *could* point at, not only what is switched on –
  starting with a published roster contract.** `GET /api/integrations` answered "which provider is
  active for alarms, alerting, personnel, vehicles". That is the right answer to the wrong half of
  the question: a provider nobody here has configured was not discoverable at all, so a domain with
  one integration read like a domain with one vendor. The response gains `known_providers`, every
  provider this build knows about, with `configured` and – the honest part – `implemented`.

  The first entry that needs it is **`roster-snapshot`**: some stations keep their personnel list in
  a municipal HR system, a cantonal register or a nightly script, and the answer to that is a
  published, versioned schema any station can point at any URL rather than an adapter per vendor.
  Both schema files ship here – [`docs/roster-snapshot.schema.json`](docs/roster-snapshot.schema.json)
  for the file, [`docs/roster-snapshot-outcome.schema.json`](docs/roster-snapshot-outcome.schema.json)
  for the report a run must produce, because a roster sync that quietly loses people corrupts every
  attendance figure afterwards and does so invisibly. Identities travel as `(provider, external_id)`
  pairs into `personnel_external_identities`; no vendor is named anywhere in the schema. It carries
  **no medical fields, ever** – no Untersuchung, no Tauglichkeit, no Impfung, and no free-form
  `metadata` map in which such a thing could arrive unnamed.

  **Nothing here reads a snapshot yet** – the entry says `implemented: false` and means it. The
  files are byte-identical copies of KP Front's, pinned by checksum on both sides: still no shared
  library, no import, no runtime coupling between the two products ([RUNNING-BOTH.md](docs/RUNNING-BOTH.md)
  is unchanged) – a shared *file*, kept in step by a test.

### Changed

- **The nightly E2E is green again, and it was never flaky.** It had failed every night since
  05.08 on one test. The page object selected combobox options as *any* button in the popover —
  but the search box grows a clear («X») button as soon as there is text, above the result list,
  so it clicked *that*: the query was wiped, no address was ever committed, and the create button
  stayed correctly disabled until the click timed out 30 s later. It was consistent rather than
  intermittent because CI *can* reach the geocoder, so the freetext fallback never appeared and
  the wrong branch always ran. Options are now pinned to the result list with a `data-testid`,
  the same reasoning that put `data-slot` on the role badge after `[class*="badge"]` matched
  nothing. Full suite: 155 passed.

- **Main's CI was red for three days.** `get_incident_assignments` resolves names by looping over
  three model classes; mypy joins them to their common declarative `Base`, which declares neither
  `id` nor `name`, so the blocking type-check subset failed on every push since 05.08. Annotated
  as `type[Any]` per plan 14's pattern 2. No runtime change.

- **The alarm keyword list existed twice in the estate, nothing compared the copies, and it was
  named after somebody else's alerting provider.** The map from an alert's Stichwort to an incident
  category, and the keyword list deciding which alerts are high priority, were written
  independently here and in KP Front – the same 19 title keywords, same order, same casing, arrived
  at twice – and had already begun to drift: this side knew `GASLECK`, the other did not. Both now
  read one checked-in data file, `backend/app/data/alarm_keywords.json`, vendored byte-for-byte
  into both products with a checksum pinned on each side, plus a new **`alarm-keyword-drift`** CI
  job here that diffs the file against KP Front's default branch.

  **Nothing in that file is Divera's**, which is why it is not called `divera_keywords.json`: the
  keywords are German fire-service words and the categories are the FKS Schadenkategorien. Divera
  is how those words reach *this* station – the delivery, not the definition – and naming a shared
  vocabulary after one deployment's provider made it look like a Divera feature to every other
  station. Same reasoning that retired `divera_id` in favour of `source`/`source_ref`. The Divera
  intake, poller, alerting adapter and access key keep their names: those genuinely are the Divera
  attachment.

  That job is the load-bearing half and it is worth being precise about why. The checksum test
  catches an accidental edit *on this side*; it never reads the other repository, so editing both
  copies and updating both hashes leaves everything green. Only the drift job compares the two
  checkouts – exactly the split the telemetry sanitiser already uses, and the reason both are kept.
  A shared package was the obvious alternative and was rejected: `RUNNING-BOTH.md` promises
  self-hosters separate databases, separate images, separate releases, no shared library and no
  runtime coupling. That promise is published. A test that catches drift keeps it; a library that
  removes the duplication would break it.

  **If you forked this repository, both cross-repo jobs now belong to you.** They used to be
  hardcoded to `feuerwehr-oberwil/kp-front`, so a fork inherited a check that compared its files
  against ours and went red with nothing explaining why. Both now read a single `SIBLING_REPO`
  variable at the top of `.github/workflows/ci.yml` – point it at your own KP Front fork, or set it
  to an empty string to switch both off. They **skip with a message**, never fail, when the sibling
  is unset or cannot be checked out; they still fail, loudly, when it is readable and the files
  actually differ. A check that goes green when it could not answer the question is worse than no
  check, because the green tick reads as proof.

  **Behaviour is unchanged** – the resulting maps are character-for-character what they were, order
  included. Two things deliberately stayed out of the shared file and are named in it rather than
  quietly unified: the **display labels**, because this app stores keys while KP Front stores German
  strings in the database and the two disagree on a capital letter, and the **matching rule**,
  because this app requires word boundaries on short keywords like `GAS`, `VU` and `LIFT` where KP
  Front matches substrings. Word boundaries stop `GAS` firing on *Gasse* – and also stop it firing
  on *Gasflasche*. Neither behaviour is unambiguously right, it decides which alerts come out high
  priority, and it is not a call to make unilaterally on the alerting path, so it is recorded in the
  shared file as a known divergence.

## [0.4.0] – 2026-08-01

Two threads. A review pass before publishing the repository more widely – the documentation checked
claim by claim against the code, four things promises the code did not keep. And a resiliency sweep
whose findings share one shape: the capability was built, it just did not engage by itself. Several
of the entries below are things that would have failed quietly, during an incident, with nobody
watching.

**Read this one before updating:** the incident status identifiers are now English and the board no
longer translates them (see *Changed*). Any script of yours that reads the API sees new values.

### Fixed
- **Two agents could print the same slip.** The claim was a read-then-write: `SELECT`, status check
  in Python, then assignment. Both agents passed the check, both printed. What prevented it until
  now was the prose rule "never run two agents" – and compose ships a second agent behind a
  `printing` profile, so the rule sat one flag away from being broken. It is now a conditional
  `UPDATE` with the status in the `WHERE` clause: atomic, and the loser gets a 409. This also
  brought the repository's first real concurrency tests; `asyncio.gather` had appeared exactly zero
  times in either suite. Against the old logic the five-agent case reports `[1, 1, 0, 0, 0]` – two
  winners, the same slip twice. The two-agent case stayed green throughout, which is a good
  explanation of why this went undetected for so long.
- **Six settings could not be saved, among them the offline-map switch.** `api/settings.py` checks
  every key against `DEFAULT_SETTINGS`, and `home_city`, `map_mode`, `map_style` and the three
  `firestation_*` values were not in it. The seed writes them, the frontend reads them in seven
  places, the settings page renders inputs for them – and every save answered 404 behind a generic
  "Speichern fehlgeschlagen". Among them `map_mode`: the control that exists for the internet
  outage. A contract break between two lists that five lines of test would have caught; those lines
  now exist, and they read the frontend source rather than a copied list, because a copy drifts
  exactly like the thing it is meant to secure.
- **Safari never saw "Verbindung verloren", and "Gedruckt" was a guess.** Three places where the
  client asserted something it did not know. Network errors were detected by *text*:
  `error.message.includes('fetch')` only matches Chrome's "Failed to fetch", so on Safari every
  offline request fell through to the generic re-throw – around 85 read sites silently changed
  contract depending on the browser. There was also no timeout: a dead-but-open TCP connection never
  rejects on its own, and one hanging GET was enough to wedge the polling loop permanently, leaving
  the board simply standing still. Now 20 s, chosen generously – a command post on a saturated
  uplink is slow but worth waiting for. And "gedruckt" only ever meant the bytes were in the socket:
  a TM-T20III with no paper accepts a short slip into its buffer, the write closes cleanly, the
  agent reports `completed` and the toast turns green with no paper in existence. The most likely
  printer fault is the one that reports success. Until the agent queries real paper status it reads
  "An Drucker gesendet". Thermal path only – kp-front's CUPS side knows real job status and keeps
  its wording.
- **The token displays showed hours-old situations as current.** `/display/status` and
  `/display/map` swallowed every fetch error with a bare `catch {}` and then re-rendered the last
  answer indefinitely. A backend that starts throwing 500s at 02:10 produces a display at 04:00 that
  looks entirely normal. On a screen nobody is standing in front of, that is the most dangerous
  thing this application can do – more dangerous than a crash, which is at least visible. Worse, the
  connection indicator polled an authenticated endpoint, so a token display never had a session, the
  call failed every time, and the icon sat permanently on red: the only warning these screens had
  was crying wolf. Escalation is now staged – quiet under 30 s, a restrained bar after that,
  unmissable from two minutes – and the content stays visible at every stage, because during an
  outage the frozen picture is still the best information in the room.
- **The audit log, photo uploads and the print queue were all unbounded.** The middleware logged
  every successful `/api/` call including GETs, and the board polls roughly every 5 s per client:
  two idle wall displays alone came to something like a gigabyte a year, a storm at ~90 req/s to
  several gigabytes a day, against a retention setting that reads "forever" – and on a station box
  the database shares that disk. Only mutations are logged now; the proof the log exists for is
  intact, what is given up is "who *looked* at what". Photos were read fully into memory *before*
  the size check, and `_validate_file_type` called a complete decode before anyone looked at the
  dimensions, so a legal 1.2 MB PNG declaring 20000×20000 pixels expanded to ~1.6 GB against a 1 GB
  limit. Dimensions are now checked after the header parse and before decoding. And print jobs never
  expired, so after a two-hour printer outage the agent emptied the entire queue at once – slips for
  long-closed incidents competing for paper with the incident still running. Board snapshots expire
  after 15 min, incident slips after 60; test prints never, because somebody is standing at the
  printer and a late arrival is itself the diagnosis. Expired jobs are marked `expired`, not
  deleted: "this was never printed" belongs in the record.
- **100 incidents per Lage was an invisible ceiling.** `GET /api/incidents` capped at 100 and no
  production caller passes a limit – not the board, the detail view, the context or the viewer path.
  At 200 incidents, 100 were arbitrarily invisible with no banner, no number, no hint of any kind; a
  bare array looks identical whether it is complete or truncated. And that is precisely the storm
  scenario this software exists for. The default is now 500 (the *maximum* stays at 500, a tested
  safety bound – the bug was the default everyone gets, not the ceiling nobody touches), and
  `X-Total-Count` reports the total before skip/limit so the board can say "Es werden X von Y
  Einsätzen angezeigt". Making the limit visible matters more than making it higher.
- **The backup could be switched off, and `just clean` deleted everything.** Three gaps of the same
  shape. The backup sidecar hangs off the compose profile `backup`, which has to be passed on every
  invocation – but `just stop` runs a plain `down` and the documented update path is a plain
  `docker compose up -d`, so both leave the sidecar uncreated, and a container that does not exist
  cannot report itself `unhealthy`. The one signal that backups are running was missing exactly when
  they were not. `COMPOSE_PROFILES=backup` in the `.env` takes the remembering out of the loop.
  `just clean` dropped the database and photos without asking, in dev and production alike,
  advertised as "removes volumes" which reads like clearing caches; it now requires typing `delete`.
  And nothing told anyone about an outage: `/health` does a real `SELECT 1` and answers 503, and
  Caddy already published it – built, but never mentioned to anybody. `DEPLOYMENT.md` §7 now does.
- **`X-Total-Count` was invisible to JavaScript, and two warnings rendered on top of each other.**
  CORS hides any non-safelisted response header unless it is named in
  `Access-Control-Expose-Headers`, so the truncation banner above could never appear on a
  split-origin deployment – which is exactly what a developer runs locally. Separately the staleness
  banner on `/display/map` was absolutely positioned over the map's own "N Einsätze ohne gültige
  Koordinaten" chip: two warnings rendered into each other, less legible than either alone.
- **The export error appeared in English while the German message sat dead beside it.**
  `err instanceof Error ? err.message : t('page.reportExportFailed')` looks like a fallback but is
  not one – `apiClient` always throws an `Error`, so the second branch never ran, and the operator
  got raw backend text in an otherwise German interface. The German message is now the title and the
  technical cause the description. Same for the audit export.
- **The Einsatzzettel carried the print time rather than its own.** The agent has stamped
  `printed_at` into the footer since the resiliency batch, so a slip that sat behind a dead printer
  cannot claim to be current – but the value was only set for board, test and QR jobs. The
  most-printed document of all, and the one with the longest TTL, fell through to `datetime.now()`
  in the agent: back into the exact error the stamp exists to prevent. `AUSFALL_SOP.md` leans on that
  footer to judge how current the paper picture is.
- **`updated_at` on settings came from two clocks.** Postgres stamped it on INSERT
  (`server_default=func.now()`), the service set it from Python on UPDATE. If the database runs in a
  container or on a managed host, the application clock lags and a changed setting lands *before*
  its own creation. It surfaced as test flake – failing five times out of five in isolation, almost
  never in a full run, because there the gap is wide enough to cover the drift. `onupdate` now
  handles it, using `clock_timestamp()` rather than `now()`: the latter is the transaction start
  time, so a row created and changed in one transaction would have kept its old stamp.
- **The demo banner kept the demo awake, and the proxy added a redirect to every call.** Two
  findings from the Railway cost analysis. The banner polled `/api/demo/status` every 30 seconds
  even in a tab nobody had looked at for hours – on its own enough that the demo backend and its
  database never went to sleep: 739,000 requests in 30 days. It now polls only while the tab is
  visible, and fetches immediately on return so the countdown is never stale. And the proxy appended
  a trailing slash to every path, while only 76 of 346 backend routes are declared with one: for the
  other 270 that cost a guaranteed 307 plus a second request on every single call.
- **An expired simulation drive sometimes disappeared only internally.**
- **The image-size guard no longer reads Pillow's mutable global.** `Image.MAX_IMAGE_PIXELS` is set
  at import and was read back at the two check sites – but any other import can reassign it, `None`
  included, which disables the decompression-bomb guard outright. The checks now compare against an
  own constant; Pillow's copy is kept in step so its own warning fires at the same threshold.
- **The telemetry veto in `PRIVACY.md` did nothing.** The page tells an operator to put
  `KP_TELEMETRY_ENABLED=0` in their compose file and promises it "outranks the settings page, so
  no later click can turn it on". `Settings` has no `env_prefix`, so the field actually bound to
  `TELEMETRY_ENABLED` and the documented `KP_` spelling matched nothing at all. Consent still
  defaults to off in the database, so nothing was ever transmitted — but a station that had
  *enforced* the ban per the documentation had enforced nothing. Both spellings are now accepted
  and `test_telemetry_env_veto.py` pins them.
- **A logout did not survive a restart.** The JWT blocklist was a process-local dict, so every
  revoked token silently became valid again on the next `docker compose up -d`, and a second
  instance never saw the revocation at all. It now lives in the `revoked_tokens` table, ported
  from KP Front where the same defect was fixed first. Migration runs automatically.
- **The print agent read the wrong field for KP Front jobs.** `protocols/front.py` asked for
  `job_type`, which is KP *Rück's* column name; KP Front sends `kind`. Every job therefore
  arrived as a generic `document` and its real kind was lost. Harmless so far only because the
  CUPS output that serves KP Front ignores the field — fixed before that stopped being true.
- **Commands from the README failed on a normal Linux host.** `just dev` — the first command a
  newcomer runs — called `docker-compose` (the v1 binary), which a box installed per Docker's own
  instructions does not have. `just stop` aborted on the production compose file's guards before
  it got round to stopping the dev stack. The offline-tile scripts hardcoded the *development*
  container name, so `just tiles-download` greeted production operators with "run `just dev`
  first" and `just tiles-status` reported a healthy stack as not running. Dependabot watched
  `/print-agent`, a path that has not existed since the agent moved to `tools/`, leaving the one
  component a station actually runs unmonitored.
- **The print agent could not be started from this repository.** `tools/print-agent`
  declared `requires-python = ">=3.9"` — which is real, and load-bearing: the bare-Raspberry-Pi
  CUPS install runs on Bullseye's system Python — while also pinning `pillow>=12.2.0`, which
  dropped 3.9. The two contradict each other, so every resolve failed and `just printer` died
  before it started. The ESC/POS extra now carries a `python_version >= '3.10'` marker: the
  security floor stays, and 3.9 keeps the path that needs no extra at all. `just printer` also
  set no `BACKEND_URL` (the agent refuses to guess one) and no token, so on a good day it
  would have stopped at the fail-closed 403 — both are now wired to the dev defaults, and it
  runs with `--extra escpos`, without which it would have authenticated, claimed a job and
  only *then* failed on the lazy import.
- **The QR slip printed a quarter-width code and a transliterated umlaut.** Found on paper at
  the station, not in a test. The code was fixed at 4 dots per module, justified in a comment
  as keeping a long JWT-bearing URL "within the paper width" — measured on the real printer,
  such a link comes to 49 modules, or 204 of 576 available dots. It was never near the limit,
  just small. The size is now fitted to the content and clamped at both ends, so a bare URL
  cannot eat the roll and absurd content still prints something scannable. The target is a
  judgement made on paper, not the maximum that fits: filling all 576 dots was tried at the
  station and read as a poster rather than as a slip, so it aims at ~50 mm — the measured
  check-in link goes from 204 dots (~26 mm) to 408 (~51 mm). The sizing sits in the stdlib `core` rather
  than in `formatters`, which imports escpos — so CI's bare-Python job can test it. And the
  slip said "Scannen zum Oeffnen" although the codepage is CP437, which has `Ö`, and the same
  file already prints `ÖLWEHR` and `EINSÄTZE`.
- **The dev compose stack could not print either.** Its print-agent had no `AGENT_TOKEN` and
  the backend no `PRINT_AGENT_TOKEN`, which is a 403 by design; and it still passed
  `POLL_INTERVAL`, the dead variable no version of the agent has ever read.
- **A split-origin deployment on a custom domain lost real-time updates without saying so.**
  The browser worked out where to open its WebSocket from build-time variables and, failing
  those, from the page's own hostname: `X.up.railway.app` → `X-api.up.railway.app`, and
  same-origin for anything else. Same-origin is right behind Caddy and wrong on Railway, where
  the frontend and the backend are two hosts — so a Railway install on a custom domain connected
  to nothing, fell back to polling every five seconds, and reported no error at all. The server
  now hands the browser its runtime `API_URL` — the same variable the `/backend-api` proxy
  already uses — and that outranks every guess, so a domain name no longer decides whether the
  board is live. An `API_URL` the browser cannot reach (`http://backend:8000` on the compose
  stack, `*.railway.internal`) is withheld deliberately, leaving that path exactly as it was.
  `NEXT_PUBLIC_WS_URL` still works and is now an override nobody needs.
- **…and then the browser's own security policy refused the connection anyway.** Aiming the
  socket at the right host only helps if the page is allowed to open it. The
  Content-Security-Policy was assembled in `next.config.mjs`, which Next writes into the image
  during the build, so its `connect-src` could name only what was known on the build machine —
  the app's own origin, `localhost`, `*.railway.app`, and whatever `NEXT_PUBLIC_API_URL` said.
  The published images are built without that variable on purpose, so a station with its backend
  on a custom domain got a correctly aimed socket and a blocked one. The policy is now composed
  per request in `frontend/middleware.ts` from the runtime `API_URL`, and it names both that
  origin and its `wss://` counterpart. Nothing was widened to achieve it — no `connect-src *`,
  no blanket `wss:` — and an address the browser cannot reach is withheld by the same filter the
  WebSocket uses, so the compose stack's `http://backend:8000` never enters the header.
  `NEXT_PUBLIC_WS_URL` now reaches the policy too; it never did before, which is why setting it
  alone could not have fixed this either.

### Added
- **A failed print now reaches the person walking to the printer.** "Druckauftrag gesendet" only
  ever confirmed that a slip had been queued. If the paper was out, the agent marked the job
  `failed` with an `error_message` that lived under Einstellungen → Drucker and nowhere else – so
  the operator read "gesendet", walked over, and found nothing. The agent now reports the outcome
  back and the toast on the board changes to say what actually became of the job, with a printer
  that is simply unreachable reading differently from paper out.
- **The backup is now scheduled, verified and provably restorable.** Until today the only thing
  standing between a station and a lost operational record was somebody remembering to type
  `scripts/backup.sh` — no schedule, no retention beyond a flat 14 files, and no evidence that
  any of those files could be restored. Now: an opt-in compose sidecar
  (`docker compose --profile backup up -d`) takes the Postgres dump **and** the Reko photo volume
  nightly into a host directory, keeping **14 dailies and 8 weeklies** — two series because they
  answer two different questions (undo last night vs. somebody imported the wrong roster five
  weeks ago). Dumps are `-Fc` custom format, so `pg_restore` can list them and pull single tables
  out, and every one is read back with `pg_restore --list` before it counts as taken.
  `scripts/restore.sh` is the other half; it refuses to merge into a database that still has
  tables. A weekly `restore-drill` CI job runs the whole cycle — seed, dump, restore into a
  fresh empty database, diff the row counts and real values, migrate the result forward — so
  "has anyone ever restored one of these?" has a standing answer.
- **The failure modes are loud.** A backup that can silently do nothing is worse than none, so an
  unwritable directory, an unreachable database, a zero-byte or unreadable dump, or a missing
  photo volume each abort with a distinct exit code, a `BACKUP-FAILED` marker, a
  `"status": "failed"` in `last-backup.json`, and a failing container healthcheck —
  `docker compose ps backup` says `unhealthy` when last night did not work. Retention never runs
  after a failure and never deletes the last remaining copy.
- **A snapshot is taken before every migration.** `start.sh` ran `alembic upgrade head` on boot
  with nothing captured first; a failed migration ended the container, `restart: unless-stopped`
  replaced it, and the previous state was already gone. It now dumps first whenever a migration
  is actually pending (newest 5 kept, on a named volume so a container recreation cannot take
  them with it). Deliberately best-effort: if it cannot dump it warns unmistakably and boots
  anyway, because a board that is down is worse than a migration without a snapshot.

### Changed
- **Under the hood: the test suite was repaired, sped up, and the typing gate widened.** A run of
  end-to-end specs had drifted into asserting things that no longer existed – Tailwind class names
  instead of behaviour, a check-in widget that is not in the product, a local suite that could not
  even log in. They now test what the interface actually does. Backend tests moved off a single
  worker (1,881 of them were eight of twelve CI minutes), `app/services` went from 183 mypy errors
  to zero and moved into the blocking gate, and the nightly suite's own configuration was fixed:
  it had been failing on a missing `VIEWER_PASSWORD` and a missing `PRINT_AGENT_TOKEN`, reported
  under a spec name that had in fact already been repaired.
- **The backend image pins the PostgreSQL client to 17.** Debian bookworm's `postgresql-client`
  is version 15, and `pg_dump` 15 refuses outright to dump the 17.x server production runs
  ("aborting because of server version mismatch") — which would have made the new pre-migration
  snapshot fail exactly when it mattered. The client now comes from PGDG, pinned by
  `PG_CLIENT_MAJOR`, one major ahead of the compose database and level with production. The
  backup scripts additionally compare the two versions themselves and stop with the remedy
  spelled out, because the *server* is what a station can upgrade without touching this image.
  Note for self-hosters: `docker-compose.yml` still pins `postgres:16` — a 16 data volume cannot
  be read by a 17 server, so that move stays a deliberate, documented one.
- **The incident status identifiers are English, and the board no longer translates them.**
  The database and API said `eingegangen … abschluss` while the board said `incoming …
  complete`, so a translation table sat between them — and a status renamed in one place and
  not the other would have desynced the board silently, during an Einsatz. They are now one
  vocabulary: `incoming`, `reko`, `reko_done`, `enroute`, `active`, `returning`, `complete`.
  `reko` stays `reko` because a Reko is a running assignment, not a state of readiness.
  **Nothing on screen changes** — the German an operator reads has always come from the
  translation catalogue — with one deliberate exception: the vehicle overview now says
  «Rückfahrt» and «Abgeschlossen» like the board, where it used to say «Einsatz beendet» and
  «Abschluss». The migration translates existing incidents *and* their status history and
  runs automatically on boot; it is reversible. **If you read `/api/incidents` from your own
  script, the `status` values change** — that is the only thing outside this app that notices.
- **`NEXT_PUBLIC_API_URL` is an override again, and nothing more.** It had quietly become
  load-bearing for a second, unrelated job — it was the only way a backend address could enter
  the Content-Security-Policy — so a deployment that had set it could not follow this project's
  own advice to unset it. With the policy built at runtime, both jobs are done by `API_URL`.
  Stations that set the build-time variable keep working exactly as before.
- **A print job now reaches the printer in milliseconds instead of up to a minute.** The
  agent polled: 5 s while an operation was running, but 60 s when idle — and it only became
  brisk *after* it had printed something, so the slowest case was the first slip of an
  operation, the Einsatzzettel at alarm time. `/api/print/jobs/pending/` now accepts `wait`
  and holds the request open until a job is queued, the same long-poll KP Front's claim
  endpoint has always used. Two things improve with it: a job lost to a crashed agent is
  requeued within seconds rather than on the next idle poll, since the reaper runs on every
  pass through the wait; and the fallback pace drops from 60 s to 10 s.
  Nothing has to be updated in step — `wait` defaults to 0, so an old agent sees the old
  behaviour, and a new agent measures how fast an empty answer comes back and paces itself
  against a backend that does not know the parameter.

### Documentation
- **The documentation now says what the code does.** `backend/README.md` documented an
  `/api/operations` resource that does not exist and a module layout two refactors old;
  `ARCHITECTURE.md` had no section for the docker-compose stack that *is* production and told you
  to bake `NEXT_PUBLIC_API_URL` into the frontend image, which the release workflow deliberately
  does not do; `PHOTO_STORAGE.md` claimed Reko photos are public when the endpoint requires
  authentication and audits every view; `DATABASE_SCHEMA.md` listed six indexes as missing that
  all exist, and contained no schema. `RAILWAY.md` carries a legacy banner, `DATABASE_SCHEMA.md`
  and `VERIFICATION.md` are gone, and the required-secrets list finally includes the fifth one
  that compose refuses to start without.
- **The thermal printer is 80 mm, not 58 mm.** The code has always formatted for 80 mm paper
  (Font A at 48 characters); four documents said 58 mm, which would have sent somebody to buy the
  wrong printer.
- **Both READMEs described an interoperability that does not exist.** They claimed the two apps
  hand alarms to each other "through the same generic webhook, and nothing more". The payloads
  and auth differ, so KP Front needs a small adapter to feed KP Rück — and KP Rück has no
  outbound webhook to push the other way.
- **Screenshots are current again.** Every image in the repository predated the design-system
  refactor. `site/capture.mjs` now writes the README images from the same page states as the
  landing-page shots, so the two cannot drift apart the way they had (the README images were six
  months older).


## [0.3.0] – 2026-07-28

Two rounds of work. The first is Auftrag and viewer changes, all of it from one afternoon of
testing on the demo by an officer who does not build the thing. The second is a pass over the
interface itself: five audits went through every button, field, colour and border in the
frontend, which turned up a handful of real defects — a helper class that had been erasing the
border of every draggable card, a settings label wired to a field that did not exist, icon
buttons a screen reader could not name — and left the same thing looking the same wherever it
appears. Everything below is running in production at Feuerwehr Oberwil.

### Added
- **An Auftrag is handed out once, not once per stop.** A route with four stops produced four
  radio announcements, each reading out the same crew — so the Einsatzleiter read the same
  Mannschaft aloud four times. The first stop to reach «Disponiert» *is* the Auftragsvergabe and
  now gets the full announcement (crew and vehicles first, then the numbered list of stops, with
  Reko dangers and Nachbarhilfe collected at the end and named with their address). Every later
  stop gets the short continuation: «Auftrag ‹Sturmholz Oberwil› weiter mit Stop 3:
  Mühlemattstrasse 12.»

  If the route picks up crew, a vehicle or material in the meantime, the full announcement is due
  again — whoever just joined has never heard the Auftrag. Completed stops drop out of the list
  but **keep their number**, so «Stop 3» means the same address for the whole life of the
  Auftrag; a list that renumbers itself is a trap over the radio.

  There is deliberately **no new button**: the Disponiert dialog stays the trigger and only the
  text differs, because the app can tell which case it is and the operator should not have to.
  What was last announced is stored **on the Auftrag, server-side** (timestamp plus a digest of
  the crew/vehicles/material) rather than in the browser — two devices, a wall screen and a
  reload mid-Einsatz all have to agree on what has already been said.

  > **No action required.** The migration adding the four `incident_groups` columns runs on boot.
  > Until it has, an announcement simply cannot be recorded, and every stop falls back to the
  > full text — the harmless direction.
- **«Durchsage wiederholen» per Auftrag.** Radio traffic gets lost and asking for a repeat is
  normal. Each Auftrag in the slide-up now repeats its last announcement word for word (card,
  ⋮ menu, right-click) — no reopening a stop dialog for the wording, and the repeat is not
  counted as a new announcement.
- **The Reko photos are visible where the Reko result is read.** Photos uploaded through the Reko
  form only ever existed *inside* the Reko form — the one surface the command post never opens.
  The incident detail (including the `/display` views) shows them under «Reko-Ergebnis», together
  with the Lagetext, which was missing for the same reason. A picture of the damage is the most
  useful part of a Reko report. The images stay behind the login; a share-link view receives no
  filenames at all.
- **Every section of the display views folds away.** Board columns (including the share-link
  board), the incident status groups, the Funktionen under Personal and the categories under
  Material. A larger Feuerwehr otherwise only scrolls.

  Open is the default — nothing hides from someone who has just walked up to the screen — with
  ABGESCHLOSSEN as the one exception, as before. A **folded header keeps its count and its
  state**: a red dot as soon as an incident in that section is past the board's own warning
  threshold, and for Personal and Material how many are still free. Folding is hiding, and at 3am
  nothing important may hide itself. The fold is remembered per device, like the other display
  settings.
- **A closed incident can still be made a stop, but never silently.** Attaching an already
  completed incident to an Auftrag went through without a word, so a route showed a stop nobody
  was going to drive to. There is now a confirmation naming *which* of the selected incidents are
  closed — it warns, it does not forbid, because a Wiederaufnahme or a second visit to the same
  address is a real case and a ban would just produce a duplicate incident. It sits on the action
  rather than the screen, so it covers all three routes in: the stop picker, «An Auftrag
  verteilen» and dragging a card onto a route.
- **«Alle Einsätze einpassen» is a button now.** The map fitted itself to every incident exactly
  once, when it opened, and never again – so an incident arriving outside the viewport, or
  somebody having panned away, left «show me everything» to be rebuilt by hand out of zooming and
  searching. The fitting itself had existed all along; it hung off the panel resize and simply had
  no control. It sits top left under the zoom keys, with generous padding so a marker's label
  doesn't end up against the edge.
- **An Einsatzart's colour follows the hazard instead of a hash.** The colour was derived from the
  key's *name*, which made every colour an accident: «Ölwehr» came out green and collided on the
  same map with the green of a route. There is a table now – Brandbekämpfung red, BMA and Unechte
  Alarme dark red, Elementarereignis blue, Ölwehr orange – so the map reads the way the danger
  does.
- **The app wears the same mark as kp-rueck.ch.** Favicon and home-screen icon were a red square
  with «KP» set in Arial, a placeholder that matched neither the website nor KP Front. They now
  carry the landing page's mark – the magnet board the app is a version of, three columns of
  cards with one of them red because something is running – built from the same coordinates as
  the site rather than drawn a second time, so tab, home screen and landing page cannot drift
  apart. The 16px favicon gets its own reduced cut, because the full mark turns to mud at that
  size.
- **The sidebar shows availability the same way for people and material, and can hide what is
  busy.** The two lists had drifted apart: a person's status icon was amber when in use and green
  when free, while material drew the same icons in flat grey — so material read as if it had no
  state at all. Both now use one shared colour source. Cards no longer signal state by fading or
  tinting themselves either; that took the border with it, which is why some entries looked like
  they had no border while their neighbours did.

  Next to each search field there is now a single icon button that hides everything currently tied
  up. It reads availability exactly as the cards draw it — a Fahrer, a Reko or a Magaziner counts
  as busy even though the system still calls them "available", and consumables stay visible because
  handing some out does not empty the depot. The counter at the bottom keeps counting the full
  roster: it is the overall picture, not the filtered view.

### Fixed
- **An Auftrag wears its own colour everywhere on the map.** Two places disagreed. The route drew
  its line and its numbered stop pins with a private indigo fallback whenever the Auftrag had no
  colour set, while the board chip, the marker colouring and the legend had long resolved that
  same case through `colorAccent` — so two colourless Aufträge were one colour on the line and
  two different ones everywhere else. And while routes are drawn, a stop now also carries its
  route's colour as a *marker*: the numbered pin on top already did, the marker underneath stayed
  the priority fill, which on `/display/map` — routes on by default, colouring on «Priorität» —
  made every stop of every route read as the same static red. It is only a fallback; a
  deliberately chosen «Färben nach» dimension still wins, and the legend now lists the routes by
  name instead of continuing to claim «Priorität».
- **Neighbouring map labels no longer print over each other.** Two incidents a few metres apart
  wrote their addresses on top of one another — worst with the Aufträge layer on, where the
  numbered route pin lands on the same spot. A colliding label now steps down until it is clear;
  nothing is dropped, because at 3am the address you cannot see is the one you were looking for.
  Collisions are computed in screen pixels at the current zoom, so the same two incidents collide
  zoomed out and not zoomed in, and the order is stable so a map always resolves the same way.
  The marker and label under the pointer also come to the front, which the shared tooltip layer
  previously left to DOM order.
- **The stop-picker map keeps its labels inside the frame, and explains its colours.** Labels now
  open towards the middle of the map instead of over the border (which clips), the map fits with
  more padding so no marker sits against the edge, and a legend says what red, a route colour and
  grey mean. Toggling Liste ⇄ Karte still does not resize the dialog.
- **The setup and deployment guides no longer name a version.** They walked a new station through
  `git checkout` of one specific tag and pinned `KP_RUECK_TAG` to one specific number – both go
  stale the moment the next release lands, and a doc naming a tag that is not published yet stops
  the installation dead at the first command. The clone step now resolves the newest tag itself
  (`git tag -l 'v*' --sort=-v:refname | head -n1`), the pinning table talks in `X.Y.Z` / `X.Y` and
  links to the releases page, and the print-agent warning is an instruction that holds on every
  version – **set `PRINT_AGENT_TOKEN`** – instead of a warning against one release number.
- **Verbrauchsmaterial is never double-booked.** Unlimited stock has no count, so the fact that
  the Absperrband is already lying on another incident says nothing about this one – yet the
  assignment dialog flagged it amber and asked «Doppelbelegung?» before it would tick. Both are
  gone for anything marked unlimited: it selects straight away and counts along with the group
  tick, exactly like a free item. Limited material is unchanged – one Tauchpumpe assigned is
  still one Tauchpumpe away, and taking it off another incident still asks first.
- **The status display names every incident a material is on, not the last one.** The lookup kept
  one incident per material, so a consumable running on three showed «→» and one address – a
  precise-looking claim that happened to be wrong. It now collects all of them: one incident still
  reads as its address and jumps there on click, several read as «3 Einsätze» and are deliberately
  not clickable, because there is no single incident to open. Consumables also wear their ∞ in the
  status column now, so a green dot next to «3 Einsätze» reads as the rule it is instead of a bug.
- **Unlimited material is marked as such in the viewer's incident detail.** It was listed
  correctly – it just looked like every other item, in the incident's own materials and in the
  Auftrag roll-up. Both now carry the same ∞ the board and the Materialverwaltung use, on all
  three read-only displays (status, board, map).
- **The demo's contact numbers cannot reach anyone.** The detail dialog turns a contact number
  into a `tel:` link, and one of the four numbers in the demo seed was the real Polizei
  Basel-Landschaft line – one tap away on a public demo. All four are now visible dummy runs
  (`061 111 11 11` and friends). Switzerland reserves no drama range the way the US reserves 555,
  so the number has to show on its face that it is invented.
- **«Durchsage wiederholen» never refuses.** Before the first stop went «Disponiert» the dialog
  said there was nothing yet and showed no text – but the wording already exists, and somebody
  who wants to read it out over the radio has every reason to. It now always shows one: the
  recorded wording once there is one, and otherwise the announcement as it would read right now,
  which for an Auftrag that has never been given out is the full Auftragsdurchsage. It still only
  reads – nothing is recorded either way, so the first real Disponiert is still the Auftragsvergabe.
  The wording says which of the two you are looking at.
- **Closing a toast no longer closes what is underneath it.** Sonner renders its stack outside
  every panel, so dismissing a toast – or using «Alle ausblenden» – counted as a click *outside*
  the open dialog, slide-up, popover or menu, and took it down with it. Losing a half-filled form
  to a stray ✕ is not something anybody forgives at 3am. The guard now sits once in the shared
  primitives instead of being retyped per surface, and it covers the toast's ✕ and action icons,
  which are `<svg>` nodes and slipped through an earlier `HTMLElement` check.
- **A Reko is an order, and the crew doing it is not available.** The header read «7 verfügbar ·
  10 im Einsatz» on 17 people, and five of those seven were out on Reko – green, with the
  binocular glyph right beside them. A Reko is not an assignment and therefore never sets
  `status="assigned"`, but the tile colour and both counters read exactly that field, so every
  Reko-Trupp fell into the leftover bucket. Availability is decided in one place now
  (`personResourceState`) instead of three: tile, live statistics and the display header can no
  longer disagree about who is standing where.
- **A completed incident's clock stops.** The duration in the incident detail always counted up to
  *now*, so an incident that ran 58 minutes read «1h 12'» in the afternoon and «19h 40'» the next
  morning – the one number a Rückblick wants was never legible. It ends at `completed_at`, which
  the backend already stamped but which never reached the frontend, and is now carried through the
  live context, the WebSocket catch-up and the viewer. On the board the number stays what it
  always was, *how long this has stood in THIS status*, and it stops on a completed incident: a
  nag pointing at something left lying has nothing to say about a finished job.
- **The legend only lists what this map can actually contain.** «Fahrzeuge (GPS)» and
  «Zuweisungen» stood there always, including at a Feuerwehr without any GPS – so the legend
  explained blue lorry squares and dashed lines that never appear, and anybody looking for them is
  hunting a defect that does not exist. Both sections now depend on whether a vehicle reports a
  position at all, and the assignment lines additionally on whether they are switched on.
- **`/display/*` without a login and without an access code goes back to the start page.** The
  display surfaces exist for a wall screen behind a login or for a share link behind a code.
  Without either they used to show a single line of text on an otherwise empty surface – and on
  the demo the welcome dialog sat on top of it promising things a pure display cannot do
  («Einsätze erfassen, priorisieren, durch die Einsatzphasen bewegen»). The redirect waits for the
  session check first, so a slow check no longer bounces a legitimate wall screen.
- **A GPS-simulated drive in an exercise is no longer blocked by a real incident.** The safety line
  in the start endpoint refused every simulated drive as soon as *any* non-archived real event had
  an incident that wasn't closed – globally, regardless of vehicle or destination. In practice an
  exercise became undrivable because some old real situation lay around open somewhere. Drives to
  exercise incidents are unconditional now; the destination check («only incidents from exercises
  can be driven to») and the demo-mode lock both stay.
- **The Melder number is dialable in the viewer.** It stood in the incident detail as plain
  typewriter text – not tappable, not selectable, and a visual foreign body next to the rest of
  the block. It is a `tel:` link in the same typeface as everything around it. That turned up
  three separate `tel:` implementations with three different cleanups, two of which only stripped
  spaces – so a note like «(Nachbar)» went straight into the `href` and the link did nothing. One
  cleanup now serves all three. A stop inside an Auftrag also stops listing its resources twice.
- **The Rückmeldung form shows what it claims to show.** The channel rests on the idea that the
  operator reads the payload and *then* presses Senden – that press is the consent. Only there was
  nothing to read: before sending, the form showed a sentence *about* the payload, and the payload
  itself appeared only afterwards in the echo. The block now stands open above the buttons,
  verbatim, the way KP Front does it. The environment is captured once on mount and feeds both
  preview and payload, so the two cannot drift.
- **The Auftrag's stops are a list, one per line.** Joined with commas they ran together into
  something unreadable – «Bahnhofstrasse 31, 3. Lettenweg» is one address with a house number
  until you look twice, and a route is the last place that may be ambiguous. Each open stop now
  has its own line and carries where it stands (Offen / Disponiert / Einsatz), in the colours the
  stop list already uses. That status is for the eye only: it is not spoken and not copied,
  because nobody reads a status code over the radio. «Text kopieren» pastes the same list. The
  quotation marks are gone too – a straight `"` around a block several lines long left a stray
  mark in the middle of it, so the block carries a left rule instead.
- **A stop that was just added to an Auftrag is treated as part of it.** Adding a stop writes the
  *route*; the incident's own group id only arrives with the next refresh. In that window the stop
  looked ungrouped and three things went wrong at once: it was announced as a lone «neuer Einsatz»
  instead of the Auftragsdurchsage, «es fehlt noch etwas» offered to assign to the incident rather
  than to the Auftrag, and the Auftrag's own crew and vehicles were not counted when deciding what
  was missing – so the checklist opened for a route that was fully staffed. Membership is now read
  from the route's own stop list, which is authoritative and never lags.
- **«bleibt vor Ort» / «kehrt zurück» can be set where the vehicle is assigned.** The flag exists
  from the moment a vehicle is assigned, defaults to «zurück», and is read out on the radio,
  printed on the slip and shown on the board – but it could only be set from the incident card. A
  dispatch done through the assignment dialog therefore announced «kehrt zurück» for everything,
  true or not. Each assigned vehicle now carries the toggle there too, on the board and on the map.
  Not for an Auftrag yet: that flag has no endpoint to write through.
- **Draggable cards had no border.** A drag-and-drop helper class quietly overrode the border of
  every draggable card, so in the personnel sidebar an assigned person had a visible frame and a
  free one did not. The border belongs to the card, not to the drag affordance.
- **Priority colours had drifted back apart.** The map legend, the printed map legend and the
  wall-display detail modal each hard-coded their own red/yellow/green instead of the shared
  definition, so "low priority" was green in one view and emerald in another. All three read from
  the one source again.
- **Nine icon-only buttons were unusable with a screen reader** — including the user menu and the
  page navigation, which announced only "button". They have names now.
- **Removing a resource chip was a 10-pixel target.** The X on a crew or material chip had no
  clickable area beyond the glyph itself. It now has a real one, and a name.
- **A settings label did nothing when clicked.** It pointed at a field id that was never rendered.
- **Long names in the sidebar are readable again.** Truncated personnel and material names expand
  on hover, as do long Auftrag names in the Aufträge list.

### Changed
- **The frontend dev container may use 4 GB instead of 1.** Next's dev server compiles some 3000
  modules and sat at 99.9% of a 1 GB cap from the moment it started. It never got OOM-killed
  either – node just GC-thrashed at 100% CPU and stopped answering, so the page would not reload
  while `docker ps` still said the container was up. Development only; nothing shipped changes.
- **One visual language across the app.** Five audits went through every button, form field,
  colour, border and spacing value in the frontend. Cards share one corner radius and one clearly
  visible edge instead of three competing ones; dialogs use two heights instead of eight ad-hoc
  ones; a delete action is a red icon everywhere rather than sometimes grey and sometimes
  unmarked; small buttons are one size instead of four hand-written ones. Colour now means one
  thing at a time — amber and green describe the incident and its resources, a separate warning
  colour is the app reporting on itself (connection, sync, stale data).

  Nothing here changes how the board is operated. What it changes is that the same thing looks the
  same wherever it appears, so a status learned on the board still reads correctly on the wall
  display, the map and the phone.

### Removed
- **The training controls no longer alarm through the alarm intake.** The "Alarmeingang" button
  under *Einzelne Einsätze generieren* and the "Alarmweg" selector in the automatic generator are
  gone. Both worked – the simulated alarm landed in the pool with a ÜBUNG badge and could be
  attached to the exercise – but it was never decided **who gets alarmed during an exercise**.
  While that is open, the automatic generator is one step away from texting the whole brigade for
  an exercise three people are running. The training controls still generate straight onto the
  board and through the phone alarm; running exercises are otherwise unchanged. The path comes
  back once "who is taking part" can be set explicitly.

## [0.2.0] – 2026-07-26

### Security
- **Live updates now require a login.** The Socket.IO connection accepted anyone: only the
  admin room was role-gated, so anything able to reach `/socket.io` could join the operations
  room and receive live incident broadcasts — addresses, crew assignments — without
  authenticating. The strict-mode flag existed but shipped off ("Phase 1"). It is now on.

  The CORS origin whitelist was never the control here, which is the part worth internalising:
  CORS is enforced by browsers, and a script that omits `Origin` is not a browser.

  > **No action for a normal deployment.** Nothing legitimate connects anonymously — the app
  > sends its session cookie, the `/display/*` screens require a login, and the public
  > share-link board polls over HTTP rather than using the socket. If some client of yours
  > genuinely cannot log in, set `WS_REQUIRE_AUTH=false`; the board falls back to ~5s polling
  > rather than going blank.
- **Four security-relevant settings are documented for the first time.** A control nobody can
  find is not a control. `SSO_EDITOR_ALLOWLIST` (without it, *every* Entra ID sign-in is a
  viewer — any tenant member can reach the login, so editor is an explicit grant),
  `WS_REQUIRE_AUTH`, `MASTER_TOKEN` (bypasses login entirely for scripted configuration; empty
  by default, and not attributed to a user in the audit trail if you enable it), and the
  `LOGIN_*` throttle knobs the previous release already advertised as tunable. All now in
  [`.env.example`](.env.example), [`SECURITY.md`](SECURITY.md) and
  [`docs/SETUP.md`](docs/SETUP.md).
- **The security scanner was skipping a file.** Bandit is a blocking CI gate, but it ran on
  Python 3.11 against a 3.12 codebase, could not parse `app/crud/base.py`, and silently
  excluded it — noted in output that is easy to scroll past. Pinned to the project's Python; it
  now reports `Files skipped (0)`.
- **The print-agent endpoints are fail-closed.** They used to accept *any* request when
  `PRINT_AGENT_TOKEN` was unset – on the assumption that the agent only ever reaches the backend
  across a trusted LAN. The same image also runs on a public host, where "unset" quietly meant
  anyone could read the printer config, list pending jobs, claim them, and mark them done. The
  four agent endpoints now answer `403` with no token configured, matching how alarm intake has
  always behaved. `.env.example` already described this behaviour; the code now matches it.

  > **Operator action** if you print: set `PRINT_AGENT_TOKEN` on the backend *and* `AGENT_TOKEN`
  > on the agent, then restart both. Printing stops until you do – including on a LAN-only
  > install, where the token was previously optional. Deployments that don't print need nothing.

### Added
- **Offline map tiles work for your region, not just ours.** The tile pipeline was wired to one
  Swiss canton: the download URL, the bounding box and the region label were all literals in
  `scripts/download-tiles.sh`, so a station anywhere else could not follow the documented
  `just tiles-download` at all — it had to fork the script. Four environment variables now drive
  it, and `docs/OFFLINE_MAPS.md` explains how to find your own values:

  ```bash
  TILES_REGION="Oberbayern" \
  TILES_BOUNDS=11.0,47.7,12.3,48.4 \
  TILES_AREA=oberbayern \
  TILES_PBF_URL=https://download.geofabrik.de/europe/germany/bayern/oberbayern-latest.osm.pbf \
    just tiles-download
  ```

  > **No action required.** The defaults are the previous values, so an existing deployment
  > behaves exactly as before. `TILES_NAME` (the file on the tileserver volume) is deliberately
  > separate and should be left alone on a deployment that already has tiles — renaming it makes
  > the init script write an empty bootstrap file instead of finding them, which looks like a
  > working map with nothing in it.
- **`docs/openapi.json` is committed** — the full API contract (158 routes, request and response
  shapes) readable without booting the stack. Anyone writing an adapter for a dispatch system
  against `POST /api/alarms`, or a print agent against the job queue, previously had to stand up
  Postgres and the backend just to see a payload. `just openapi` regenerates it, and a test fails
  if it drifts from the code.
- **More of the gate that stands behind a published image.** Secret scanning (gitleaks) and
  CodeQL static analysis now run here as they already did for KP Front, and CI runs a small
  Playwright subset on every pull request — logging in, creating an event and an incident, and
  alarm intake — where before it ran no click-through at all. The full suite runs nightly. None
  of this changes the software; it changes how much a release has been checked before it reaches
  you.
- **arm64 images.** All four images build for `linux/arm64` as well as `linux/amd64`, so an ARM
  host (Hetzner CAX, Oracle Ampere, a Raspberry Pi) can run the whole stack – previously only the
  print agent could.
- **Opt-in error reporting, off by default.** When something breaks, a deployment *may* forward a
  sanitised crash report – but only after switching it on in the admin area. Off means a NULL
  setting, which is exactly what every existing installation updates into, and consent is a
  deployment decision rather than a device preference: the fire service is the controller, not
  whoever is holding the tablet.

  What can leave the building is built field by field in `app/telemetry/scrub.py` – nothing is
  passed through or spread, so a field nobody wrote a line for cannot leak. Free text is scrubbed
  as well, because the value is usually *in* the message: paths, e-mails, phone numbers, IPs,
  coordinates, UUIDs, tokens, street names with house numbers, and the full user agent reduced to
  a coarse label so it can't fingerprint. Every payload is logged on your own server before it is
  sent and kept verbatim in `telemetry_outbox`, so you can audit it with a `SELECT` instead of
  taking our word for it. `KP_TELEMETRY_ENABLED=0` overrides every switch in the UI.
  See [`PRIVACY.md`](PRIVACY.md).

  > The scrubber and envelope are byte-identical copies of KP Front's, held in step by a checksum
  > test in both repositories – a rule tightened in one app and not the other would mean one of
  > them quietly forwards what the other removes.
- **[`docs/RUNNING-BOTH.md`](docs/RUNNING-BOTH.md)** for stations running KP Front *and* KP Rück
  on one host: the three places two otherwise-independent stacks collide, the traps around each,
  and a mapping table for the variables the two projects name differently. `.env.example` links
  to it, and the file is kept identical in both repositories.
- **One print agent for both systems.** A station running both used to need two agents on the
  same box — two services, two secrets, two install methods, two log streams — to reach the same
  printer room. The agent now lives at [`tools/print-agent/`](tools/print-agent/) and speaks
  **both** protocols: KP Rück's (structured JSON → ESC/POS thermal) and KP Front's (opaque PDF →
  CUPS/A4 laser). Give it a `backends` list and run one service.

  Neither backend changed and neither wire protocol changed. The core is stdlib-only, so the
  bare-Pi install with no venv keeps working; `python-escpos`/`pillow` are now an optional extra
  needed only for the thermal output.

  > **No action required.** The environment variables the previous agent used are read exactly
  > as before, so an existing `--profile printing` deployment keeps working untouched. The image
  > is published under the neutral name `ghcr.io/feuerwehr-oberwil/kp-print-agent`; the old
  > `kp-rueck-print-agent` name is **also** published this release, so nothing breaks on update.
  > Migrating from two agents to one: **stop the old ones first** — two agents polling one queue
  > both claim jobs, and each job then prints once, from whichever asked first.

### Changed
- **The audit log is no longer deleted after 90 days.** `AUDIT_RETENTION_DAYS` now defaults to
  `0`, meaning keep everything. It defaulted to 90 and a background job swept silently, which
  sat badly next to this project's own claim of "defensible records" and an "append-only audit
  log": a deployment older than three months had already lost the trail for its earliest
  operations, and nothing anywhere said so. With retention off the sweeper does not start at
  all. A public demo still caps at 7 days.

  > **Check this if you have been running 0.1.x.** Anything older than 90 days is already gone
  > — worth knowing *before* somebody asks you for it. And if you were relying on the sweep to
  > bound table growth, set `AUDIT_RETENTION_DAYS=90` back explicitly. `docs/SETUP.md` §6 has
  > the reasoning.
- **Node 24 instead of Node 20.** The frontend image was built on a runtime that reached
  end-of-life on 2026-04-30, so any Node vulnerability disclosed after that date was one nobody
  would ever patch for it. Node 24 is supported to 2028-04-30. Dependabot now watches base
  images too — that gap existed because npm, pip and GitHub Actions were watched and the one
  dependency a station actually *runs* was not.
- **A fresh production deployment now starts with an empty board.** It used to be seeded with a
  fictional station: five vehicles (Omega 1–5), 57 firefighters, a full material catalogue, and
  thirteen training locations on real streets in one specific Swiss municipality. Sample
  *incidents* were already withheld from production; the resources they referred to were not. So
  the first act of setting KP Rück up for your own station was deleting somebody else's data off
  the board — and a restored backup put it back. Accounts and settings are still seeded; the
  station's own resources come in through the Excel import (`docs/SETUP.md` §3).

  > **No action for an existing deployment** — seeding only runs on a database with no users, so
  > yours has long since skipped it and your data is untouched. This changes what a *new* install
  > and a *restore into a fresh stack* look like. Note the restore drill in `docs/SETUP.md` §6
  > now starts from a genuinely empty board, which is the point.
  >
  > A `just dev` machine still comes up with the sample board. It is a development fixture, and
  > it is no longer something a real deployment inherits.
- **Address search biases towards your station, not towards Basel-Landschaft.** It matched the
  `home_city` setting against a hardcoded list of sixteen municipalities and fell back to a fixed
  Basel-region box for anything unrecognised — so every station outside that list had its address
  lookups quietly weighted towards a region it is nowhere near. The bias now comes from the
  `firestation_latitude` / `firestation_longitude` settings you already configure, and with no
  coordinates set the search stays unweighted rather than pointing somewhere wrong. Nominatim's
  country restriction is still Switzerland by default and can be overridden with a
  `geocoder_country_codes` setting, so a deployment across the border is a setting rather than a
  patch.

  > **Worth checking** if your address search has felt off: set the station's coordinates in the
  > settings surface.
- **`PUBLIC_URL` is now `CORS_ORIGINS`.** The variable was always passed to the backend as
  `CORS_ORIGINS`; the old name collided with KP Front's `PUBLIC_URL`, which means something else
  there (the base for absolute links in outbound webhooks). Copying one `.env` into the other
  therefore broke CORS with no error message anywhere. The new name is what the backend actually
  reads.

  > **No action required.** `PUBLIC_URL` is still accepted as a deprecated fallback; rename it
  > when you next touch the file.

### Fixed
- **`docs/SETUP.md` no longer teaches a configuration that does not exist.** The page a new
  station reads first still used `PUBLIC_URL` (renamed `CORS_ORIGINS` in this release), still
  said the alarm webhook secret could only be read out of the database, and still told you to
  check out and pin `v0.1.0` — the release whose print-agent endpoints accept any request when no
  token is set. It also promised a resource import without mentioning that the board now starts
  empty, so "empty" would have read as "broken".
- **The `training_locations` table no longer defaults new rows into one municipality.**
  `postal_code` defaulted to `4104` and `city` to `Oberwil` at the database level. Every writer
  already supplies both, so the defaults could only ever fire as a wrong answer. Existing rows
  are untouched.
- **Two stacks on one host no longer fight over port 443.** Caddy had it hard-coded, and KP
  Front's Caddy wants it too – so the second stack simply failed to start. The HTTPS host port is
  now `HTTPS_PORT`, matching the existing `HTTP_PORT`. Note it must be moved even when an outer
  reverse proxy never touches it, because this stack's Caddy publishes unconditionally: unlike KP
  Front's, it is deliberately *not* behind a compose profile, since nothing else here publishes a
  port at all. It is also not a way to run a second automatic-HTTPS setup – certificate issuance
  needs port 80 or 443 reachable from outside.
- **Assigning to a missing incident no longer 500s, and a missing resource no longer creates an
  orphan.** `POST /api/incidents/{id}/assign` with an incident id that no longer exists died on a
  foreign-key violation — a 500 for what is plainly a stale id. Worse, the *resource* was never
  checked at all: assigning a personnel id that does not exist returned 200 and stored the
  assignment anyway, leaving a row pointing at nothing and no error to explain it. Both are now
  404, matching the neighbouring endpoints.
- **The alarm webhook secret can be set from `.env`.** It could previously only be read back out
  of the database after first boot
  (`SELECT value FROM settings WHERE key = 'alarm_webhook_secret';`) – the one setup step that
  could not be scripted. `ALARM_WEBHOOK_SECRET` now wins over the stored value, so a deployment
  can be provisioned entirely from the file. Left blank, the previous behaviour is unchanged.
- **The generic alarm intake reserves the same `source` slugs as KP Front.** Both now reject the
  union of the two lists, so a station feeding one dispatch system into both apps can't pick a
  name that one accepts and the other rejects — a trap that only surfaced on the second
  integration.
- Dependency updates across the frontend, and the GitHub Actions used by CI.
- **The app can no longer get stuck in a state only a browser reset would clear.** A sweep for
  crashes and dead ends turned up several, all of which needed something no screen offered:
  - A corrupt value in browser storage crashed the app on **every** load. The read happened in a
    provider above every error boundary, so it produced an untranslated "Application error" with
    no way out – and because the bad value was saved, reloading (or restarting the browser)
    reproduced it. There is now a last-resort error screen with a **"Lokale Daten zurücksetzen"**
    action, and all storage reads validate what they find instead of trusting it.
  - On an installation served over plain **HTTP from a LAN address**, creating an Auftrag or
    assigning a resource to one silently did nothing: the browser only provides the id generator
    the code used over HTTPS or on localhost. The dialog's create button then stayed dead until
    the page was reloaded.
  - Visiting **Check-in** or the **Reko-Dashboard** and navigating back killed live updates for
    the rest of the session. Those pages closed a connection the whole app shares. Data kept
    flowing via background polling, so nothing looked wrong.
  - When the live connection gave up for good, the "Verbindung verloren" banner only reported it.
    It now has a **"Neu verbinden"** button; previously the sole cure was a page reload.
- **Wall displays recover on their own.** An error on an unattended `/display/*` screen used to
  leave a dead page with a button nobody was there to press. Displays now reload themselves after
  15s, then 30s, then 60s – backing off so a broken deploy can't turn every screen in the station
  into a retry loop against the backend. Applies to crashes in the page and in the app shell.
- **A shared command-post IP no longer locks out the crew.** Login was capped at 3 attempts per
  minute per IP and counted *successful* logins, so a few operators signing in together from
  behind the same NAT locked everyone out with nothing to do but wait. Brute-force protection is
  now per-username and counts only *failures* (5 → 5 minute lockout, cleared by a correct
  password), which is stricter against an attacker while honest operators can't exhaust each
  other's budget. Tunable via `LOGIN_RATE_LIMIT_PER_IP`, `LOGIN_MAX_FAILED_ATTEMPTS`,
  `LOGIN_FAILED_LOCKOUT_SECONDS` and `LOGIN_FAILED_WINDOW_SECONDS`.
- Development stack: the host and the backend container no longer share one `.venv`. Running
  `uv run` (or `just db migrate`) on the host used to recreate the virtualenv under the
  container's feet, flooding the reloader until the backend stopped responding and had to be
  restarted by hand.

## [0.1.0] – 2026-07-25

The first tagged release, and the first with **published container images**: self-hosting is a
`docker compose up -d` against `ghcr.io/feuerwehr-oberwil/kp-rueck-*` – no build toolchain on the
server. Everything below has been running in production; this is the point where it becomes
something another station can pin.

### Added
- **Published images on GHCR**, one per service and all released under the same version:
  `kp-rueck-backend`, `kp-rueck-frontend`, `kp-rueck-tileserver` and `kp-rueck-print-agent`
  (the print agent also for arm64, so it runs on a Raspberry Pi at the command post). CI builds,
  boots and smoke-tests the whole stack before a tag publishes. `docker-compose.yml` is now a
  **production** stack that pulls those images and puts the frontend and backend behind one
  origin; the hot-reload development stack stays in `docker-compose.dev.yml`. See
  [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).
- Aufträge (multi-stop group routing): batch several incidents into an ordered **route** for one
  squad to work through during a Flächenlage (storm/mass-incident wave). An Auftrag is a lightweight
  container over real incidents (`incident_groups` table + `incidents.group_id`/`group_position`),
  so each stop keeps its own status/reko/print/GPS. Build routes in the **Aufträge** footer sheet
  (inline create, drag cards in, derived `offen/läuft/erledigt` checklist, `+ Stop`) or the
  **Routen-Editor** modal / `/map` **Routenplanung** mode (click-to-add, drag-reorder, client-side
  nearest-neighbor optimize). Assign a squad once and **"auf alle Stops übernehmen"** – with a
  **`Squad` vs `Nur Fahrzeug` (Pendeldienst)** mode so a shuttle shares only the vehicle while crew
  stays per-incident. Routes draw as colored numbered polylines on the map, and GPS arrival
  auto-advance gains a nearest-single-match guard so clustered stops don't double-fire.
- Provider-neutral alarm intake: a generic `POST /api/alarms` webhook accepts alarms from **any**
  dispatch or alarm system – shared-secret auth, `(source, source_id)` idempotency, auto-attach
  to the active event, and fail-closed when no secret is configured. The native Divera adapter
  (`POST /api/divera/webhook`) and the token-gated phone/walk-in intake form feed the same pool.
  See [`docs/ALARM-INTEGRATIONS.md`](docs/ALARM-INTEGRATIONS.md).
- Integration capability registry: `GET /api/integrations` reports which provider is configured
  per area (alarm in, Ausalarmierung, personnel sync, vehicle GPS). The frontend renders provider
  names from this response instead of hard-coding them, and the generic webhook and intake form
  are always available.
- Provider-neutral outbound alerting (Ausalarmierung): a pluggable `send_alarm(...)` seam
  (`backend/app/services/alerting/`) with a `personnel_external_identities` table keying each
  person's identity per provider – a new provider is a module plus a registry entry.
- German i18n layer: `next-intl` infrastructure (cookie locale, `frontend/messages/de.json`
  catalog, outside-React helper) with UI, toast, and API-error strings extracted from hardcoded
  German – the groundwork for additional locales.
- GPS-driven status automation: silent-arrival (Rule A) and confirm-release (Rule B) rules move
  incidents by vehicle position (`backend/app/services/gps_automation.py`), running in training
  events too. Dwell is decoupled from fix freshness so parked trackers can still trigger.
- After-action PDF report and unified export: Einsatztagebuch, Reaktionszeiten, and Lageblatt
  chapters via `services/pdf_report_service.py`, exposed on the events page and user menu.
- Undo incident deletion: `POST /api/incidents/{id}/restore` with a "Rückgängig" toast.
- Persisted Kanban card order: `Incident.position` + `/incidents/reorder`, eliminating the
  drag snap-back flicker and making within-column reordering real.
- Ausfallsicherheit (paper fallback): a printable Lageblatt PDF, automatic thermal board
  snapshots, an outage SOP ([`docs/AUSFALL_SOP.md`](docs/AUSFALL_SOP.md)), and a startup
  checklist task.
- Reliability hardening for the public demo: audit-log retention sweep
  (`background/audit_cleanup.py`), a global exception handler with request IDs
  (`middleware/request_id.py`), endpoint hardening (admin-gated demo reset, `PRINT_AGENT_TOKEN`,
  WebSocket room auth), and per-session demo sandbox events (`POST /api/demo/sandbox`).
- Training mode depth: auto-generated incidents wired live, Divera intake drills, escalation
  injects, adjustable sim tempo, one-tap Rückfahrt, and simulated GPS drives from the
  Übungssteuerung – all isolated by the `training_flag`.
- QR walk-in print jobs and a generic `qr_code` job type for the thermal print agent.

### Changed
- The board sync path was reworked for robustness: serialized reorders, drag-aware reloads, WS
  recovery, single-commit status operations, and stale-reload discarding – debounced edits are no
  longer lost on tab close, and newer local changes are never clobbered by a late reload.
- Alembic is the single source of schema truth: `create_all` was dropped from boot, so the schema
  only ever changes through a migration.
- Onboarding resolved without a welcome card: shortcut discoverability is the ⌘K command palette
  (also `?`); the 409 conflict copy was softened to "Von anderer Person geändert".
- Blocking photo and Excel work moved off the event loop; driver reassignment and vehicle moves
  are now atomic.

### Fixed
- **Self-hosting outside Railway now actually works.** KP Rück had only ever been deployed to
  Railway, and that was baked into paths that looked platform-neutral. Found by building the
  images and booting the stack end to end:
  - The API proxy forced every redirect target to `https://` (a Railway-edge workaround), so
    against a plain-HTTP backend it attempted TLS on a cleartext port – and since the proxy
    appends a trailing slash, FastAPI's redirect made that the common path: `/backend-api/*`
    returned 502 for everything.
  - The live board never connected: the WebSocket URL applied Railway's
    `X.up.railway.app → X-api.up.railway.app` convention to *any* hostname with three or more
    labels, pointing at a host that doesn't exist. It now uses the deployment's own origin
    (and keeps `ws://` on a plain-HTTP LAN instead of forcing `wss://`).
  - Login was impossible on a trusted-LAN install: `Secure` cookies were forced on in
    production, and browsers drop those over plain HTTP, so signing in failed with no visible
    error. `AUTH_COOKIE_SECURE=false` is now a deliberate opt-out; unset still means secure.
  - Offline map tiles were requested from a hard-coded `localhost:8080`, which no browser on a
    deployment can reach; they now come from `/tiles` on the same origin.
  - The photo volume is mounted where the image actually prepares it, and the frontend health
    probe uses `127.0.0.1` instead of `localhost`, which resolves to IPv6 first while Next
    binds IPv4 only.
- The Divera webhook auto-attach never fails the ACK, and the member sync now counts created
  personnel correctly.
- `/incidents/sync-version` is no longer shadowed by the `/{incident_id}` route.
- A submitted Reko report can no longer silently revert to draft; users are informed whenever an
  action fails instead of a silent revert.
- Lost print jobs are requeued instead of being dropped forever.
- The shared editor account is no longer seeded in production.

_For the full running history before the first release, see the git log._

[Unreleased]: https://github.com/feuerwehr-oberwil/kp-rueck/compare/v0.10.0...HEAD
[0.10.0]: https://github.com/feuerwehr-oberwil/kp-rueck/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/feuerwehr-oberwil/kp-rueck/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/feuerwehr-oberwil/kp-rueck/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/feuerwehr-oberwil/kp-rueck/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/feuerwehr-oberwil/kp-rueck/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/feuerwehr-oberwil/kp-rueck/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/feuerwehr-oberwil/kp-rueck/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/feuerwehr-oberwil/kp-rueck/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/feuerwehr-oberwil/kp-rueck/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/feuerwehr-oberwil/kp-rueck/releases/tag/v0.1.0
