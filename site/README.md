# site/ – die öffentliche Landingpage (kp-rueck.ch)

Statische Seite, kein Framework – aber **generiert**, in fünf Sprachen (DE, FR, IT, RM, EN):

```
site/
  index.template.html   ← Struktur und Markup (Text steht hier NICHT)
  404.template.html     ← die eine Fehlerseite für alle Sprachen
  demo.template.html    ← die Warteseite vor der Demo (weckt sie und öffnet ihr Login)
  demo.test.mjs         ← prüft, wohin jede gebaute Warteseite führt
  images.test.mjs       ← prüft, dass jedes Bild existiert, das eine gebaute Seite nennt (srcset)
  content/config.json   ← welche Sprachen es gibt, unter welcher URL, und die Adresse von kp-front.ch
  content/de.json       ← der deutsche Text – die Grundlage
  content/fr.json       ← die Übersetzungen, je über de.json gelegt
  content/it.json
  content/rm.json
  content/en.json
  content/release.json  ← der zuletzt gesehene GitHub-Release (gebaut, eingecheckt)
  landing.css           ← das gemeinsame Design von KP Rück und KP Front (die Seiten tragen es minifiziert und inline)
  theme.js              ← hell/dunkel, wird in jede Seite eingebettet
  fonts/                ← Sora + Spline Sans Mono (variable, gehostet, kein CDN)
  favicon.svg           ← das Tab-Icon, als Datei, die ein Crawler abrufen kann
  apple-touch-icon.png  ← dieselbe Marke randlos in 180 px (iOS-Home-Bildschirm, Lesezeichen)
  shots/                ← Screenshots aus einer echten Instanz: shots/desktop/, shots/phone/
                          (generiert, WebP; shots/dark/<gerät>/ nachts; kleinere Kopien in <gerät>/<breite>/)
  shots/clips/          ← Standbilder der drei Lern-Clips im Streifen «Die App in Clips»
  loops/                ← kurze stumme MP4 über einigen Bildern: loops/<gerät>/, nachts loops/dark/<gerät>/
  capture.mjs           ← nimmt shots/ und loops/ neu auf
  build.mjs             ← baut aus Vorlage + Texten die Seiten
  llms.txt              ← Kurzbeschreibung für Sprachmodelle (von Hand gepflegt)
  CNAME                 ← kp-rueck.ch für GitHub Pages

  index.html            ← gebaut, eingecheckt, wird ausgeliefert
  fr/ it/ rm/ en/index.html  ← dito, je Sprache
  demo/index.html       ← die gebaute Warteseite; fr/demo/, it/demo/, rm/demo/, en/demo/ dito
  404.html              ← gebaut, eingecheckt
  sitemap.xml           ← gebaut, eingecheckt
  robots.txt            ← gebaut, eingecheckt
  dist/…/index.html     ← alles eingebettet, nicht eingecheckt
```

## Bauen

```bash
node site/build.mjs            # fragt GitHub nach dem neusten Release, schreibt index.html, die Sprachseiten, 404.html, sitemap.xml, robots.txt und dist/
node site/build.mjs --offline  # dasselbe aus content/release.json, ohne GitHub zu fragen
node site/build.mjs --check    # schreibt nichts, meldet nur Abweichungen (das macht die CI – offline)
node --test site/demo.test.mjs # führt jede gebaute Warteseite aus: wohin öffnet sie die Demo? (CI)
node --test site/images.test.mjs # nennt eine gebaute Seite ein Bild, das fehlt? (CI)
```

**Nach einem Release neu bauen und committen.** Die Footer-Zeile («Aktuelle Version v… · Datum ·
Release Notes») und `softwareVersion`, `dateModified` und `releaseNotes` der App kommen aus dem
neusten GitHub-Release, gespeichert in `content/release.json`. Ist GitHub nicht erreichbar, bleibt
der gespeicherte Stand; ohne einen fallen Zeile und Eigenschaften ganz weg – nie leer.
`WebPage.dateModified` ist pro Sprachseite der Tag ihrer letzten Änderung: ein Bauen, das nichts
ändert, behält ihn.

