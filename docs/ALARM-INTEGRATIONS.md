# Alarm-Anbindung (generische Webhook-Schnittstelle)

KP Rück nimmt Alarme aus **jedem** Dispositions- oder Alarmierungssystem entgegen
– nicht nur aus DIVERA 24/7. Ein einzelner HTTP-Aufruf genügt; es braucht kein
SDK, keinen Anbieter-Account und keine Anpassung im Quellcode.

Eingehende Alarme landen im **Eingangspool** (in der App: der **Alarmeingang**, ein Fenster
über dem Board, geöffnet über das Eingangs-Symbol neben der Glocke), werden automatisch als
Einsatz an das laufende Ereignis angehängt ([welches das ist](#welches-ereignis-nimmt-den-alarm))
und erscheinen in Echtzeit auf allen verbundenen Geräten. Einsatzart und Priorität werden aus
Titel/Text abgeleitet (gleiche Logik wie bei DIVERA-Alarmen), sofern der Sender sie
nicht selbst mitliefert (`type`, `priority`).

## Endpunkt

```
POST /api/alarms
Content-Type: application/json
```

**Authentifizierung:** gemeinsames Secret, wahlweise als Query-Parameter
(`?secret=...`) oder als Header (`X-Webhook-Secret: ...`).

Ohne konfiguriertes oder mit falschem Secret antwortet der Endpunkt mit `403`. Das gilt
seit 2026-07 genauso für den Divera-Adapter (`POST /api/divera/webhook`) – der hat die
Prüfung bei leerem Secret vorher übersprungen und war damit offen. Beide Wege gehen jetzt
durch dieselbe Prüfung.

Es gibt drei Wege an dieses Secret, und sie stehen hier in der Reihenfolge, in der man sie
nehmen sollte.

### 1. In der `.env` setzen (der bevorzugte Weg)

Eine Zeile, selbst gewählt, und damit muss nichts ausgelesen werden:

```bash
ALARM_WEBHOOK_SECRET=…      # erzeugen mit: openssl rand -hex 24
```

Die Umgebungsvariable **gewinnt über den Datenbankwert**
(`backend/app/services/settings.py`, `get_alarm_webhook_secret`). Das ist der Weg, mit dem
sich eine Station vollständig aus einer Datei bereitstellen lässt: Wert setzen, Stack
starten, Leitstelle konfigurieren – kein SQL, kein Schritt, der sich nicht skripten lässt.

### 2. In der Anwendung anzeigen oder neu erzeugen (Administrator)

Ist die Variable leer geblieben, erzeugt der erste Start ein Secret in der
`settings`-Tabelle – und um daran heranzukommen, braucht es seit 2026-08 keine
Datenbank-Shell mehr. Zwei Endpunkte, beide **nur für Administratoren**, beide auf
10 Anfragen/Minute begrenzt:

| Endpunkt | Zweck |
|----------|-------|
| `GET /api/settings/alarm-webhook-secret` | Zeigt den aktuell gültigen Wert und sagt dazu, woher er kommt: `source: "env"` (aus der `.env` gepinnt) oder `source: "database"`. |
| `POST /api/settings/alarm-webhook-secret/rotate` | Erzeugt einen neuen Wert, speichert ihn und gibt ihn genau einmal im Klartext zurück. |

Beides steht im Audit-Log – auch das blosse Anzeigen, denn «jemand hat nachgeschaut» ist
der Eintrag, der zählt. Der Wert selbst wird nie dorthin geschrieben.

⚠️ **Rotieren wird mit `409` abgelehnt, solange `ALARM_WEBHOOK_SECRET` in der `.env`
steht.** Das ist Absicht und keine Einschränkung: die Rotation würde den Datenbankwert
ändern, den in diesem Fall niemand liest. Die Antwort hiesse «rotiert», die Station gäbe
das neue Secret an ihre Leitstelle weiter – und ab dann würde jeder Alarm abgelehnt. Ein
gepinntes Secret wechselt man in der `.env` und startet den Backend-Container neu.

Der generische `PATCH /api/settings/alarm_webhook_secret` antwortet dagegen für **jeden**
mit `403` (`GENERIC_WRITE_DENY_REASONS` in `backend/app/services/settings.py`). Vorher
konnte dort jeder Editor den Schlüssel überschreiben, ohne ihn je lesen zu dürfen – also
schreiben ohne lesen, ausgerechnet bei der Berechtigung, mit der man Einsätze auf die Lage
schreibt. Dasselbe gilt weiterhin fürs Lesen: `GET /api/settings/` maskiert den Wert und
`GET /api/settings/alarm_webhook_secret` antwortet mit `403`, damit ihn nicht jeder
angemeldete Benutzer – auch ein reiner Viewer – mitliest.

### 3. Direkt aus der Datenbank (Notnagel)

Nur für eine Installation, deren Oberfläche gerade nicht erreichbar ist oder auf der kein
Administrator-Login zur Hand ist:

```sql
SELECT value FROM settings WHERE key = 'alarm_webhook_secret';
```

Das war einmal der dokumentierte Normalweg. Er funktioniert weiterhin, aber ein Setup-Schritt,
für den man eine Datenbank-Shell aufmachen muss, ist keiner, den wir einer Wehr zumuten
wollen.

## Payload

| Feld        | Typ            | Pflicht | Beschreibung |
|-------------|----------------|---------|--------------|
| `title`     | string (≤255)  | **ja**  | Alarmtitel, z.B. `"FEUER Dachstockbrand"`. Einsatzart/Priorität werden daraus abgeleitet. |
| `source`    | slug (≤16)     | nein    | Kennung des sendenden Systems, klein geschrieben (`a-z`, `0-9`, `-`, `_`). Standard: `"webhook"`. Reserviert (abgelehnt mit `422`): `divera`, `feld`, `intake`, `manual`, `migrated`, `operator`, `training` (`RESERVED_ALARM_SOURCES` in `backend/app/schemas/alarms.py`). |
| `source_id` | string (≤255)  | nein    | Alarm-ID im sendenden System. Wenn gesetzt, werden Wiederholungen derselben `(source, source_id)`-Kombination **dedupliziert** (idempotent – gefahrlos erneut senden). |
| `text`      | string (≤5000) | nein    | Meldungstext / Details. |
| `address`   | string (≤500)  | nein    | Einsatzadresse (Anzeige + Lageblatt). |
| `lat`/`lng` | float          | nein    | Koordinaten (WGS84); nur **beide zusammen** gültig. Andere Werte (z. B. Landeskoordinaten) werden ignoriert; der Alarm kommt an, den Pin sucht KP Rück dann über die Adresse ([unten](#pin-aus-der-adresse)). |
| `number`    | string (≤50)   | nein    | Referenznummer des Senders, z.B. `"E-501"`. |
| `type`      | string (≤50)   | nein    | Einsatzart, einer der 13 Werte `brandbekaempfung`, `elementarereignis`, `strassenrettung`, `technische_hilfeleistung`, `oelwehr`, `chemiewehr`, `strahlenwehr`, `einsatz_bahnanlagen`, `bma_unechte_alarme`, `dienstleistungen`, `diverse_einsaetze`, `gerettete_menschen`, `gerettete_tiere`. **Schlägt die Stichwort-Erkennung**; ein unbekannter Wert fällt auf die Erkennung zurück, statt den Alarm abzulehnen. |
| `priority`  | string (≤20)   | nein    | `low` / `medium` / `high` (Gross/Klein egal). Schlägt die Erkennung ebenso; unbekannt → Erkennung. |
| `started_at`| ISO-8601-Zeit  | nein    | Wann der Alarm beim Sender losging. Wird mit der Nutzlast gespeichert. |
| `upstream_source` + `upstream_id` | string (≤16, Slug) + string (≤128) | nein | Der Alarm, aus dem eine Übergabe stammt (z.B. `divera` + Divera-ID). **Beide oder keiner** – einer allein ergibt 422. KP Rück nutzt das Paar nur von `kp-front`: ist der Alarm schon im Pool, antwortet es mit ihm (`created: false`) und legt nichts an; ein ohne Karte ausgeblendeter Alarm zählt nicht. Von jedem anderen Absender nimmt es das Paar an und ignoriert es. KP Front antwortet mit dem Einsatz, der den Alarm schon hat. |

`address` ist in der Webhook-API bewusst optional (ein Dispatchsystem liefert nicht immer eine);
das In-App-Telefonformular unter `/alarm` verlangt dagegen vor dem Senden einen Einsatzort –
Adresse oder Pin –, weil ein Schadenplatz ohne Ort das eine ist, was dieses Formular nicht
produzieren darf.

### Pin aus der Adresse

Kommt ein neuer Alarm mit Adresse, aber ohne brauchbare Koordinaten, sucht KP Rück die Adresse und
setzt den Pin – bei jedem Absender (Divera, FireHub, `POST /api/alarms`), auch im Alarmeingang.

- **Der Alarm wartet nie darauf.** Antwort, Karte und Meldung ans Brett kommen zuerst, der Pin kurz
  danach. Bei vielen Alarmen auf einmal folgen die Pins nacheinander, höchstens etwa alle fünf Sekunden einer.
- **Nur ein eindeutiger Treffer zählt:** Strasse und Hausnummer, genau einmal in der eigenen Gemeinde
  (Einstellungen: Ort und Koordinaten des Magazins). `Teststrasse 12, Oberwil` geht, und auch
  `Oberwil (BL), Teststrasse 12`, wie Divera es schreibt. Fehlt der Ort oder die Hausnummer, steht noch
  anderer Text in der Adresse (etwa ein Gebäudename) oder liegt sie in einer anderen Gemeinde, bleibt die Karte ohne Pin, bis
  jemand ihn setzt.
- **Von Hand Gesetztes bleibt:** ein Pin, eine inzwischen geänderte Adresse, eine gelöschte Karte.
- **Der erste Ort zählt:** Schickt der Absender später eigene Koordinaten, bleibt der Pin aus der Adresse.
- Antwortet der Adressdienst nicht, bleibt die Karte ohne Pin; es wird später nichts nachgeholt.
- `GEOCODING_PROVIDER=disabled` schaltet es ab. Was an den Adressdienst geht:
  [PRIVACY.md](../PRIVACY.md#online-services-and-integrations).

## Antwort

```json
{
  "status": "ok",
  "created": true,
  "emergency_id": "f82b73b7-…",
  "auto_attached_incident_id": null
}
```

- `created: false` bedeutet: Wiederholung einer bereits bekannten
  `(source, source_id)`-Kombination – der bestehende Pool-Eintrag wurde bestätigt,
  nichts wurde doppelt angelegt.
- `auto_attached_incident_id` ist gesetzt, wenn der Alarm automatisch als
  Einsatz an ein Ereignis angehängt wurde
  ([welches](#welches-ereignis-nimmt-den-alarm)). Ein Alarm,
  dessen `started_at` (Divera: `ts_create`) mehr als 24 Stunden zurückliegt,
  wird nie automatisch angehängt; er bleibt im Pool für das Anhängen von Hand.

## Welches Ereignis nimmt den Alarm?

- Das **neueste laufende**: offen, keine Übung, Auto-Anhängen aktiviert, und in den letzten
  24 Stunden kam ein Alarm oder hat jemand daran gearbeitet (Einsätze, Verlauf, Appell,
  Zuweisungen; GPS-Automatik zählt nicht). Ein vergessenes Ereignis fängt also nichts mehr auf.
- Ist beim einzigen laufenden Ereignis das Auto-Anhängen **aus** (`auto_attach_divera`), bleibt der
  Alarm im Alarmeingang.
- Gibt es keines, **eröffnet der Alarm selbst eines** – auch während einer Übung. Es heisst nach
  Einsatzart und Tag («Elementarereignis, 1. Januar»), und jeder Bildschirm erfährt es sofort.
  Von selbst wechselt dorthin: ein Bildschirm ohne Ereignis, einer, der beim Öffnen von KP Rück ein
  ruhiges oder archiviertes gemerkt hat, und eine Wandanzeige oder reine Ansicht, deren Ereignis
  ruhig ist. Ein Pult mit offenem Ereignis bleibt dort und zeigt den Hinweis mit «Öffnen». Zwei Alarme in derselben Sekunde landen im selben Ereignis.
- Rührt es 24 Stunden lang niemand an, wandert es von selbst ins Archiv. Sobald jemand etwas
  darin getan hat, bleibt es offen, bis es jemand archiviert.
- «Rückgängig» des einzigen Alarms archiviert das Ereignis, das er eröffnet hat, wenn sonst nichts
  darin ist und es noch so heisst.
- Übungsalarme, archivierte und über 24 Stunden alte Alarme eröffnen nichts und bleiben im
  Alarmeingang. Ebenso, was KP Rück selbst über Divera verschickt hat (Ausalarmierung, Testalarm).
- Ein Divera-Alarm aus der Abfrage ohne lesbare Alarmzeit kommt ins laufende Ereignis, eröffnet
  aber keines: er kann alt sein.
- Ein Ausfall-Notebook und die öffentliche Demo eröffnen keines.

Wer trotzdem ein neues Ereignis erstellt, kann die frischen Alarme mitnehmen: Der Dialog bietet
jeden Einsatz der letzten 24 Stunden an, an dem noch niemand gearbeitet hat. Die Karte zieht mit
allem um, was darauf steht, und bekommt dort die nächste Nummer.

## Stabilität der Schnittstelle

Worauf sich ein sendendes System verlassen kann:

- **Nur additiv.** Neue optionale Felder können dazukommen; bestehende werden innerhalb einer
  Hauptversion nicht entfernt, umbenannt oder verschärft. Unbekannte Felder im Payload werden
  **ignoriert** – zusätzliche Schlüssel zu senden ist also gefahrlos und vorwärtskompatibel.
- **Eine brechende Änderung an diesem Endpunkt ist ein MAJOR-Release**, mit Migrationshinweis
  im [`CHANGELOG.md`](../CHANGELOG.md). Sie passiert nie in einem Patch.
- **Die Idempotenz gehört zum Vertrag**, nicht zur Implementierung: dieselbe
  `(source, source_id)`-Kombination erneut zu senden ist immer sicher.

## Beide anbinden: KP Rück und KP Front

KP Front hat einen Endpunkt mit demselben Namen und derselben Idee. Es bleiben **unabhängige
Implementierungen ohne gemeinsames Paket** – aber seit dem **2026-08-11 nehmen beide dieselbe
Nutzlast an**. Vorher taten sie es nicht, und das war die unangenehmste Sorte Fehler: gleicher
Pfad, gleicher Zweck, und die reservierten Slugs sorgfältig synchron gehalten – es *sah*
vereinheitlicht aus. Ein Relais gegen KP Rück bekam von KP Front eine 422, weil `source_id`
dort Pflicht war, und drei Felder fielen jeweils still unter den Tisch.

Angeglichen wurde in beide Richtungen, jeweils rückwärtskompatibel (kein bestehender Sender
bricht):

| Feld | Portabel | Hinweis |
| --- | --- | --- |
| `title` | ✅ bei beiden Pflicht | – |
| `source` | ✅ | Höchstens 16 Zeichen und nach `^[a-z0-9][a-z0-9_-]*$` – KP Front ist strenger |
| `source_id` | ✅ | **Bei beiden optional** (KP Front seit 2026-08-11). Ohne ihn gibt es **keine Deduplizierung**: eine Wiederholung erzeugt bei beiden einen zweiten Eintrag. Wer wiederholen kann, sendet ihn |
| `text`, `address` | ✅ | KP Front kürzt eine Adresse über 255 Zeichen (mit «…» am Ende) und eröffnet den Einsatz; der Text ist portabel bis 5000 |
| `lat` + `lng` | ✅ | WGS84, nur beide zusammen |
| `number` | ✅ angenommen | KP Rück zeigt ihn im Pool («E-123»); KP Front speichert ihn beim Einsatz und findet ihn in der Suche |
| `type`, `priority` | ⚠️ nur `priority` `HIGH`/`LOW` | KP Rück nimmt beide seit 2026-08-11 und **lässt sie die Stichwort-Erkennung schlagen** (gross/klein egal). Unbekannte Werte fallen auf die Erkennung zurück, statt den Alarm abzulehnen – ein Tippfehler in einem optionalen Feld darf keinen Alarm kosten. Werte hier: `type` = die 13 Einsatzarten (siehe [Payload](#payload)), `priority` = `low`/`medium`/`high`. KP Front nimmt nur `HIGH`/`LOW` (`medium` ist dort eine 422) und speichert `type` wörtlich. **Ein Relais an beide** sendet `priority` als `HIGH` oder `LOW` und lässt `type` weg (oder übersetzt ihn je Ziel). Die Übergabe an KP Front macht aus «Niedrig» und «Mittel» «Normal» und sagt es in der Vorschau |
| `started_at` | ✅ angenommen | Wann der Alarm beim Sender losging. KP Front setzt damit `started_at`, KP Rück legt ihn zur Nutzlast |
| `upstream_source` + `upstream_id` | ✅ angenommen | Beide oder keiner (sonst 422 bei beiden); ein reservierter Slug ist hier erlaubt. KP Front sucht damit den Einsatz, der den Alarm schon hat, KP Rück den Alarm im Pool – nur für `kp-front`, sonst ignoriert es das Paar |

Reservierte `source`-Slugs beider Seiten meiden: `divera`, `feld`, `intake`, `manual`,
`migrated`, `operator`, `training` (KP Rück reserviert bewusst die Vereinigung beider Listen).

**Keinen gemeinsamen Parser für die Antwort schreiben.** Die *Antworten* sind bewusst NICHT
angeglichen – sie benennen verschiedene Dinge. KP Rück antwortet mit
`{"status": …, "created": …, "emergency_id": …, "auto_attached_incident_id": …}` (der Alarm
landet in einem Pool und wird vielleicht angehängt), KP Front mit
`{"incident_id": …, "created": …}` (der Alarm *ist* der Einsatz). Nur `created` bedeutet auf
beiden Seiten dasselbe. Auch die Statuscodes: KP Front antwortet 201 bei neu und 200 bei
bekannt, KP Rück immer 200.

## Aus KP Front: von Hand eröffnete Einsätze

Einen Einsatz, den jemand in KP Front von Hand eröffnet, schickt KP Front von selbst an
`POST /api/alarms` (`source` = `kp-front`, `source_id` = die ID des Einsatzes dort). Hier verhält er
sich wie jeder Alarm: Alarmeingang, Auto-Anhängen. Eingeschaltet wird es in KP Front, mit der Adresse
dieses Endpunkts und dem Alarm-Webhook-Secret von KP Rück (`KP_RUECK_ALARM_URL`, `KP_RUECK_ALARM_SECRET`).

- **Nie gesendet:** eine Übung, ein Einsatz aus einem Alarm, ein von KP Rück übergebener Einsatz.
- **Neue Adresse:** nur bei `kp-front` zählt die Adresse einer Wiederholung. Die Karte bietet sie als
  «Neue Adresse» an; ein Alarm ohne Karte übernimmt sie. Die Wiederholung eines anderen Absenders
  ändert nichts.
- **Derselbe Anruf über DIVERA:** ist der DIVERA-Alarm in KP Front am Einsatz angehängt, nennt KP Front
  ihn, und es entsteht keine zweite Karte, falls er hier schon im Pool ist. Eine später in KP Front geänderte Adresse kommt dann hier nicht an. Sonst entstehen zwei
  Karten, und die spätere trägt «mögliches Duplikat», wenn Adresse oder Ort passen.
- **KP Rück nicht erreichbar:** KP Front versucht es bis zu 24 Stunden lang wieder.

Mit `KP_FRONT_LINK` folgen sich Karte und Einsatz danach gegenseitig: [`LIVE-LINK.md`](LIVE-LINK.md).

## An KP Front übergeben

Der umgekehrte Weg, ein Einsatz nach dem anderen: «An KP Front übergeben» in der Fusszeile des
Einsatz-Details schickt diesen Einsatz an KP Fronts `POST /api/alarms`, und KP Front legt daraus
einen eigenen Einsatz an. Der Einsatz bleibt hier auf dem Board. Danach wird nichts
synchronisiert – ausser einer Korrektur der Adresse (unten) und dem, was die
[Live-Verbindung](LIVE-LINK.md) überträgt, wenn sie eingeschaltet ist.

- **Einschalten:** `KP_FRONT_ALARM_URL` (KP Fronts Endpunkt vollständig,
  `https://front.example.org/api/alarms`) und `KP_FRONT_ALARM_SECRET` (KP Fronts
  Alarm-Webhook-Secret, als `X-Webhook-Secret`). Beide oder keiner – eines allein stoppt den Start.
  Unverschlüsseltes `http` nur zu diesem Rechner (ein Test-Stub); kein Proxy aus der Umgebung.
- **Was gesendet wird:** die portable Nutzlast oben – `title`, `text` (die Meldung, darunter
  «Übergeben von KP Rück · Einsatz 14»), `address`, `lat`/`lng`, `type` (die Einsatzart als
  deutsches Label, wie KP Front sie führt), `priority` (`HIGH` bei «Hoch», sonst `LOW`),
  `started_at` (die früheste Alarmzeit seiner Alarme, sonst wann er hier erfasst wurde), `number`, `source` = `kp-rueck` und `source_id` =
  die ID des Einsatzes. Kam der Einsatz als Alarm (eine Karte aus dem Pool), dazu
  `upstream_source` + `upstream_id` = Sender und Alarm-ID von damals, z.B. `divera` + die
  Divera-ID. Ein hier erfasster Einsatz, in den genau ein Alarm zusammengeführt wurde, nennt
  diesen; bei zwei verschiedenen Alarmen geht keiner mit. Die Bestätigung zeigt den Alarm.
- **Was hier bleibt:** Kontakt und Telefonnummer (die Nutzlast hat kein Feld dafür – per Funk
  weitergeben), Notizen, Kräfte. Was in der Meldung steht, geht mit – die Bestätigung sagt es.
- **Was bestätigt wird, geht:** die Bestätigung zeigt die Nutzlast selbst
  (`GET /api/incidents/{id}/kp-front`, mit einem Fingerabdruck), das Senden
  (`POST …/kp-front`, `{"fingerprint": …}`) trägt den Fingerabdruck zurück. Hat sich der Einsatz
  dazwischen geändert, sendet die App nichts (409 `kp_front_changed`) und zeigt die neue Fassung.
- **Einmal:** KP Front legt pro `(source, source_id)` einen Einsatz an. Ein zweiter Klick, eine
  Wiederholung nach einem Timeout oder dieselbe Übergabe von der Standby-Box ergibt keinen
  zweiten. Hier wartet die App auf KP Fronts Antwort, dann schreibt sie die Verlauf-Zeile
  «An KP Front übergeben» – bei `created: false` «An KP Front gesendet, nicht bestätigt» – und
  markiert die Karte («an KP Front 21:04»). Ohne lesbare Antwort zeigt die Karte nichts davon:
  nochmals senden.
- **Offenes Senden und Zusammenführen:** vor dem Senden steht die Nutzlast in
  `incidents.kp_front_handoff_started`, bis KP Front antwortet; eine klare Ablehnung (4xx) nimmt sie
  wieder weg. Wird die Karte inzwischen zusammengeführt, sendet die verbleibende Karte ihren Stand
  unter der Referenz des offenen Sendens (`source_id` = jene Karte), und KP Front antwortet mit dem
  Einsatz, den es vielleicht schon hat. Eine späte Antwort markiert auch die verbleibende Karte.
  Treffen sich zwei offene Senden, nennt `upstream_source` + `upstream_id` das andere: seinen Alarm,
  sonst `kp-rueck` + die ID jener Karte. Es zählt der Alarm, den die Karte jetzt hat, nicht einer,
  der mit «Trennen» wegging. Ein dritter Bezug (ein weiteres offenes Senden, ein fremder Alarm) und
  ein zweites Senden aus einem Alarm des generischen Webhooks lassen sich so nicht nennen: dort kann
  KP Front einen zusätzlichen Einsatz anlegen. «Trennen» lässt jeder Karte ihr eigenes Senden.
- **Bestätigt ist nur `created: true`:** dann hat KP Front seinen Einsatz aus dieser Fassung
  angelegt (`incidents.kp_front_handoff_sent`). `created: false` heisst nur, dass KP Front einen
  Einsatz dazu hat: es behält seine Fassung, bietet eine neue Adresse der Mannschaft an, solange
  der Einsatz dort offen ist (kp-front #995), tut auf einem geschlossenen nichts – und antwortet
  jedes Mal gleich. Diese Nutzlast steht in `incidents.kp_front_handoff_unconfirmed`, und die Karte
  bleibt amber: per Funk abgleichen.
- **Chip der Karte** (`kp_front_status` im Board): grau «an KP Front 21:04» (`same`; `unknown` für
  bestätigte Übergaben von vor der Speicherung), amber «· seither geändert» (`changed`),
  «· gesendet, nicht bestätigt» (`unconfirmed`: KP Front hatte den Einsatz schon, etwa den Divera-Alarm in beiden
  Apps) und «· Korrektur gesendet, nicht bestätigt» (`correction_unconfirmed`).
- **Per Funk abgeglichen:** der ambere Chip ist ein Knopf (Editoren, Desktop). Er zeigt Einsatzort,
  Koordinaten und Meldung zum Vorlesen; «Per Funk abgeglichen» (`POST …/kp-front/radio` mit dem
  Fingerabdruck der gezeigten Fassung) macht ihn grau: «· ✓ per Funk 21:15» (`radio`). Das gilt
  für die vorgelesene Fassung: jede spätere Änderung der Karte (`changed`) und eine Korrektur mit
  anderem Inhalt machen ihn wieder amber. «Zurücknehmen» am grauen Chip (`DELETE`) auch. Beides steht im Verlauf;
  an KP Front geht nichts.
- **Korrektur der Adresse:** hat sich die Adresse seit dem letzten Senden geändert, öffnet derselbe
  Knopf «Korrektur an KP Front senden?» mit alter und neuer Adresse und Koordinate. Das Senden
  wiederholt Referenz, Alarmzeit und Alarm-Paar der letzten Fassung mit dem jetzigen Stand: KP Front
  sucht zuerst die erste Übergabe unter dieser Referenz, dann den Alarm. Auf einem Einsatz, den KP
  Front noch hat, zählen nur Adresse und Koordinate. Die Antwort sagt `corrected: true`, der Verlauf
  «Korrektur an KP Front gesendet, nicht bestätigt: alt → neu»; Fassung und Zeit der Übergabe
  bleiben. Hat KP Front seinen Einsatz gelöscht, legt es einen neuen an (`created: true`): eine neue
  Übergabe. Ging die Antwort auf eine Korrektur verloren, bleibt die Karte
  «seither geändert» und lässt sich nochmals senden, auch mit der alten Adresse: nur so nimmt KP
  Front das Angebot der verlorenen Korrektur zurück. Keine Korrektur auf eine leere Adresse und
  keine von einer Karte, die die Übergabe nur aus einer Zusammenführung hat.
- **Kein zweiter Einsatz für denselben Alarm:** ein Divera-Alarm erreicht beide Apps. Hat KP
  Front den Alarm (`upstream_source` + `upstream_id`) schon in einem Einsatz, antwortet es
  `created: false` mit diesem Einsatz, statt einen zweiten anzulegen – die App sagt es wie oben.
- **Aus:** im Demo, in einer Übung (dort zeigt jede Übung den Knopf, auch ohne KP Front: die
  Liste und wie man die Übergabe per Funk übt; Senden bleibt aus), für eine Karte aus einem
  Übungsalarm oder aus der Übungssteuerung auch dann, wenn das Ereignis keine Übung mehr ist, auf `DEPLOYMENT_ROLE=staging` und auf dem System, das das
  Ereignis gerade nicht führt (Standby, [`STANDBY.md`](STANDBY.md)) – dort übergibt das andere.
  `GET /api/integrations` meldet den Zustand unter `kp_front` (`off`, `demo`, `blocked`, `ready`).

## Beispiel

```bash
curl -X POST "https://<backend>/api/alarms" \
  -H "X-Webhook-Secret: <secret>" \
  -H "Content-Type: application/json" \
  -d '{
    "source": "leitstelle",
    "source_id": "A-2026-0815",
    "title": "FEUER Dachstockbrand",
    "text": "Starke Rauchentwicklung, Person im Gebäude vermutet",
    "address": "Hauptstrasse 12, 4410 Liestal",
    "lat": 47.4839,
    "lng": 7.7347
  }'
```

## Verhalten im System

- **Pool:** Alarme erscheinen im Alarmeingang (unter «Neu», gezählt auf dem Symbol in der
  Kopfleiste); Nicht-DIVERA-Alarme tragen
  ein Badge mit ihrem `source`-Slug (z.B. `LEITSTELLE`).
- **Auto-Anhängen:** identisch zu DIVERA – der Alarm wird als neuer Einsatz
  (Status «Eingegangen») an das neueste aktive Ereignis mit aktiviertem
  Auto-Anhängen gehängt; sonst bleibt er zum manuellen Anhängen im Pool.
- **Ableitung:** Einsatzart (FEUER→Brandbekämpfung, VU→Strassenrettung, …) aus dem Titel und
  Priorität (lebensbedrohliche Stichworte→hoch) aus Titel/Text – ausser der Sender liefert
  gültige `type`/`priority`, die dann gewinnen. Die Stichwortliste ist
  nicht alarmierungssystem-spezifisch: sie steht in `backend/app/data/alarm_keywords.json`
  und wird byte-identisch mit KP Front geteilt (siehe `docs/RUNNING-BOTH.md`).
- **Rate-Limit:** 10 Anfragen/Minute pro IP.

## Abgrenzung zu den Adapter-Endpunkten

| Weg | Endpunkt | Zweck |
|-----|----------|-------|
| Generischer Webhook | `POST /api/alarms` | Jedes System (Leitstelle, Alamos, eigenes Skript, …) |
| DIVERA-Adapter | `POST /api/divera/webhook` | Natives DIVERA-24/7-Payload-Format |
| FireHub-Adapter | `POST /api/firehub/webhook` | Natives FireHub-Payload (Tercero), Trigger «Einsatzstart»/«Einsatzende» |
| Telefon/Schalter | `/alarm?token=…` (Intake-Formular) | Manuelle Erfassung ohne Login |

Alle Wege führen in denselben Pool und dieselbe Auto-Anhängen-Logik.

### FireHub (Tercero)

FireHub bietet für unseren Bedarf **keine** öffentliche REST-Schnittstelle, aber
**frei definierbare Webhooks** auf die Trigger «Einsatzstart» und «Einsatzende». Die Wehr
zeigt diese beiden Webhooks auf `POST /api/firehub/webhook`; serverseitig ist nichts zu
konfigurieren. Das JSON-Schema ist bei FireHub **fix** (nicht pro Webhook anpassbar), die
Ziel-URL dagegen frei – deshalb läuft die Authentifizierung über den **`?secret=…`-Query-
Parameter in der URL** (derselbe Alarm-Webhook-Secret wie oben; ein eigener Header ist bei
fixem Schema nicht möglich).

Gesendetes Payload (Tercero, bestätigt 2026-08):

```json
{
  "operation": {
    "opsID": 1,          // stabiler Identifier – ändert sich NIE → Idempotenz + start↔end-Verknüpfung
    "opsNumber": 1,      // nur Anzeige-Referenz ("E-1"); KANN sich ändern (Zusammenlegung/Nachtrag)
    "category": "firealarm",
    "title": "Oberwil: Feueralarm",
    "street": "Teststrasse 112",
    "city": "Oberwil",   // von Tercero neu ergänzt, damit die Strasse allein nicht mehrdeutig ist
    "created": "2026-08-24T18:25:07.000Z"
  },
  "status": "OK",
  "trigger": { "type": "operation", "action": "start", "techName": "operation_start" }
}
```

- **`action: "start"`** → Alarm landet im Pool (dedupliziert über `opsID`) und hängt sich –
  wie ein DIVERA-Alarm – automatisch ans aktive Ereignis an. Die Adresse wird aus
  `street` + `city` zusammengesetzt.
- **`action: "end"`** → wird **nur vermerkt**, nicht ausgeführt: es entsteht eine Zeile im
  `audit_log` (`firehub_operation_end`, ohne Benutzer) – **nicht** im Verlauf –, verknüpft mit dem Einsatz, falls der Alarm aufs Brett
  übernommen wurde. Der Kartenstatus wird **nicht** geändert – das Schliessen einer
  Schadenplatz-Karte (samt Freigabe von Personal/Fahrzeugen) bleibt die Entscheidung der
  operierenden Person. Eine Wehr, die den Vermerk nicht will, verdrahtet den
  Einsatzende-Webhook schlicht nicht. Ein `end` ohne bekannten `start` ist ein No-op.
  (KP Front, das den Einsatzrapport führt, nutzt denselben `end`, um die Endzeit im
  Rapport zu stempeln – siehe dortiges `ALARM-INTEGRATIONS.md`.)
- **Grenzen heute:** FireHub sendet `street` + `city`, aber **keine Koordinaten** – den
  Pin sucht KP Rück über die Adresse ([Pin aus der Adresse](#pin-aus-der-adresse); Felder `lat`/`lng` sind bereits vorgesehen,
  falls Tercero sie nachliefert). Personal-/Rückmeldedaten sind bei FireHub vorhanden, werden
  aber (noch) nicht per Webhook mitgeschickt.

## DIVERA-Rückmeldungen («Anrückend»)

Wer auf einen DIVERA-Alarm «Komme» (oder einen gleichbedeutenden Status) gedrückt hat, steht im
Appell und oben in der Personen-Leiste unter **Anrückend**: die Zahl («4 kommen») und die Namen mit
Grad und einem Klick zum Einchecken. «Kommt nicht» wird nicht angezeigt; es zählt nur, damit ein
späteres Nein ein früheres Ja aufhebt. Keine Antwortzeit, keine geschätzte Ankunft, keine
Status-Namen, keine Notizen. Wer an diesem Ereignis schon anwesend war – auch wer wieder gegangen
ist –, fällt heraus. Es zählen nur Alarme der letzten 6 Stunden (nach DIVERA-Alarmzeit); bei
mehreren Alarmen gilt pro verknüpfter Person der neuere Alarm; Unverknüpfte zählen mit dem höchsten
Stand eines Alarms, ihr späteres Nein zieht dort nichts ab. **Eine DIVERA-Antwort meldet nie jemanden an**;
anwesend ist man erst durch den Klick an der Tafel oder den Check-in-Link.

- **Quelle:** dieselbe `GET /alarms`-Antwort, die der Fallback-Poll ohnehin holt (nur solange
  jemand verbunden ist, Intervall `DIVERA_POLL_INTERVAL_SECONDS`). Pro Alarm `ucr_answered`
  (`{status: {ucr: {ts, note}}}`; leer kommt `[]`). Kein zusätzlicher DIVERA-Endpunkt, nur lesend.
- **Beim Poll eingeordnet und reduziert:** pro Person zählt innerhalb eines Alarms die letzte
  Antwort (`ts`); dann wird sie als «kommt» / «kommt nicht» eingeordnet (siehe unten) und alles
  andere verworfen – Zeit, Notiz, Status-Id und alles, was weder ja noch nein ist.
- **Status-Namen:** `GET /pull/all` → `cluster.status`. Übernommen aus dem Mannschafts-Abgleich,
  wenn der lief; sonst höchstens alle 6 h und nur, wenn ein Alarm Antworten trägt – oder eine
  Antwort unter einer unbekannten Status-Id liegt. Nie öfter als alle 15 min, mit eigenem
  5-s-Timeout. Nur zum Einordnen, nicht gespeichert.
- **Person:** die DIVERA-UCR-Id ist die `divera`-Identität in `personnel_external_identities`
  (die der Mannschafts-Abgleich setzt). Antworten ohne verknüpfte Person werden nur gezählt.
- **Gespeichert** wird pro Pool-Alarm (`divera_emergencies.responses_json`) nur:
  `{"v": 3, "alarm_ts": …, "people": {"<Personen-Id>": "coming" | "not_coming"},
  "unmapped": {"coming": n, "not_coming": m}}`. Ändert er sich oder wird ein Alarm einem
  Ereignis angehängt, geht `divera_responses_update` per WebSocket an die Tafeln. **Gelöscht**
  wird er 48 h nach dem Eingang des Alarms und sobald das Ereignis archiviert ist (stündlich,
  bei jedem Poll und beim Archivieren) – und danach nie wieder gespeichert. Details in
  `PRIVACY.md`.
- **Endpunkte** (nur Bearbeiter und Administratoren – wie in KP Front; die Rolle «Betrachter»
  bekommt 403, und die Oberfläche fragt für sie gar nicht erst):
  `GET /api/divera/events/{id}/responses` (alle DIVERA-Alarme des Ereignisses, zusammengeführt):
  `counts` (`coming`, `not_coming`, Unverknüpfte
  eingerechnet), `people` (`personnel_id`, `name`, `role`, `tags`, `kind`, `attended`) und
  `unmapped` (nur, wer kommt). Ist DIVERA nicht eingerichtet, kam nichts davon aus DIVERA oder trägt kein Alarm
  der letzten 6 h gespeicherte Antworten (auch: der Einheits-Schlüssel liefert kein
  `ucr_answered`), antworten sie `available: false` mit `reason` `not_configured` /
  `not_linked` / `no_data`, und die Oberfläche zeigt nichts. Der Zugangsschlüssel steht nie in
  der Antwort.

**Einordnung kommt / kommt nicht / anderes** – jede Einheit benennt ihre Status selbst. Reihenfolge:

1. Stations-Einstellung `divera.response_classification` (Einstellungs-Tabelle, per
   `PATCH /api/settings/divera.response_classification`), ein JSON-Objekt, Schlüssel = Status-Id
   oder Status-Name (Gross/Klein und Akzente egal), Wert `"coming"`, `"not_coming"` oder
   `"other"`. Die Id schlägt den Namen:

   ```json
   {"13": "not_coming", "Rückruf erbeten": "other", "Komme später": "coming"}
   ```

2. Sonst der Name: zuerst «kommt nicht» (`nicht`, `nein`, `kein…`, `abwesend`, `verhindert`,
   `Ferien`, `krank`, `pas`, `indisponible`, …), dann «kommt» (`komm…`, `unterwegs`,
   `einsatzbereit`, `verfügbar`, `ja`, `viens`, `j'arrive`, `disponible`, `N min`, …).
3. Sonst «kommt», wenn der Status eine Zeit hat (`time > 0`), sonst «anderes» – und «anderes»
   wird weder gespeichert noch gezählt.

Leer (Standard) reicht für die üblichen Namen «Komme», «Komme in 10 min», «Komme nicht». Weil
beim Poll eingeordnet wird, gilt eine geänderte Einstellung für Antworten ab dem nächsten Poll.
Dieselben Regeln setzt KP Front um.

**Nicht verifiziert:** ob `GET /alarms` mit dem Einheits-Schlüssel `ucr_answered` für alle
Mitglieder füllt oder nur für das, was dieser Schlüssel «sieht». Geprüft wurde mit Fixtures,
nicht gegen DIVERA – das gehört auf eine DIVERA-Test-Einheit, nie auf den Produktivschlüssel.

## Capability-Registry

`GET /api/integrations` (angemeldet) zeigt pro Bereich, welcher Anbieter
konfiguriert ist – Alarmeingang, Ausalarmierung, Personal-Sync (DIVERA oder
publizierter Personenstamm), Fahrzeug-GPS (Traccar) – inklusive Fähigkeiten. Das Frontend rendert die
Anbieter-Namen aus dieser Antwort statt sie fest zu verdrahten; die
generische Webhook-Schnittstelle und das Meldeformular sind immer verfügbar
und werden bewusst nicht als «Anbieter» geführt.

`known_providers` listet zusätzlich **jeden Anbieter, den dieser Build kennt**
– auch die, die hier niemand eingerichtet hat. Die vier Bereichsfelder
beantworten *wer ist gerade aktiv*, diese Liste beantwortet *worauf könnte ich
zeigen*; ohne sie ist ein nicht konfigurierter Anbieter gar nicht auffindbar.
FireHub steht dort ebenfalls, immer mit `configured: false`: es braucht serverseitig keinen
Schlüssel, nur das Alarm-Webhook-Secret, also gibt es nichts, woran «konfiguriert» zu erkennen wäre.
`implemented: false` heisst: der Vertrag ist veröffentlicht, die Anbindung ist
**noch nicht gebaut**. Ein auffindbarer Eintrag, der ehrlich sagt, dass er
nichts tut, ist nützlich – eine Registry, die stillschweigend suggeriert, alles
Aufgelistete funktioniere, ist es nicht.

### Publizierter Personenstamm (`roster-snapshot`)

Eine Wehr, die ihre Mannschaft in einem anderen System führt (Gemeinde-HR, kantonales
Register, ein nächtliches Skript), kann den Personenstamm als JSON-Datei nach einem
veröffentlichten, herstellerneutralen Vertrag ablegen – direkt (`ROSTER_SNAPSHOT_SOURCE`) oder
über den Stations-Index (`STATION_INDEX_SOURCE` → `index.json`, empfohlen). Gebaut und im
Registry-Eintrag `implemented: true`. Alles Weitere – Variablen, Index, Zuordnung,
Deaktivierungs-Grenze, Abgleichs-Bericht, das Verbot medizinischer Felder und die mit KP Front
byte-identisch geteilten Dateien – steht in [ROSTER-SNAPSHOT.md](ROSTER-SNAPSHOT.md). Hier nur,
was dort nicht steht: der Vertrag kennt bewusst auch **keine freie `metadata`-Map**, in der
medizinische Angaben unbenannt ankommen könnten, und eine nicht zuordenbare Person wird im
Bericht gezählt und mit Grund gemeldet, **nie stillschweigend verworfen**.

Die Ausalarmierung läuft intern über ein Provider-Protokoll
(`backend/app/services/alerting/`): ein neuer Anbieter (z. B. Alamos) ist ein
Modul, das `send_alarm(...)` und `send_message(...)` implementiert, plus ein
Eintrag in der Registry – kein Umbau am Endpunkt oder an der Personen-Verknüpfung
nötig (`personnel_external_identities` speichert Identitäten pro Anbieter).

Die beiden Methoden sind **absichtlich getrennt**, und der Unterschied ist kein
technischer: `send_alarm` bietet Personen auf – Sirenenqualität auf jedem Handy,
adressiert an einzeln ausgewählte Personen. `send_message` ist die *Mitteilung*
(bei Divera `/api/v2/news`): eine Information, die alle lesen sollen und von der
niemand geweckt wird – die Standby-Info der Setup-Checkliste ist genau das.
Empfänger sind dabei explizit anzugeben (`group_ids`, oder ein ausdrückliches
`to_everyone=True`); nichts angegeben ist ein Fehler, keine stille Rundsendung an
die ganze Feuerwehr. Ein Anbieter ohne Mitteilungs-Kanal wirft
`MessageNotSupportedError` – er darf nicht heimlich auf einen Alarm ausweichen.
Der Rollen-Riegel eines Deployments (`blocked_domains`) greift für beide gleich.

Für Drucker gilt dasselbe Muster: siehe [docs/PRINT_AGENT.md](PRINT_AGENT.md).

## Eigenes System anbinden (Adapter-Muster)

Wenn das sendende System keine frei konfigurierbaren Webhooks kann (z.B. nur
E-Mail oder SMS), genügt ein kleiner Vermittler (Cloud-Function, Cronjob,
Raspberry Pi), der die Meldung entgegennimmt, auf das obige JSON abbildet und
an `POST /api/alarms` weiterreicht. Der `source`-Slug macht die Herkunft im
Pool sichtbar; die `source_id` macht die Zustellung idempotent.