⚠️ **`index.html`, die Sprachseiten (`fr/`, `it/`, `rm/`, `en/`), `404.html`, `sitemap.xml` und
`robots.txt` sind Ergebnisse, keine Quellen.** Wer dort hineinschreibt, verliert es beim nächsten
Bauen. Trotzdem sind alle eingecheckt: GitHub Pages liefert `site/`
unverändert aus, die Seite im Repo **ist** die Seite im Netz. Damit das nicht auseinanderläuft,
prüft die CI (`node site/build.mjs --check`) bei jedem Push, dass die gebauten Seiten zum Stand
von Vorlage und Texten passen.

`build.mjs` ist in kp-rueck und kp-front **byte-identisch** – wie `landing.css` und `theme.js`:
die drei sind das Element `landing-runtime` in [`shared/MANIFEST.json`](../shared/MANIFEST.json),
und die CI schlägt fehl, sobald die Kopien abweichen. Ändern wie in
[`shared/README.md`](../shared/README.md): zuerst in kp-front, dann byte für byte hierher, beide
PRs auf gleichnamigen Branches. Danach in **beiden** Repos `node site/build.mjs` laufen lassen und
die neu gebauten Seiten mitcommitten: `build.mjs` bettet `theme.js` in jede Seite ein, und
`node site/build.mjs --check` in der CI findet sonst veraltete Seiten.

## Sprachen

Deutsch ist die Grundlage, jede weitere Sprache **überlagert** sie. Eine Übersetzung schreibt
nur, was sie übersetzt; alles andere fällt sichtbar auf Deutsch zurück, und `build.mjs` meldet
nach jedem Lauf, wie viele Texte das sind.

Eine weitere Sprache ist **ein Eintrag in `content/config.json` und eine Datei in `content/`** – an
der Vorlage ändert sich nichts; Sprachseite, 404-Block, Sitemap und hreflang kommen von selbst.
Umgekehrt gilt: **eine Sprache wird erst ausgeliefert, wenn sie in `config.json` steht.** Eine halb
übersetzte Sprachseite ist schlimmer als gar keine.

Bewusst entschieden und nicht aus Versehen so:

- **Language choices are text links**, without flags, cookies or redirects. Compact headers
  collect them with appearance in one menu; real links stay crawlable and keep the language in
  a shared URL.
- **Keine Weiterleitung nach `Accept-Language`.** Ein deutschsprachiger Feuerwehrmann, den eine
  Browsereinstellung nach `/fr/` schickt, ist schlimmer als ein Umschalter, den er sieht.
- **Die Screenshots bleiben deutsch, auf jeder Sprachfassung.** Sie kommen aus einer echten
  Instanz; nachgestellte Bilder wären eine Behauptung.
- **Die Sprachen der App stehen an genau zwei Stellen, getrennt von denen der Website:** in
  der FAQ «In welchen Sprachen ist KP Rück verfügbar?» und in `product.inLanguage`
  (`config.json`, → `SoftwareApplication.inLanguage`). Wer der App eine Sprache gibt, zieht
  beide nach, in allen fünf Texten. Die Website-Sprachen stehen auf `WebSite`/`WebPage`.
- **Die Warteseite gibt der Demo ihre Sprache mit, wenn die App sie vollständig hat**
  (`product.inLanguage`): `/fr/demo/` öffnet `login?lang=fr`. Das Skript der Seite hängt die
  Sprache an; die Links für Browser ohne Skript führen auf `login` ohne Sprache. Die deutsche Seite und die Seiten
  einer Sprache, die die App nicht hat, nennen keine: dort zeigt die App, was zuletzt in ihr
  gewählt wurde, beim ersten Besuch Deutsch. Bekommt die App eine Sprache, ändert sich auch die
  Tabelle in `demo.test.mjs`.
- **Eine Übersetzung, die keine Feuerwehr-Person dieser Sprache gelesen hat, sagt das oben auf
  der Seite** (`notice` in `fr.json`, `it.json` und `rm.json`). Diese Zeile verschwindet, wenn
  jemand gegengelesen hat – sie ist kein Dekor. Es ist dieselbe Freigabe-Person, die Plan 06 braucht.
- **Die französischen Satzzeichen-Abstände setzt der Build.** In `fr.json` steht vor `: ; ? !`
  und innerhalb von `« »` ein gewöhnliches Leerzeichen; `build.mjs` (`TYPOGRAPHY`) macht daraus
  auf der Seite ein schmales geschütztes Leerzeichen (U+202F), damit das Zeichen nie am
  Zeilenanfang steht. Die strukturierten Daten behalten das gewöhnliche Leerzeichen.
- **Lange Wörter in `hero.h1` tragen ein `&shy;`** («Einsatz&shy;board», «Kommando&shy;posten»).
  Auf einem Telefon passt das Wort nicht auf eine Zeile; das `&shy;` sagt, wo es getrennt wird.
  Die Überschrift trennt in jeder Breite nur dort (`hyphens: manual` in `landing.css`).
  Ein neues `&shy;` in jeder Breite von 320 bis 1440 px prüfen, in Chromium und WebKit: Safari
  trennt dort, sobald die erste Worthälfte die Zeile füllt, auch am Desktop. Darum hat das
  französische «commandement» keines.

## Theme assets and shared runtime

`theme.js` follows the device appearance until a visitor makes an explicit choice.
Desktop uses a header button; compact headers group language and appearance in one native
menu, closed by Escape or a tap outside. Language choices remain real links. The theme
choice is a local preference (`kp-landing-theme`), shared across language pages on the same
origin. `theme.js`, `build.mjs` and `landing.css` are byte-identical in both repositories:
they are the `landing-runtime` item in [`shared/MANIFEST.json`](../shared/MANIFEST.json), and CI
fails when the two copies differ. Change them as [`shared/README.md`](../shared/README.md) says.
The builder embeds the runtime in the page head, including the single-file hand-out.

The lightbox works in both pages too: a picture inside a `.shot-zoom` button opens enlarged,
and the styles are in `landing.css`. Its script is the section from `// Lightbox` to the end of
the last script block in `index.template.html`. That section is identical in both repositories,
but the manifest does not check it (the rest of the template differs), so change it in both by
hand. It reads the caption from the
figure (`.cap-t`, `.cap-s`) or, without one, from the heading of the picture's section (the
chapter's `h2`). The texts are `lightbox.*` in `content/*.json`.

Capture both real app palettes: `shots/<device>/<name>.webp` is light, and
`shots/dark/<device>/<name>.webp` is its night counterpart, with matching names and dimensions.
Every device picture also has smaller copies (see «Screenshots aktualisieren»). The link-preview
JPEG and README PNGs remain light. Do not simulate night mode by filtering a day screenshot.

```bash
node site/capture.mjs --site-only             # both themes, leave README PNGs alone
node site/capture.mjs --theme dark --site-only # night variants only
```

The offline builder preserves and embeds both picture sources; changing the theme must
never make the hand-out request an image from a server.

## Icons

`favicon.svg` and `apple-touch-icon.png` are static files, linked from both templates (the 404
page with absolute paths). A crawler or a link preview can fetch a file; it cannot use a `data:`
icon. Both are byte-for-byte copies of the app's icons, which `scripts/build-icons.mjs` draws:

```bash
cp frontend/app/icon.svg site/favicon.svg
cp frontend/public/icons/apple-touch-icon.png site/apple-touch-icon.png
```

Copy them again after the artwork changes. The header mark stays inline in
`index.template.html`, between the `icon:mark` lines that `build-icons.mjs` writes. The
single-file hand-out in `dist/` carries no tab icon.

## Screenshots aktualisieren

**Alles neu, in einem Befehl** – Bilder und Loops, beide Themes, ohne die README-PNGs, dann bauen:

```bash
FFMPEG=~/.local/share/x-ffmpeg/ffmpeg node site/capture.mjs --site-only && node site/build.mjs
```

Der Lauf dauert einige Minuten. Aus einer Agent-Shell, die lange Jobs anhält, über
`systemd-run --user --unit=kp-capture --working-directory=$PWD …` starten. Einzeln:

```bash
node site/capture.mjs                            # gegen https://demo.kp-rueck.ch
node site/capture.mjs --stills                   # nur die Bilder, keine Loops
node site/capture.mjs --loops                    # nur die Loops
node site/capture.mjs --base http://localhost:3000
node site/capture.mjs --only board,karte         # nur einzelne Bilder
node site/capture.mjs --device phone             # nur ein Gerät
node site/capture.mjs --variants                 # nur die kleineren Kopien, aus den Bildern in shots/
node site/build.mjs                              # danach neu bauen
```

`capture.mjs` drives a running instance with Playwright (from `frontend/node_modules`),
signs in as a demo editor, captures both board themes, skips the welcome dialog and hides
the DEMO ribbon and toasts. Each picture exists in both themes for the devices it has
(`meldung` and `feld` are phone-only):

- **desktop** – 1500 × 937, the board as the KP sees it (`shots/desktop/`);
- **phone** – 390 × 844 at 3x, scaled to 780 wide (`shots/phone/`). KP Rück draws no content
  under the status bar, so the picture adds the status-bar and home-indicator gaps back
  (19 and 14 pt, in the page's colours): 780 × 1754.

Gegen eine nicht-öffentliche Instanz laufen `KP_RUECK_USER` / `KP_RUECK_PASS`.

The page shows the app as it really looks, the way KP Front does: the hero pairs the desktop
board with a Trupp's Feld view on a phone, and each of the five chapters (`chapters.items`)
pairs «what it replaces» with its picture. A chapter with `img.desktop` shows the desktop
picture on wide screens and `img.phone` on narrow ones; a chapter with only `img.phone` shows
the phone everywhere. A new picture is an entry in the script's `shots` list **and** an `img`
in `content/de.json` – the file names are the contract between the two. The file name stays
in `de.json`; the translations inherit it and only describe it (`alt`).

**Every device picture comes in several widths.** The page offers them in `srcset` with a
`sizes` that matches the picture's CSS width, so a phone loads a copy near its own size instead of
the full file. The widths are `DEVICES.*.widths` in `capture.mjs` and are written out in
`index.template.html`: change both, then run `--variants`. `site/images.test.mjs` fails when a
page names a file that does not exist.

**Das Format ist WebP** – dieselbe Aufnahme wiegt deutlich weniger als das JPEG von früher, und
encodiert wird im Chromium, den Playwright ohnehin mitbringt (keine zweite Abhängigkeit, kein
`cwebp` auf dem Rechner). Day and night captures write the full picture and its smaller copies; the board by day also writes the JPEG:

| Datei | wofür |
| --- | --- |
| `<gerät>/<name>.webp` | die Bilder im Hero und in den Kapiteln, und die Lightbox (Desktop 1500 px, Telefon 780 px breit) |
| `<gerät>/<breite>/<name>.webp` | die kleineren Kopien für `srcset` (Desktop 501–1271 px, Telefon 241–623 px) |
| `board.jpg` | **nur** die Linkvorschau (`og:image`): WhatsApp, Facebook und Co. zeigen kein WebP |

Die kleine Fassung und das JPEG entstehen an dem einen Shot, der im Skript `hero: true` trägt.

### Loops

A few device pictures move: three stills have a short muted loop that plays over them while
they are on screen (script «Loops» in `index.template.html`; its `LOOPS` list names them). Every
picture of such a still moves, so five places on the page: the board in the hero and in its
chapter, the Feld view in the hero and in its chapter, and the Meldung chapter. The still stays underneath – for crawlers, the lightbox, reduced
motion, Data Saver, a refused autoplay and the single-file hand-out. A pause button stops all
of them (WCAG 2.2.2).

Every site capture records them too (`--loops` alone, `--stills` without). Each loop is recorded
from Chromium's screencast on the still's device and named after it: `loops/desktop/board.mp4`
moves `shots/desktop/board.webp`, night twin under `loops/dark/`. The scenes (`loopScenes` in
`capture.mjs`) drag, tap and type on the demo; every sign-in there opens its own Demo-Lage, so a
take needs no reset and leaves only one more Lage until the next reset. The screencast shows no
pointer, so the scene draws one: an arrow on the desk, a touch ring on the phone. The phone loop
is the app alone, in CSS pixels scaled up to 780 wide (a little softer than the still); the page
lays it between the still's status-bar and home-indicator gaps. The encoding needs **ffmpeg** –
on `PATH`, or `FFMPEG=/path/to/ffmpeg`; the run checks for it before the first page. A new loop
is a scene in `loopScenes` plus its name in `LOOPS`.

### Clip-Standbilder

Der Streifen «Die App in Clips» (`#lernen`) verlinkt drei Clips der Lern-Clips-Seite
(`https://lernen.kp-front.ch/?app=rueck&clip=<id>`). Nummer und Länge stehen in der Vorlage und
kommen aus `https://lernen.kp-front.ch/rueck/catalogue.json`, Anzahl und Minuten in `clips.p`
ebenso. Die Standbilder sind Einzelbilder der Clips, 800 × 450:

```bash
curl -sO https://lernen.kp-front.ch/rueck/das-board-ueberblick.mp4
ffmpeg -ss 12 -i das-board-ueberblick.mp4 -frames:v 1 -vf scale=800:-1:flags=lanczos \
  -c:v libwebp -quality 80 site/shots/clips/das-board-ueberblick.webp
```

(`zuweisen-ziehen` bei 37 s, `reko-und-status-rekolink` bei 42 s – ein Moment ohne Abdunklung.)

Zwei Dinge zur Demo: jeder Besuch legt eine eigene Übungslage an, und die Demo wird bei jedem
Start zurückgesetzt (sie schläft, wenn niemand sie nutzt) und, ist sie wach, um 00:00. Ein
Capture-Lauf hinterlässt also eine zusätzliche Lage, die beim nächsten Reset wieder verschwindet.
Schläft die Demo, dauert der erste Aufruf 10–30 Sekunden; `capture.mjs` wartet so lange.

## Kontakt

Drei Wege, alle ohne eigenes Backend: zwei vorausgefüllte GitHub-Issue-Templates
(`.github/ISSUE_TEMPLATE/bug_report.yml` und `feature_request.md`) und ein Formular, das an einen
externen Formulardienst postet. Ohne JavaScript bleibt das Formular ein gewöhnlicher POST.

Wer die Templates umbenennt, muss die `?template=…`-Links in `index.template.html` mitziehen.

## Design

Das Aussehen («Schweizer Plakat × Tageslicht») steckt in `landing.css`, und **diese
Datei ist in kp-rueck und kp-front identisch** (`landing-runtime` in
[`shared/MANIFEST.json`](../shared/MANIFEST.json)). Wer das Design ändert, ändert es zuerst in
kp-front und folgt dann den Schritten in [`shared/README.md`](../shared/README.md) (Kopie,
Manifest, gleichnamiger Branch) – sonst schlägt der Shared-Files-Check fehl. Was nur eine der
beiden Seiten hat, steht in deren Vorlage als `<style>` gleich nach dem Stylesheet: hier das
dunkle Hero-Band, die Loops und der Clip-Streifen. Nur Vorlage, Texte und
`config.json` unterscheiden sich: Inhalt, Bilder und die gegenseitige Verlinkung
(`kp-rueck.ch` ⇄ `kp-front.ch`). Die Schwesterseite steht als `sister` in `config.json`;
`build.mjs` hängt den Sprachordner an, so führt `/fr/` auf `https://kp-front.ch/fr/`. Nur die
FAQ-Antwort zu KP Front nennt die Adresse im Text – dort steht sie in jeder Sprachdatei mit dem
passenden Ordner.

## Hosten

`site/` ist direkt ausrollbar (statische Dateien, keine Server-Logik). `dist/index.html` und
`dist/<sprache>/index.html` (fr, it, rm, en) sind dieselben Seiten als je eine einzige Datei mit eingebetteten Schriften
und Bildern – zum Weitergeben oder für einen Host, der nur eine Datei annimmt.

### README-Bilder

Shots mit `docs:` schreiben denselben Seitenzustand zusätzlich als PNG nach `docs/images/` –
das ist der Grund, warum die README-Bilder früher ein halbes Jahr älter waren als die
Landingpage. Beide Ausgaben entstehen aus einer Aufnahme, wollen aber nicht dieselbe
Auflösung: die Landingpage bindet die Bilder inline ein (1x, Seitengewicht zählt), die
README-Bilder werden auf GitHub vergrössert betrachtet.

```bash
node site/capture.mjs                    # Landingpage-WebP + README-PNGs (1x)
node site/capture.mjs --scale 2 --docs-only
```

`--docs-only` lässt die Bilder der Landingpage unangetastet. Aktuell liegen die README-Bilder bei 1500 px Breite.
