# KP Rück Dokumentation

Digitaler Ersatz für die Magnettafel im Kommandoposten. Einsätze, Personal und Material zentral und in Echtzeit verwalten.

## Die fünf wichtigsten Aufgaben

Board, Zuweisen und Status bearbeitest du am Computer oder Tablet. Auf dem Handy erfasst du neue Einsätze, siehst die Lage und druckst. Ein offener Einsatz zeigt dort unter der Meldung den Block «Feld»: den Stand des Rapports und, aufgeklappt, was der Trupp gemeldet hat – zum Lesen.

### Einsatz erfassen
1. «Neuer Einsatz» klicken oder `N` drücken.
2. Einsatzort eingeben. Ohne Ort lässt sich der Einsatz nicht erstellen.
3. Einsatzart und Priorität wählen – Hoch, Mittel oder Niedrig. «Niedrig» ist vorgewählt.
4. «Einsatz erstellen» klicken. Die Karte steht in «Eingegangen».

### Kräfte zuweisen
1. Person oder Material aus der Seitenleiste auf die Karte ziehen.
2. Oder: Rechtsklick auf die Karte → «Mannschaft zuweisen», «Fahrzeug zuweisen» oder «Material zuweisen».
3. Für ein Fahrzeug geht es auch so: Karte anklicken, dann die Zahl des Fahrzeugs drücken (`1-9`).

### Status ändern
1. Karte in die nächste Spalte ziehen.
2. Oder: Karte anklicken und im Detail unter **Status** die Spalte wählen.
3. Fehlt etwas, fragt KP Rück nach.

### Rapport
1. Der Trupp füllt den Schadenplatz-Rapport auf dem Handy aus, über den Feld-Link.
2. Oder du schreibst ihn am Board: Einsatz öffnen → Reiter **Feld**. Jede Angabe wird automatisch gespeichert.
3. Ist der Schadenplatz abgeschlossen, zeigt «Rapporte» in der Fusszeile (`O`), ob der Rapport noch fehlt.

Einen Rapport gibt es erst, wenn der Einsatz disponiert wurde.

### Drucken
1. «Drucken» in der Fusszeile klicken oder `D` drücken; auf dem Handy unter «Mehr».
2. Wählen: Thermodruck, A4-Druck oder Export als Datei.
3. Nur einen Einsatz drucken: Rechtsklick auf die Karte → «Einsatzzettel drucken». Dafür muss der Thermodrucker eingeschaltet sein.

## Ansichten

### Board (`G B`)
Hauptansicht beim Laden der App. Zeigt alle Einsätze in sieben Status-Spalten (Eingegangen → Abgeschlossen). Links die Personal-Seitenleiste, rechts Material und Fahrzeuge.

**Die Ansicht bleibt, wie man sie eingestellt hat.** Zugeklappte Seitenleisten, das Seitenpanel und eine weggeklickte Einrichtungs-Checkliste überstehen einen Reload – pro Gerät gemerkt, wie die übrigen Anzeige-Einstellungen.

**Spalten ausserhalb des Bildes stehen als Chips in der Kopfleiste.** Was rechts verschwunden ist, nennt ein Chip vor dem Suchfeld – etwa «Rückfahrt 2 ›» oder «Im Einsatz 2 · ^ 1 ›» (das Hoch-Zeichen vor der Zahl heisst: Hoch drin); nach rechts gescrollt stehen die Spalten links davon als «‹ …» gleich nach dem Ereignisnamen. Ein Klick (oder `Tab` + `Enter`) scrollt die Spalte ins Bild. Eine Karte lässt sich auch direkt auf einen Chip ziehen. Was bei wenig Platz geschieht, steht unter [Chips in der Kopfleiste](#chips-in-der-kopfleiste).

**«3 Geräte vor Ort» am Kopf der Material-Leiste.** Material, das ein Trupp irgendwo stehen liess, ist auf dem Board sonst unsichtbar – es ist weder frei noch erkennbar im Gebrauch. Die Aufklappliste nennt Gerät, Adresse und seit wann, das Älteste zuoberst; ein Klick öffnet den zugehörigen Einsatz. Sie erscheint nur, wenn wirklich etwas draussen steht.

**«Filter & Sortierung» neben der Personal-Suche.** Ein Knopf mit der Zahl der gewählten Filter öffnet zuerst die **Sortierung** – *Grad* (Reihenfolge der Einstellungen), *Name* (beide als eine Liste) oder *Frei zuerst* (Standard, Gruppen Frei · Gebunden) –, darunter die Filter **Status** (Alle · Frei · Gebunden), **Grad** (einer davon) und **Tags** (alle gewählten). Die Filter wirken zusätzlich zur Suche; eine Zeile unter dem Suchfeld nennt sie, ihr ✕ setzt alles zurück. Pro Gerät gemerkt.

**Dasselbe neben der Material-Suche.** **Sortierung**: *Standort* (Standard, die Depots wie bisher) oder *Typ* (Gruppen nach Typ, darin die Depots). Filter: **Status** (Alle · Frei · Gebunden · Nicht einsatzbereit), **Standort** und **Typ** (je einer davon). Zusammenfassung, ✕ und Gedächtnis wie bei den Personen.

**«Dienstzeiten» am Fuss der Personen-Leiste.** Wer da ist, seit wann und wie viel er schon gemacht hat – alle Anwesenden, wer am längsten da ist zuoberst. Spalten: **Name · Seit · Anwesend · Eingesetzt · Pause · Einsätze · Jetzt**. *Anwesend* zählt ab dem Check-in (gelb ab der Einstellung «Personalermüdung», standardmässig 4 h, rot ab dem Anderthalbfachen), *Eingesetzt* die Zeit auf einem Einsatz oder Auftrag, *Pause* die Zeit anwesend, aber auf keinem Einsatz und keinem Auftrag; *Einsätze* zählt die Einsätze dieses Ereignisses (ein Auftrag einmal, ein innert zwei Minuten zurückgenommenes Ziehen gar nicht). Ein Klick auf einen Spaltenkopf sortiert danach, nochmals umgekehrt – «wer hat am meisten, wer am wenigsten» ist ein Klick. **Alle · Frei · Im Einsatz** und eine Suche nach Name oder Ort grenzen ein. Auch über `Cmd/Ctrl+K` und auf dem Handy im Personal-Sheet (dort Suchfeld und ein Trichter-Menü, das auch die Sortierung enthält). Eine Ansicht, kein Dienstplan – von hier aus wird niemand eingeteilt oder alarmiert.

**«Rapporte» in der Fusszeile (`O`).** Zählt die abgeschlossenen Schadenplätze, zu denen der Schadenplatz-Rapport noch nicht abgeschlossen ist, und öffnet die Liste – **Offen** (das Älteste zuoberst, denn daran erinnert sich am Ende niemand mehr) und **Abgeschlossen**. Ein Klick auf eine Zeile springt zum Einsatz.

**«Verlauf» in der Fusszeile (`J`).** Das Journal des Ereignisses, wie in KP Front «Verlauf» genannt, das Neueste zuoberst. Statuswechsel, Zuweisungen und Abzüge, Meldungen vom Feld und an den Trupp, Reko-Berichte, Divera-Alarme, «vor Ort», «beendet» und Abholungen stehen von selbst darin; ein gelöschter oder zusammengeführter Einsatz bleibt mit seinen Zeilen stehen und ist so markiert; ein gelöschter lässt sich dort [wiederherstellen](#gelöschten-einsatz-wiederherstellen). Unten eine Zeile für alles, was zu keiner Karte gehört («Gemeindepräsident informiert», «Strom Quartier Nord aus») – mit `#` und den ersten Buchstaben der Adresse oder mit dem Kettensymbol vor der Zeile wird ein Einsatz verknüpft; er steht dann vorne in der Zeile, `⌫` in der leeren Zeile nimmt ihn wieder weg. **`E`** («Eintrag», wie in KP Front) öffnet den Verlauf gleich mit dem Cursor in der Zeile (in der Befehlspalette: «Eintrag in den Verlauf schreiben»); ist eine Karte ausgewählt, schreibt `E` eine [Notiz](#notizen-eines-einsatzes) auf diesen Einsatz. Jede Zeile trägt Datum und Uhrzeit. Gelöscht wird nichts: ein falscher Eintrag wird mit dem Stift korrigiert, die Zeile zeigt dann «korrigiert hh:mm» und auf Klick den alten Wortlaut. Filter: Info (von Hand geschrieben), Feld, Status, Ressourcen. Das PDF-Einsatztagebuch druckt genau diese Einträge. Was mit einem einzelnen Einsatz geschah, zeigt sein Detail im Reiter **Chronik**. Auf dem Handy unter «Mehr».

<a id="notizen-eines-einsatzes"></a>**Notizen eines Einsatzes (`E` auf der Karte).** Notizen sind kurze Einträge mit Uhrzeit und Autor. Karte auswählen und `E` drücken, oder das Notiz-Zeichen auf der Karte antippen: an der Karte öffnet sich eine kleine Liste mit einer Zeile für freien Text (`Enter` speichert) und den festen Texten auf den Tasten `1`–`8` – «Kein Einsatz nötig», «Eigentümer erledigt selbst», «Rückruf folgt», «Fehlalarm», «An Werkhof übergeben», «An Förster übergeben», «Melder nicht erreichbar», «Vor Ort nichts festgestellt». Eine Zifferntaste in der leeren Zeile bietet ihren Text an: `Enter` speichert ihn, `Tab` setzt ihn in die Zeile, damit eine Begründung dahinter Platz hat («Eigentümer erledigt selbst – Laden flatterte nur»), Weiterschreiben macht aus der Ziffer den Anfang einer freien Notiz («2 Pumpen laufen»), `⌫` oder `Esc` nimmt das Angebot weg. Ein Klick auf einen Text speichert ihn sofort. Nach einem gewählten Text, der den Anruf erledigt, bietet die Liste **«Einsatz abschliessen»** an: `Enter` nimmt es, `Esc` lässt den Einsatz offen; eine selbst getippte Notiz bietet es nie an. Die Liste bleibt offen, bis die Notiz gespeichert ist. Schlägt das Speichern fehl, bleibt der Text in der Zeile stehen: «Erneut senden» schreibt ihn einmal, «Verwerfen» lässt ihn fallen. Solange die Liste offen ist, gehören alle Tasten ihr, nicht dem Board. Die Karte zeigt die neueste Notiz mit ihrer Zeit, das Detail alle («+» öffnet dieselbe Liste). Jede Notiz steht auch im Verlauf und in der Chronik und druckt im Einsatztagebuch und im Lageblatt; korrigiert wird sie im Verlauf mit dem Stift. «Weitere Hinweise» aus der Alarmannahme, eine «Neue Meldung» vom Feld und der Nachtrag einer zusammengeführten Meldung stehen als eigene Notizen da; Text aus der Zeit vor den Einträgen trägt «übernommen». Handy und Feld-Link lesen die Notizen, schreiben sie aber nicht; Freigabe-Links zeigen keine. Die festen Texte stehen unter **Einstellungen** bei den Schnelltexten, einer pro Zeile; « *» am Ende einer Zeile bietet danach «Einsatz abschliessen» an.

**«Kennzahlen» im Benutzermenü (`Z`).** Oben rechts im Personen-Menü, auch über `Cmd/Ctrl+K` und auf dem Handy unter «Mehr» – nicht mehr in der Fusszeile. Ein Fenster über der Seite mit der Lage in Zahlen – Total, offen (je Priorität), in Arbeit, erledigt – und die Reaktionszeiten ab Eingang bis **Disponiert**, **Vor Ort** und **Abschluss**, als Median und P90 je Priorität, dazu der älteste noch wartende «Hoch»-Einsatz (ein Klick öffnet ihn). Dieselben Werte wie die Tabelle «Reaktionszeiten» im Einsatztagebuch (PDF); wie gerechnet wird, steht hinter dem ⓘ. Bei einer Übung heisst die Ansicht **Übungsauswertung**; für ein vergangenes Ereignis steht sie unter **Ereignisse → ⋯ → Kennzahlen**, und an der Wand im Status-Display (`/display/status`) über den Einsätzen.

### Kartenansicht (`G M`)
Geografische Übersicht aller Einsatzorte. Die Marker zeigen die Priorität (Grau/Gelb/Rot).

**Klick-Verhalten:**
- **Marker / Listen-Karte (Einfach-Klick)**: Wählt den Einsatz aus und markiert ihn. Die Karte bewegt sich nur, wenn der Marker nicht im Bild ist
- **Listen-Karte (Doppelklick)**: Öffnet den vollständigen Detail-Dialog (Modal)

**Kartenlegende:**
- **Priorität (Füllung):** Grau=Niedrig, Gelb=Mittel, Rot=Hoch
- **Status (Rahmen):** Gestrichelt=Offen, Durchgezogen=Aktiv, Gepunktet+Verblasst=Rückfahrt & Abgeschlossen
- **Fahrzeuge (GPS):** eine Pille pro Standort. Dunkel mit grünem Punkt = online (sendet), hohl und grau gestrichelt = offline. Mehrere am selben Ort teilen eine Pille («6 Fahrzeuge | 4 offline»). Die Uhrzeit der letzten Meldung steht auf der Pille erst, wenn sie älter ist als unter Einstellungen → GPS eingestellt (Standard 10'); Darüberfahren oder Antippen zeigt die Liste mit jedem Fahrzeug. Liegt eine Pille auf einem Einsatz-Marker, weicht sie aus – eine dünne Linie führt zum Punkt, wo das Fahrzeug wirklich steht. Zuweisungslinien gehen nur von Fahrzeugen aus, die online sind.
- **Marker mit Zahl:** mehrere Einsätze an derselben Adresse – ein Marker im Aussehen des dringendsten, eine Beschriftung mit allen Nummern («6 · 7 · 9 Bahnhofstrasse 1»). Darüberfahren oder Klick zeigt die Liste; ein Klick auf eine Zeile wählt diesen Einsatz, ein Doppelklick öffnet ihn.
- **Blase mit Zahl:** mehrere Einsätze, deren Marker sich überdecken; Marke und Rahmen des dringendsten (höchste Priorität). Klick oder Antippen zoomt auf die Gruppe. Ab Strassen-Zoom stehen die Marker wieder einzeln.

**Beschriftungen (Desktop):** Jede Adresse steht neben ihrem Marker, normalerweise rechts. Wo rechts schon eine andere Beschriftung oder ein Marker steht, wechselt sie auf die linke Seite – ist auch die besetzt, bleibt sie rechts, und die überfahrene kommt nach vorn.

**Liste:** In jeder Gruppe (Offen, Aktiv, …) stehen die Einsätze nach Priorität – Hoch, Mittel, Niedrig – und darin der älteste zuerst, gemessen wie die Zeit in der Zeile.

**Tastatur:** `L` Labels, `I` Linien, `1-9` Fahrzeug anzeigen – siehe [Tastaturkürzel](#tastaturkürzel).

**Wetter.** Der Schalter «Wetter» in den «Ebenen» (auf `/map` und auf der Wandkarte `/display/map`) legt das Niederschlagsradar von MeteoSchweiz unter alle Marker und Auftragslinien. Das Feld unten links spielt mit ▶ die letzte Stunde in 5-Minuten-Schritten ab; der Regler wählt ein Bild und sagt, wie alt es ist («vor 40'»), dazu Deckkraft und Farbskala. Amtliche Warnungen für den Standort der Feuerwehr – von MeteoSchweiz und von Alertswiss, z. B. ein kantonales Feuerverbot – stehen als Chip oben rechts auf der Karte, auch wenn das Radar aus ist; ein Tipp darauf zeigt den Originaltext mit Gebiet, Gültigkeit und Quelle. Daten, die nicht mehr nachkommen, erscheinen grau mit ihrer Zeit («Veraltet – Stand 17:05»), statt als aktuell durchzugehen. Grundlage sind die Koordinaten unter Einstellungen → Allgemein; der Server braucht dafür Internet.

**Ebenen.** Der Knopf «Ebenen» oben rechts auf der Karte (auf dem Handy rechts am Rand) ist das eine Menü für alles, was die Karte zeigt: Karte oder Luftbild von swisstopo, Fahrzeuge mit Linien, Distanz und Fahrspuren, Sperrungen, Aufträge, Wetter, Labels, darunter Wasser, Abwasser, Gefahren und Gas aus KP Front und zuletzt «Färben nach». Auf dem Handy wählt man dort auch, welche Status-Gruppen die Karte zeigt. Am Anfang sind nur die Fahrzeuge, die Sperrungen und die Einsätze mit ihren Labels an, auch bei einem Elementarereignis: Gefahrenkarten schaltet man selbst ein. Die Zahl am Knopf sagt, wie viel dazu eingeschaltet ist; «Alle Ebenen aus» schaltet das mit einem Klick aus. Die Zahl bei «Sperrungen» sagt, wie viele es im Ereignis gibt, auch wenn sie ausgeblendet sind; wer eine Sperrung einträgt, sieht sie sofort. Was man einstellt, merkt sich das Gerät; die Ebenen aus KP Front und das Luftbild gelten bis zum Schliessen des Browser-Tabs, je Ereignis. Die Marker liegen immer zuoberst, Strassen- und Ortsnamen über den Ebenen. Schächte und Schieber erscheinen erst beim Hineinzoomen, Leitungen sind aus der Ferne blass. Was die Farben beim Hochwasser bedeuten, steht in der Legende. Karte und Marker kommen zuerst, dann die Ebenen: Bis dahin steht «Wird geladen» mit ihren Namen auf der Karte. Unten rechts steht das Datum der Leitungsdaten. Lädt eine eingeschaltete Ebene nicht, nennt die Karte sie: Eine leere Karte heisst dann nicht «keine Gefahr». Was an ist, kommt beim A4-Druck mit. Leitungen und Hydranten erscheinen erst, wenn ein Admin sie unter Einstellungen → Allgemein einschaltet, und nur nach der Anmeldung.

**Adresse suchen und messen.** Das Feld «Adresse oder Ort suchen …» über der Karte setzt eine Nadel auf die Adresse; einen Einsatz macht es nicht. Auf dem Handy stehen die Adressen unter den Einsätzen der Suche. «Messen»: Punkte anklicken, die gelbe Linie zeigt die Luftlinie in Metern; `Esc` beendet.

**Einsätze ausserhalb.** «1 Einsatz ausserhalb» erscheint oben, wenn ein Einsatz nicht im Bild ist. Ein Klick zeigt alle.

**Oberflächenabfluss.** Der Schalter «Oberflächenabfluss» in den «Ebenen» (auch auf der Wandkarte) legt die Gefährdungskarte des Bundes (BAFU) unter die Marker: Sie zeigt, wo sich bei seltenem Starkregen Wasser sammelt und wie tief – bis 10 cm, 10–25 cm, über 25 cm. Die Farben stehen zuoberst in der Legende. Gerechnet ist ohne Kanalisation, Durchlässe und Unterführungen, und Bäche, die überlaufen, fehlen: Eine Stelle ohne Farbe ist also nicht sicher trocken. Die Karte ist eine grobe Übersicht, nicht für einzelne Häuser. Sie geht nie von selbst an und braucht Internet; auf KP Rück Offline gibt es den Schalter nicht.

### Seitenpanel (Kanban)
Auf [breiten Bildschirmen](#bildschirmbreiten) erscheint rechts ein Seitenpanel mit den **Details** des ausgewählten Einsatzes (Einsatzbearbeitung). Mit `I` bzw. `\` ein- und ausklappen. Eine Mini-Karte im Panel gibt es nicht mehr – die Karte ist eine eigene Seite (`G M`), und `K` öffnet den ausgewählten Einsatz dort.

**Klick-Verhalten:**
- **Einfach-Klick**: Zeigt Einsatz-Details im Seitenpanel
- **Doppelklick**: Öffnet das Fenster zur Bearbeitung des ausgewählten Einsatzes (Modal)

**Status im Detail:** Unter den **Merkmalen** steht die Zeile **Status** – eine Auswahl mit den Spalten des Boards in ihrer Reihenfolge. Ein Wechsel dort stellt dieselben Rückfragen wie das Verschieben der Karte (fehlende Ressourcen beim Disponieren, Reko, «Status wurde gerade geändert»). Darunter folgen gleich die **Kräfte**.

### Ereignisse (`G E`)
Ereignisse verwalten, wechseln, archivieren, exportieren.

**Ohne gewähltes Ereignis** (neuer Browser, nach dem Abmelden) zeigt das Board die offenen Ereignisse der letzten 24 Stunden – das zuletzt aktive zuoberst, «Öffnen» oder `Enter` führt hinein. Ein neues Ereignis gibt es dort auch, aber nicht als Hauptknopf: um 3 Uhr nachts soll niemand den laufenden Unwetterabend in zwei Ereignisse teilen. Wurde in den letzten 24 Stunden keines eröffnet, zeigt «Ereignis wählen» nur zwei Knöpfe: «Neues Ereignis» legt eines an, «Ereignisse anzeigen» öffnet die Liste aller Ereignisse. Auf dem Handy gibt es nur «Ereignisse anzeigen».

**Archivieren sagt, was noch offen ist.** Der Dialog listet, was das Archivieren abschneiden würde: nicht abgeschlossene Einsätze (mit «Auf dem Board zeigen»), offene Abholungen, Material noch am Schadenplatz und Personen, die noch anwesend sind. Das vorab angekreuzte «automatisch auschecken» checkt beim Archivieren alle aus – gegangen = Ereignisende. Solange etwas offen ist, heisst der Knopf «Trotzdem archivieren». Sind noch Einsätze offen, startet der Dialog auf «Abbrechen»: Enter archiviert dann nicht.

**Wer ein archiviertes Ereignis noch sieht.** Nur Editoren und Admins. Viewer sehen laufende Ereignisse. Die Telefone im Feld, der Feld-Code und die Reko-Links enden 48 Stunden nach dem Archivieren. Was dort noch nicht gesendet ist, bleibt auf dem Telefon. Öffnest du das Ereignis wieder, gelten sie weiter, solange ihre eigene Frist läuft.

### Einstellungen (`G S`)
System-Konfiguration: Benutzer, Drucker, Kartenstil und mehr. Benutzer und das Audit-Protokoll sehen nur Admins. Wer sich zum ersten Mal mit Microsoft anmeldet, sieht noch nichts: Ein Admin gibt das Konto unter «Benutzer» mit einer Rolle frei. Eine Anmeldung gilt 7 Tage. Einen PC in der Wache richtet ein Admin unter «Benutzer» als **Stations-PC** ein: Er bleibt mit einem Konto ohne Admin-Recht 90 Tage angemeldet und lässt sich dort jederzeit abmelden. Die Koordinaten der Feuerwehr (Allgemein) stehen und speichern mit 6 Nachkommastellen (≈ 10 cm); mehr wird beim Verlassen des Felds gerundet.

### Hilfe (`G H`)
Diese Dokumentationsseite.

**Echt vs. Übung:** Ereignisse können als «Übung» markiert werden. Das Badge «Übung» erscheint; Einsätze, Meldungen und Rapporte der Übung bleiben in der Übung – nur simulierte Fahrzeugpositionen gelten überall (siehe Übungsmodus). Echte Einsätze kommen über den Alarmeingang (Divera, FireHub, Webhook, Meldeformular) oder werden von Hand erfasst.

**Audit-Export:** Benutzermenü → «Export» → **Audit-Export (XLSX)**, für das gewählte Ereignis. Enthält alle Einsätze, Zuweisungen (inkl. Historie), Statusänderungen und Reko-Berichte. Für Abrechnung und Nachbesprechung. Das Audit-Protokoll bleibt vollständig erhalten. Aufgeräumt wird es nur, wenn die Person, die den Server betreut, eine Aufbewahrungsfrist gesetzt hat (`AUDIT_RETENTION_DAYS`).

**Drucken & Export:** Footer → «Drucken» oder Taste `D` öffnet **ein** Slide-up mit drei Spalten – alles, was auf Papier oder in eine Datei geht, an einer Stelle:
- **Thermodruck** – Board-Ausdruck auf den [Thermodrucker](#thermodrucker)
- **Status drucken (A4)** – Druckvorschau mit Optionen: Einsätze nach Status filtern, Karten-Übersicht (zeigt alle Einsatzorte auf einer Karte), Fahrzeugstatus einblenden
- **Export** – Einsatztagebuch (PDF), Lageblatt (PDF) und Audit (XLSX) als Datei auf dieses Gerät. Das Einsatztagebuch fragt zuerst nach Einsatzende, Einsatzleiter, Rückmeldung ELZ, Partner und Kurzbericht des Ereignisses: was du einträgst, steht gedruckt darin und bleibt am Ereignis gespeichert, ein leeres Feld bleibt eine Linie für den Stift; ohne Einsatzende steht bei einem archivierten Ereignis die Zeit des Archivierens, bei einem laufenden eine Linie.

---

## Display-Ansichten (Multi-Monitor)

Für Kommandoposten mit mehreren Bildschirmen gibt es spezielle Anzeige-Seiten unter `/display`. Diese sind rein lesend – keine Bearbeitungsfunktionen.

**Zugriff:** Benutzermenü → «Anzeige» → **Wandanzeigen** (öffnet in neuem Tab), oder direkt `/display` aufrufen. Dort stehen die drei Wände – Lagekarte, Board, Status –, die Seite «Bereitschaft» und die Wahl des Ereignisses; zwischen den Seiten wechselt man oben rechts. Im selben Abschnitt des Benutzermenüs stehen die [Kennzahlen](#board-g-b) (`Z`).

### Lagekarte (`/display/map`)
Vollbild-Karte ohne Seitenleiste. Zeigt alle Einsatzorte, GPS-Fahrzeugpositionen und animierte Zuweisungslinien (Fahrzeug → Einsatz). Ideal für einen zentralen Lagebildschirm.

### Board (`/display/board`)
Kanban-Board ohne Bearbeitungsmöglichkeiten. Alle 7 Status-Spalten werden gleichmässig auf die Fensterbreite skaliert – auch auf einem schmalen Wandschirm bleibt keine Spalte draussen. **Abgeschlossen** ist standardmässig zugeklappt.

Es ist **dieselbe Einsatzkarte wie im Kommandoposten**, nur ohne Bedienelemente – gleiche Blöcke, gleiche Reihenfolge, inklusive Reko-Person, Rapport-Zeichen, Mannschaft und Material mit Namen, Melder und offener Abholung. Das Detail zeigt zusätzlich die Funkmeldungen des Trupps.

Die Wand folgt dabei **nicht** der «Ansicht» des Bedieners: *Kompakt* gibt es, damit man an einem Board, an dem man arbeitet, mehr Karten unterbringt – eine Wand soll aus fünf Metern lesbar sein. Die Anzeige-Seite hat keinen Schalter dafür, deshalb zeigt sie immer die volle Karte.

**Für die Distanz gesetzt:** Adresse und Alter gross, die Meldung in voller Länge und in Vordergrundfarbe (nie nach drei Zeilen abgeschnitten), dafür enger gesetzt als am Pult. Stehen mehrere Stopps desselben Auftrags in einer Spalte, nennt nur der erste die Mannschaft; die weiteren sagen «Mannschaft wie Stopp 2». **Die Schrift passt sich der Lage an:** Die Wand wählt laufend die grösste Schriftgrösse, bei der jede Spalte ganz auf den Bildschirm passt – mit wenigen Einsätzen wird alles grösser, in einer Sturmnacht kleiner, aber nie kleiner als eine Mindestgrösse; reicht auch die nicht, scrollt die volle Spalte wie bisher.

**Auf dem Handy** (Viewer-Konten landen hier) stehen die Spalten untereinander statt nebeneinander: dieselben Karten, man scrollt nach unten, nicht zur Seite. Ebenso die vier Spalten von «Status».

### Status (`/display/status`)
Vier-Spalten-Übersicht: Fahrzeuge, Einsätze (gruppiert nach Status), Personal (gruppiert nach Grad) und Material (gruppiert nach Standort). Zeigt bei zugewiesenen Ressourcen den Einsatzort an. Skaliert auf grösseren Bildschirmen automatisch hoch. Über den Einsätzen stehen, zuklappbar, die [Kennzahlen](#board-g-b) – die vier Zahlen und der älteste wartende «Hoch»-Einsatz; die Reaktionszeiten (Tabelle und Diagramm) sind ein eigener Abschnitt und standardmässig zugeklappt, damit mehr Einsätze Platz haben.

### Bereitschaft (`/display/bereitschaft`)
Für die Mannschaft, die im Magazin auf einen Einsatz wartet – gedacht für ein gemeinsames Tablet in der Hand, nicht für eine Wand. Von oben nach unten: wo die Fahrzeuge sind, was **bereit zum Ausrücken** ist (Reko abgeschlossen, mit Personalbedarf, Dauer und Gefahren aus dem Reko-Bericht), was noch **wartet** und wer **draussen** ist. Jede Liste ist nach Priorität und dann nach der längsten Wartezeit geordnet. Antippen öffnet das Einsatz-Detail; ändern lässt sich nichts.

Auf einem Tablet bleiben Zurück-Pfeil und Suche stehen (kein Ausblenden nach 10 s), die Seitenwahl oben ist fingergross, und das Board lässt sich mit breiteren Spalten seitwärts wischen.

### Abschnitte einklappen

In den Anzeige-Ansichten lässt sich jeder Abschnitt zuklappen – Board-Spalten, Status-Gruppen, Funktionen beim Personal, Kategorien beim Material. Bei einer grösseren Feuerwehr scrollt man sonst nur.

- **Standard ist offen.** Nichts versteckt sich vor jemandem, der gerade davortritt. Einzige Ausnahme: **ABGESCHLOSSEN** startet weiterhin eingeklappt – das ist erledigte Arbeit.
- **Eine zugeklappte Kopfzeile zeigt weiter Anzahl und Zustand:** die Anzahl Einträge, bei Personal und Material zusätzlich wie viele davon frei sind, und ist ein Einsatz darin überfällig, ein Zeichen dafür – auf dem Board der Alters-Chip «⏱ 2 ≥ 60'» (wie viele, ab wann; gelb ab 60 Minuten, rot ab 120), bei «Status» ein roter Punkt. Einklappen ist Verstecken – und um 3 Uhr darf sich nichts Wichtiges verstecken.
- **Der Zustand wird pro Gerät gemerkt**, wie die übrigen Anzeige-Einstellungen. Der Wandschirm, das Tablet auf dem Tisch und der Laptop hinten stehen unterschiedlich weit weg; wie viel zugeklappt ist, gehört zum Bildschirm, nicht zum Einsatz.

### Cross-Window-Sync
Alle Display-Ansichten synchronisieren sich mit dem Editor-Fenster: Wird auf dem Hauptbildschirm ein Einsatz ausgewählt, springt die Display-Karte zum entsprechenden Marker und das Display-Board hebt die Karte hervor – und umgekehrt.

### Kartenstil
Unter Einstellungen → Allgemein, Zeile «Kartenstil», kann zwischen verschiedenen Kartenstilen gewechselt werden: swisstopo (Standard, dieselbe Karte wie KP Front), OpenStreetMap, Topografisch (Esri), Voyager/Hell (CARTO) und Dunkel (CARTO).

### Offline-Maps
Die Karte holt ihre Kacheln normalerweise aus dem Internet. Fällt die Verbindung aus, bleibt sie leer – ausgerechnet in der Lage, in der man sie braucht. Dagegen gibt es den mitgelieferten Kachel-Server.

Unter **Einstellungen → Allgemein**, Zeile «Karten-Modus», stehen drei Einstellungen zur Wahl:

- **Auto** (Standard): zuerst online, bei einem Fehler automatisch offline.
- **Online**: immer aus dem Internet.
- **Offline**: immer vom eigenen Kachel-Server.

Offline-Kacheln müssen einmalig heruntergeladen werden, und zwar für das **eigene** Gebiet – die Voreinstellung deckt Basel-Landschaft ab. Das macht die Person, die den Server betreut, mit `just tiles-download` auf dem Docker-Host; die Anleitung dazu steht in `docs/OFFLINE_MAPS.md`. Der Download ist gross und dauert; er gehört auf einen ruhigen Nachmittag, nicht auf den Abend vor einer Übung.

**Solange keine Kacheln da sind, ist «Nur Offline» nicht wählbar.** Beim ersten Start wird eine leere Start-Kacheldatei angelegt, damit der Kachel-Server überhaupt hochfährt – sie enthält nichts. Die Einstellungsseite prüft das und schreibt direkt neben die Auswahl, was tatsächlich installiert ist; ohne Kacheln bleibt auch «Auto» online und fällt bei einem Ausfall auf nichts zurück.

Auf der Kommandozeile beantwortet `just tiles-status` dieselbe Frage: es unterscheidet zwischen «nur die minimalen Start-Kacheln» und «echte Offline-Daten für die Region».

---

## Suche

Die Suchleiste (`S` oder `/`) durchsucht alle Einsätze nach Adresse, Typ, Priorität und Status (so wie sie auf der Karte stehen, z. B. «hoch», «Im Einsatz»), Meldungstext und **Auftragsname**; «reko» findet die Einsätze mit abgeschlossener Reko – wer nach dem Auftrag sucht, findet seine Stopps. Ideal um bei vielen Einsätzen schnell die richtige Karte zu finden.

Auf den Anzeige-Seiten [Board](#board-displayboard) und [Status](#status-displaystatus) liegt dieselbe Suche in der Kopfzeile, mit denselben zwei Tasten – wer vom KP zum Wandschirm geht, muss sich nichts Zweites merken. Sie reagiert nicht, während ein Feld den Cursor hat oder ein Dialog offen ist. Nach 10 Sekunden ohne Maus und Taste blenden Suchfeld und Zurück-Pfeil an Ort und Stelle aus (nichts verschiebt sich); die erste Mausbewegung oder `S` holt sie zurück. Eine laufende Suche bleibt stehen.

---

## Einsatztypen

| Typ | Beschreibung |
|-----|-------------|
| Brandbekämpfung | Feuer löschen, Brandwache |
| Elementarereignis | Unwetter, Überschwemmung, Sturm |
| Strassenrettung | Verkehrsunfälle, eingeklemmte Personen |
| Technische Hilfeleistung | Türöffnungen, Liftrettung, Wasserschäden |
| Ölwehr | Ölspuren, Betriebsmittelaustritt |
| Chemiewehr | Chemieunfälle, Gefahrgut |
| Strahlenwehr | Radioaktive Stoffe |
| Einsatz Bahnanlagen | Unfälle auf Gleisen/Bahnhöfen |
| BMA / Unechte Alarme | Brandmeldeanlagen, Fehlalarme |
| Dienstleistungen | Bienenschwärme, Katze auf Baum |
| Diverse Einsätze | Alles andere |
| Gerettete Menschen | Personenrettung dokumentieren |
| Gerettete Tiere | Tierrettung dokumentieren |

---

## Einsatzkarten

Jede Einsatzkarte zeigt die Nummer (klein vor der Adresse), die Adresse, die Einsatzart, die zugewiesenen Ressourcen, die Priorität und eine Zeit. Die Einsatzart steht nur, wenn sie von der des Ereignisses abweicht. Welche Zeit, wählst du mit einem Klick auf die Zeit, für alle Karten auf diesem Gerät: «In diesem Status» (Standard), «Seit Alarmierung» oder «Startzeit». Die Nummer zählt pro Ereignis, wird nie neu vergeben und steht überall, wo ein Einsatz genannt wird – auf der Wand, der Lagekarte und im A4-Statusdruck.

**Abschnitte bei einer grossen Lage.** Im Einsatz-Detail steht unter der Priorität das Feld **Abschnitt** – ein kurzer Name wie «Nord» oder «Dorf», frei getippt oder aus den Abschnitten gewählt, die das Ereignis schon hat. Gespeichert wird mit `Enter` oder beim Verlassen des Felds; `Esc` nimmt die Änderung zurück, ein leeres Feld nimmt den Abschnitt weg. Die Karte zeigt ihn grau vorne in der Zeile mit der Zeit. Sobald ein Einsatz einen Abschnitt hat, steht neben dem Suchfeld **Abschnitt Alle**: Die Liste darunter zeigt «Alle», jeden Abschnitt mit seiner Zahl und «ohne Abschnitt». Eine Wahl zeigt nur diesen Abschnitt; die Reihenfolge in den Spalten bleibt. Solange gefiltert ist, bleibt das Feld blau, und «×» zeigt wieder alle. Die Auswahl gilt nur in diesem Fenster; ein anderes Ereignis oder ein Neuladen zeigt wieder alle. Auf dem Lageblatt steht der Abschnitt als eigene Zeile. Arbeitet eine Feuerwehr mit mehreren Standorten, trägt sie die Abschnitte unter Einstellungen → Allgemein → **Abschnitte** ein (etwa «Oberwil, Biel-Benken, Therwil»); das Feld im Einsatz bietet sie zuerst an.

### Prioritäten

| Stufe | Badge (Karte) | Marker (Karte) | Shortcut |
|-------|---------------|----------------|----------|
| Niedrig | Grau | Grau | `Shift+1` |
| Mittel | Orange | Orange | `Shift+2` |
| Hoch | Rot | Rot | `Shift+3` |

### Alters-Indikatoren

Die Farbe der Zeit zeigt, wie lange ein Einsatz schon in seinem aktuellen Status steht – egal, welche Zeit die Karte anzeigt:

- **Grau** = unter 60 Minuten
- **Gelb** = ab 60 Minuten – länger offen
- **Rot** = ab 120 Minuten – Aufmerksamkeit nötig

### Nachbarhilfe

Unterstützt eine Nachbarfeuerwehr einen Einsatz, markierst du ihn als «Nachbarhilfe»: Rechtsklick auf die Karte → «Als Nachbarhilfe markieren», oder im Einsatz-Detail der Schalter «Nachbarhilfe». Die Karte zeigt dann den Hinweis «Nachbarhilfe» mit Gebäude-Symbol, mit Notiz, wenn du eine erfasst.

### Telefon / Laufkundschaft-Abzeichen

Meldungen über den [Alarm-Link](#alarm-link-telefon-laufkundschaft) zeigen auf der Karte ein **Telefon-Symbol**, rechts in der Zeile mit der Zeit. Es heisst: Die Meldung kommt aus einer ungeprüften Quelle – die Einsatzleitung prüft sie. Dasselbe Symbol bekommt ein Einsatz, den du als [«Telefonisch»](#alles-vom-kp-aus-erfassen-wenn-die-telefone-ausfallen) erfasst.

### Ansicht – was auf den Karten steht

Im Footer sitzt das Menü **Ansicht**. Es bestimmt, welche Blöcke eine Einsatzkarte zeigt: Einsatzart, Zeiten, Meldung, Melder, Mannschaft, Fahrzeuge, Material, Auftrag und Reko – neun Schalter, dazu drei Vorlagen als Startpunkt:

- **Kompakt** – nur der Kopf der Karte. So passen mehr Einsätze auf den Schirm.
- **Standard** – alles ausser dem Melder.
- **Alles** – auch Melder und Telefonnummer.

Eine Vorlage setzt alle neun Schalter. Danach schaltest du einzelne Blöcke ein oder aus; die anderen bleiben, wie sie sind. **Adresse, Priorität und alle Warnhinweise** (Abholung, Rapport, Meldung vom Feld) lassen sich nicht abschalten.

Die Einstellung gilt **pro Gerät** und bleibt nach dem Neuladen erhalten. Zwei Arbeitsplätze am selben Ereignis dürfen sich unterscheiden: was du hier umstellst, ändert das Board der anderen nicht. Sie gilt nur für das Board, an dem du arbeitest. Die Wandanzeige (`/display/board`) zeigt immer die volle Karte – sie soll aus fünf Metern lesbar sein.

### Karten-Icon

Jede Einsatzkarte hat ein Karten-Symbol, rechts in der Zeile mit der Zeit. Ein Klick darauf öffnet die Lagekarte und hebt den Einsatz hervor.

### Rechtsklick-Menü (Kontextmenü)

Rechtsklick auf eine Einsatzkarte öffnet ein Menü mit folgenden Optionen:

| Aktion | Beschreibung |
|--------|-------------|
| Bearbeiten | Öffnet das Fenster zur Bearbeitung des ausgewählten Einsatzes |
| Reko zuweisen | Einen AdF für die Rekognoszierung auswählen («Reko ändern», wenn schon einer zugewiesen ist) |
| Fahrzeug zuweisen | Fahrzeug direkt zuweisen |
| Nachbarhilfe | Markiert Einsatz mit Nachbarfeuerwehr-Beteiligung |
| Auf Karte zeigen | Springt zur Kartenansicht |
| Einsatzzettel drucken | Druckt auf Thermodrucker (nur wenn aktiviert) |

---

## So funktioniert's: Typische Abläufe

### Setup-Checkliste (beim Aufbau des KP)

Öffnet sich von selbst, sobald ein Ereignis ausgewählt wird, und ist danach über
**«Checkliste n/m»** in der Fussleiste erreichbar. Sie führt durch das, was in den
ersten Minuten passieren muss, in dieser Reihenfolge:

1. **Standby-Nachricht senden** – erste Info an die Mannschaft (WhatsApp oder Divera-Mitteilung)
2. **Einrück-Nachricht senden** – Aufruf, ins Magazin einzurücken
3. **Personal einchecken** – Check-in-Link verteilen; hakt sich ab 3 Anwesenden selbst ab
4. **Alarm-Link teilen**
5. **Feld-Link teilen**
6. **Reko-Personen bestimmen** – hakt sich ab der ersten Reko selbst ab
7. **Fahrzeug-Fahrer zuweisen** – hakt sich selbst ab, wenn jedes Fahrzeug einen Fahrer hat
8. **Magazin-Personal zuweisen** – gegebenenfalls; hakt sich ab der ersten Person selbst ab
9. **Drucker bereit** – hakt sich selbst ab, wenn der Thermodrucker erreichbar ist oder in den Einstellungen ausgeschaltet
10. **Papier für den Ausfall** – hakt sich selbst ab, sobald er eingerichtet ist

- **Einige Zeilen haken sich selbst ab**, sobald die Lage es zeigt (siehe oben).
  Jede andere Zeile hakst du **von Hand** ab und machst sie wieder
  auf – das merkt sich jedes Gerät für sich. Eine Zeile, die sich selbst
  abgehakt hat, bleibt abgehakt, solange die Lage es zeigt; von Hand lässt sie
  sich dann nicht aufmachen.
- **Unter den Link-Zeilen steht, für wen der Link ist und wie viele Ausdrucke es
  braucht** («Für jeden Trupp, der ausrückt · 1 Ausdruck pro Fahrzeug»). Ist ein
  Thermodrucker erreichbar, druckt die Zeile den QR-Code, sonst kopiert sie den
  Link.
- **Anpassbar:** Unter Einstellungen → Checkliste blendest du einzelne Schritte
  **aus** und passt ihre Notiz an. Ausgeblendete Schritte zählen im Fortschritt
  nicht mit.

### Neuer Einsatz kommt rein

1. `N` drücken oder «Neuer Einsatz» klicken
2. Adresse und Typ eingeben
3. Einsatz erscheint in «Eingegangen»
4. Priorität setzen (`Shift+1/2/3`)
5. Entscheiden: Direkt disponieren oder erst Reko?

Kommen die Meldungen Schlag auf Schlag: der Pfeil neben **Einsatz erstellen** (oder `Ctrl ↵`) erstellt den
Einsatz und lässt den Dialog leer offen, der Cursor steht wieder im Einsatzort. Einsatzart und
«Telefonisch» bleiben für die nächste Meldung stehen.

Steht schon ein offener Einsatz desselben Ereignisses innerhalb von 50 m oder an derselben Adresse,
sagt der Dialog unter dem Einsatzort «Möglicherweise dasselbe wie …». **Zusammenführen** hängt die
Meldung samt Melder als Nachtrag an jenen Einsatz – es entsteht keine zweite Karte. **Trotzdem neu**
blendet den Hinweis aus. Alarme, die automatisch hereinkommen (Divera, Alarm-Link), werden nie von
selbst zusammengeführt: ihre Karte zeigt «Mögliches Duplikat von …» mit **Zusammenführen** und
**Kein Duplikat**.

Kommt ein Divera-Alarm nochmals mit einer **anderen Adresse**, steht auf seiner Karte «Neue Adresse». Nichts
ändert sich von selbst: **Ändern** übernimmt sie und verschiebt den Punkt auf der Karte, **×** behält die alte.
Dieselbe Adresse fragt danach nicht mehr. Die Chronik hält fest, wer entschieden hat. Ein Alarm, der noch ohne
Karte im Alarmeingang liegt, hat gleich die neue Adresse.

Jeder **offene** Einsatz lässt sich zusammenführen, auch einer, an dem schon gearbeitet wird. Was
auf der Karte ist, zieht mit um: Mannschaft, Fahrzeuge, Material, Reko-Berichte (mit Fotos), der
Rapport, Meldungen an den Trupp, Anforderungen vom Feld und die Hinweise Nachbarhilfe, Am Warten, Zu Fuss.
Vorher fragt die Karte nach und nennt, was mitkommt.

- **Auf beiden Karten dieselbe Person oder dasselbe Fahrzeug:** es bleibt bei einer Zuweisung (der
  der verbleibenden Karte).
- **Zwei Einsatzleiter:** der der verbleibenden Karte bleibt es.
- **Zwei Rapporte:** beide bleiben erhalten; das Einsatztagebuch (PDF) druckt den zweiten unter
  «Schadenplatz-Rapport von #7 (zusammengeführt)».
- **Status:** die verbleibende Karte behält ihren Status – ausser die andere war schon weiter
  (z. B. «Im Einsatz»), dann übernimmt sie diesen.
- **Abholung:** warten beide Karten, bleibt eine offen, mit beiden Notizen.
- **Nummer:** die zusammengeführte Karte behält ihre Nummer (sie wird nicht neu vergeben) und kommt
  mit **Trennen** mit ihr zurück.

Abgeschlossene Einsätze werden nie zusammengeführt, weder als Ziel noch als zweite Karte. Der
Verlauf hält fest, was übernommen wurde («Übernommen von …»). Rückgängig machen:
«Rückgängig» im Hinweis unten rechts oder **Trennen** in der Chronik des Einsatzes – alles geht dabei
zurück, ausser was seither von Hand geändert wurde. Trennen geht nicht mehr, wenn der verbleibende
Einsatz abgeschlossen oder selbst zusammengeführt ist. Ein Reko-Link der zusammengeführten Karte
funktioniert weiter und landet auf der verbleibenden Karte, ein Trupp auf `/feld` findet die
verbleibende Karte, und Fotos werden kopiert, nie verschoben; die Reaktionszeiten zählen ab der
ersten Meldung.

### Alarmeingang (Alarme aufs Board holen)

Alarme aus der Alarmierung – Divera oder ein anderes System über die offene
Webhook-Schnittstelle (`docs/ALARM-INTEGRATIONS.md`) – landen zuerst im **Alarmeingang**.
Ist bei einem Ereignis das automatische Anhängen eingeschaltet, stehen sie zusätzlich gleich
als Karte in «Eingegangen». Ein Alarm, der vor mehr als 24 Stunden ausgelöst wurde, wird nicht
automatisch angehängt (Divera lässt Alarme oft tagelang offen): Er bleibt im Alarmeingang und
lässt sich dort von Hand anhängen.

- **Öffnen:** das Eingangs-Symbol oben neben der Glocke. Die Zahl darauf zählt die **neuen**
  Alarme der letzten 24 Stunden. Ein zweiter Klick darauf, `Esc` oder ✕ schliesst ihn. Auch im
  Benutzermenü unter «Verwaltung» und auf dem Handy unter «Meldungen»; alte Links auf `/divera-pool`
  landen auf dem Board mit offenem Alarmeingang.
- **Neben dem Board, nicht davor:** Auf dem Desktop steht er rechts zwischen Kopf- und Fussleiste,
  ohne das Board abzudunkeln – man arbeitet weiter, und ein angehängter Alarm erscheint sofort in
  «Eingegangen». Ein Klick aufs Board schliesst ihn nicht. Auf dem Handy ist er ein Sheet von unten.
- **Neu** – was noch auf keinem Board ist (höchstens 24 Stunden alt), das Neueste zuoberst, mit
  Titel, Adresse und Meldung. **Anhängen** pro Zeile, **Alle anhängen** für alle neuen auf einmal
  (auf dem Handy unten im Sheet).
- **Heute zugewiesen** – seit Mitternacht angehängt, als kurze Zeile mit der Nummer des Einsatzes,
  der daraus wurde («→ 14»).
- **Früher** – zugeklappt: frühere Tage und archivierte. Ein Alarm, den einen Tag lang niemand
  angehängt hat, steht hier und lässt sich von hier aus noch anhängen.
- **Suche** über Titel, Meldung, Adresse, Divera-Nummer und Absender; während einer Suche ist
  «Früher» aufgeklappt. Solange der Alarmeingang offen ist, meldet sich ein neuer Alarm mit
  Hinweis und Ton.

**Anhängen** auf einer Zeile hängt den Alarm ohne Rückfrage an das Ereignis, das dieses Fenster
zeigt; die Meldung nennt das Ereignis und die Einsatznummer und bietet **Rückgängig** – der Alarm
steht dann wieder im Alarmeingang, solange an der neuen Karte noch niemand gearbeitet hat. Gefragt
wird weiterhin, wo es etwas zu entscheiden gibt: bei einem möglichen Duplikat, bei einem echten
Alarm in eine Übung, bei **Alle anhängen** und über **Anderes Ereignis …** – dort ist das Ereignis
dieses Fensters vorgewählt.
Übungs-Alarme gehen nur an eine Übung. Ein echter Alarm an eine Übung geht, aber erst nach dem
Hinweis, was das heisst: die Ausalarmierung wird nur simuliert, und die Überfällig-Schwellen sind
50 % länger. Bei **einem** Alarm prüft der Dialog wie «Neuer Einsatz», ob schon ein offener
Einsatz an derselben Adresse oder innert 50 m steht – «Möglicherweise dasselbe wie …» mit
**Zusammenführen** (der Alarm wird Nachtrag zu jenem Einsatz) oder **Trotzdem neu**. Wird nicht
zusammengeführt, auch bei «Alle anhängen», trägt die neue Karte «Mögliches Duplikat von …» wie
ein automatisch angehängter Alarm.

Anhängen dürfen Editoren und Admins; Viewer sehen den Alarmeingang nicht. Im Demo-Modus ist
keine Alarmierung angebunden, und der Alarmeingang sagt das.

### Reko durchführen

1. Einsatz in «Reko» verschieben (ziehen oder `>`)
2. Rechtsklick auf die Einsatzkarte → «Reko zuweisen»: einen AdF für die Reko wählen
3. Bei Bedarf den Reko-Link kopieren (Einsatz-Detail, Reiter *Reko* → «Direkt-Link») und
   z. B. über WhatsApp an den AdF senden
4. Ist der AdF am Einsatzort, tippt er «Ich bin vor Ort» → der KP sieht die Ankunft mit Uhrzeit
5. Reko-Formular ausfüllen, Fotos hochladen
6. Basierend auf Bericht: Disponieren oder Abschliessen

**Wo das Reko-Ergebnis landet:** Im Einsatz-Detail – auch in den Anzeige-Ansichten unter `/display` – steht unter **Reko-Ergebnis** die Beurteilung, die Gefahren, der Personal- und Zeitbedarf, der Lagetext **und die hochgeladenen Fotos**. Ein Klick auf ein Bild öffnet es in voller Grösse. Die Bilder sind auch über einen Freigabelink sichtbar – ohne Login, für alle, die den Link haben. Sichtbar werden dabei nur Fotos aus **abgeschickten** Reko-Berichten des verlinkten Ereignisses; Fotos eines Entwurfs und Fotos aus dem Schadenplatz-Rapport bleiben hinter der Anmeldung. Wer den Link weitergibt, gibt die Reko-Fotos mit.

**Ohne Handy draussen:** Kann der Reko-AdF das Formular vor Ort nicht ausfüllen,
meldet er seine Feststellungen über Funk, und du erfasst den Bericht im KP – siehe
[Alles vom KP aus erfassen](#alles-vom-kp-aus-erfassen-wenn-die-telefone-ausfallen).

**Reko-Status auf Karten** (Block «Reko» in der Ansicht):
- Keine Reko-Zeile: Es ist noch keine Reko zugewiesen.
- Reko-Zeile mit Fernglas und Name: Die Reko ist zugewiesen. Ist sie vor Ort, steht
  «vor Ort HH:MM» hinter dem Namen.
- Fernglas-Knopf in der Zeile mit der Zeit: Der Reko-Bericht ist übermittelt. Ein Klick
  öffnet ihn.

### Ressourcen zuweisen und losschicken

1. Fahrzeuge zuweisen: Zahlentasten `1-9`
2. AdF und Material aus den Seitenleisten auf die Einsatzkarte ziehen (Drag & Drop)
3. Einsatz in «Disponiert» verschieben
4. «WhatsApp kopieren» kopiert die Einsatzdetails → im WhatsApp-Gruppenchat einfügen und senden
5. Optional: «Aufgebot» klicken → zugewiesene AdF direkt via Divera-Push alarmieren
6. Melden die AdF, dass sie am Einsatzort sind → Karte nach «Im Einsatz» verschieben

### Divera-Alarmierung

Zusätzlich zum Versand über WhatsApp oder zum Ausdruck alarmierst du zugewiesene AdF direkt über **Divera 24/7** (Push). Der Alarm enthält als **Stichwort** den Einsatztyp (z. B. «KP: Elementarereignis») und als Text die Einsatzdetails (Meldung, Fahrzeuge, Mannschaft, Material); die Adresse wird als Divera-Feld mitgegeben.

- **Wo:** Knopf **«Aufgebot»** im Einsatz-Detail und **«Aufgebot senden»** im Disponiert-Dialog.
- **Empfänger:** Die AdF des Einsatzes sind vorausgewählt. Die **Fahrer** der zugewiesenen Fahrzeuge stehen auch in der Liste, sind aber nicht vorausgewählt. Du prüfst die Auswahl und sendest mit «Aufgebot senden».
- **Verknüpfung:** Nur mit Divera **verknüpfte** Personen können alarmiert werden – nicht verknüpfte sind ausgegraut. Verknüpft wird über den Divera-Personen-Sync: Einstellungen → Personal → «Mit Divera abgleichen».
- **Aktivieren:** Unter Einstellungen → Ausalarmierung schaltest du «Ausalarmierung» ein. Danach sendest du dort auch einen **Testalarm** an einen einzelnen AdF. Ist auf dem Server kein Alarmierungs-Anbieter hinterlegt, ist der Schalter **ausgegraut** und die Zeile sagt es. Ohne Anbieter oder mit ausgeschalteter Ausalarmierung erscheint auf dem Board kein «Aufgebot»-Knopf. Welche Bereiche eingerichtet sind, steht unter **Einstellungen → Integrationen**.
- **Divera FREE oder ALARM/PRO:** KP Rück behandelt alle Divera-Pläne gleich – Aufgebot, Mitteilung und Rückmeldungen laufen über dieselben Aufrufe. Was ein Plan zulässt, legt Divera fest.
- Im **Übungs- und Demo-Modus** geht kein Divera-Alarm hinaus. Auch im Normalbetrieb alarmiert KP Rück nur per Push und löst nie einen Pager aus – so gibt es keine Doppel-Alarmierung.

### Divera-Mitteilung (Info, kein Alarm)

Die Standby-Info aus der Checkliste – «KP-Rück ist aktiv, bitte Telefon
mitnehmen» – schickst du über WhatsApp oder direkt als **Divera-Mitteilung**.
Eine Mitteilung ist bewusst **kein Alarm**: sie erscheint als Push in der
Divera-App, löst keine Alarmierung aus und steuert keinen Pager an.

- **Wo:** In der Setup-Checkliste steht **«Divera-Mitteilung»** neben «WhatsApp
  senden», in beiden Nachrichten-Zeilen. Der Knopf erscheint nur, wenn ein
  Alarmierungs-Anbieter eingerichtet **und** die Ausalarmierung eingeschaltet ist.
- **Empfänger:** **Nichts** ist vorausgewählt. Im Bestätigungsfenster kreuzt du die
  **Divera-Gruppen** an. «Alle im Standort» kannst du auch wählen; dann erscheint
  eine Warnung («Geht an die ganze Feuerwehr …») – eine Mitteilung für «Pikett»
  soll nicht versehentlich die ganze Feuerwehr erreichen.
- **Text:** kommt aus der Vorlage unter Einstellungen → Ausalarmierung →
  «WhatsApp-Nachrichten». Im Fenster passt du ihn vor dem Senden noch an.
- Im **Übungs- und Demo-Modus** geht keine Mitteilung hinaus.
- **Hinweis Divera-FREE:** dort ist nur **eine Mitteilung alle fünf Minuten**
  möglich.

### Personal-Check-in

AdF checken sich über den QR-Code selbst ein. Wer kein Handy dabei hat oder
nicht scannen kann, checkst du im **Appell** vom KP aus ein – siehe unten.

**Der feste Aushang im Magazin.** Ein Admin erstellt ihn unter **Einstellungen › Personal ›
Check-in-Aushang** und druckt ihn auf A4. Sein QR-Code öffnet immer den Check-in des echten
Ereignisses, das gerade offen ist: Name eintippen, «Einchecken», fertig – das Telefon merkt
sich den Namen. Sind zwei Ereignisse offen, wählt die Person. Ist keines offen, sagt die Seite
das. Gäste und Namen, die es doppelt gibt, melden sich beim KP. Der Code läuft nie ab, auch ein
Foto davon funktioniert; «Ersetzen» macht ihn sofort ungültig.

**Anrückend (Divera).** Ist Divera angebunden, siehst du im Appell und zuoberst in
der Personen-Leiste, welche AdF auf den Divera-Alarm geantwortet haben: eine Zeile
mit Zahlen («4 kommen · 2 kommen nicht»), dann alle, die kommen und noch nicht
anwesend sind, mit Grad. Mit «da» checkst du sie direkt ein. Wer mit «Kommt nicht»
geantwortet hat, steht gedämpft in einer eigenen Gruppe mit ✕. Auch ihn kannst du
einchecken – falls er sich verklickt hat. Die Liste zeigt nur Ja oder Nein: keine
Antwortzeit und keine geschätzte Ankunftszeit. **Eine Divera-Antwort checkt
niemanden von selbst ein.** Es zählen Alarme der letzten 6 Stunden. Wer schon
anwesend oder schon wieder gegangen ist, fehlt in der Liste. Antworten von
Divera-Mitgliedern ohne verknüpfte Person zählt die Zeile mit, nennt sie aber nicht
einzeln. Das sehen Editoren und Admins, nicht Viewer. Ohne Divera oder ohne
aktuellen Divera-Alarm erscheint nichts davon.

### Geplante Zeiten: «kommt um» und «geht um»

Wer später kommt oder früher gehen muss, sagt es meist im Voraus. Im Appell hältst du es
fest: die **Uhr** am Ende der Zeile öffnet die Zeiten der Person, zuunterst steht
**«Geplant»**. Bei jemandem, der da ist, heisst das Feld **«Geht um»**, bei jemandem, der
noch nicht da ist, **«Kommt um»**. Ein Tipp darauf öffnet das Zeitrad; «OK» übernimmt die
Zeit, «keine Zeit» nimmt sie wieder weg.

Was **«Geht um»** bewirkt, steht dort selbst: «Die Auswahllisten zeigen «bis …».
15 Minuten vorher kommt eine Meldung in die Glocke.» **«Kommt um»** steht als «ab 20:00» bei
der Person und löst keine Meldung aus.

- **Im Appell** steht die Zeit in der Zeile: «18:47 – 22:00» heisst da seit 18:47, geht um
  22:00; «ab 20:00» steht bei jemandem, der noch kommt. In der letzten Stunde vor «Geht um»
  wird die Zeit gelb und zählt herunter («18:47 – 22:00 · in 29'»), danach steht
  «22:00 · fällig».
- **Beim Zuweisen** steht in den Auswahllisten für Mannschaft, Fahrer und Reko «bis 22:00»
  bei der Person. Wählst du jemanden, der innert einer Stunde geht, steht darunter «Geht um
  22:00 – in 29'. Zuweisen geht trotzdem.» Das ist ein Hinweis, keine Sperre.
- **Die Glocke** meldet ab 15 Minuten vor der Zeit «Geht um 22:00» mit dem Namen – nur für
  eingecheckte Personen. Die Meldung schliesst sich von selbst, wenn die Person ausgecheckt
  ist oder die Zeit geändert wurde. Sie gehört zu den «Ressourcen-Warnungen» (Einstellungen →
  Betrieb → Benachrichtigungen): sind diese ausgeschaltet, kommt sie nicht.

Die Zeit ist ein Plan, kein Eintrag in der Anwesenheit: sie checkt niemanden ein oder aus.
Dieselben Zeiten setzt du auch im Fenster einer Person in der Personen-Leiste, unten bei
«ab» und «bis». Die AdF geben sie auch selbst an: wer auf dem Check-in-Link anwesend ist,
über «bis» neben seinem Namen; wer auf `/feld` noch nicht eingecheckt ist, über «Ich komme
um …». Ist eine Zeit gesetzt, steht sie auf dem Knopf – im Fenster der Person «kommt 20:00»
und «geht 22:00», auf dem Check-in-Link «geht 22:00», auf `/feld` «Komme um 20:00» –, und ein
Tipp darauf ändert sie.

### Alles vom KP aus erfassen (wenn die Telefone ausfallen)

Jeder Link ohne Anmeldung – Check-in, Reko, Feld, Alarm – ist ein **Eingangskanal,
nicht der Ort, an dem die Daten wohnen**. Über ihn erfasst der Trupp draussen die
Daten direkt. Geht das unterwegs nicht, erfasst der KP dieselben Angaben am Board –
nach einer Meldung über Funk, Telefon oder WhatsApp. Das ist kein Komfort, sondern der
Normalfall: kein Empfang im Keller, leerer Akku, Handschuhe, oder eine Mannschaft,
die um 02:00 keine App öffnet – dann diktiert der Trupp über Funk, und der KP ist
das einzige Eingabegerät, das das System noch hat.

**Appell (Anwesenheit).** Der Appell ist eine eigene Seite. Du öffnest ihn über
Fuss­zeile → *Links & QR* → Zeile **Anwesenheit** → «Appell öffnen», am Fuss der
Personen-Leiste, über die Ereignis-Checkliste und auf dem Handy oben im Sheet «Personal».
Zurück zum Board geht es über die Navigation.

- Eine Zeile pro Person, alphabetisch und **stabil** – die Reihenfolge bleibt, auch
  wenn du den Status änderst. Jeder Klick auf die Zeile schaltet weiter:
  *nicht anwesend → anwesend → gegangen* → wieder *anwesend* (ein neuer Aufenthalt).
- **Jeder Klick gilt sofort.** Die Zeile ändert sich, bevor der Server geantwortet hat;
  jede Änderung geht sofort als eine Anfrage an den Server. Bis die Antwort da ist, steht
  in der Zeile «speichert …», und diese Person nimmt solange keine zweite Änderung an. Kam
  keine Antwort, ist die Änderung **nicht gespeichert**: die Zeile zeigt wieder den Stand
  des Servers und «nicht gespeichert». Von selbst wird nichts nachgeschickt – mach die
  Änderung noch einmal. Lehnt der Server eine Änderung ab, springt die Zeile zurück und
  eine Meldung sagt es.
- **Zwei am selben Appell.** Hat inzwischen jemand anders dieselbe Person geändert (ein
  zweites Gerät, der Check-in-Link), wird deine Änderung nicht gespeichert: die Zeile
  zeigt den Stand des anderen, und eine Meldung nennt die Person. Nichts wird
  stillschweigend überschrieben.
- **Ab Ereignisbeginn.** Hakst du im Appell jemanden ab, der an diesem Ereignis noch
  nie anwesend war, gilt die Person ab dem Beginn des Ereignisses als anwesend – du holst
  den Appell ja meist nach. Wer schon einmal da war und wiederkommt, zählt ab jetzt. Wer
  sich selbst eincheckt (Link, QR, Plakat, `/feld`), über eine Zuweisung dazukommt oder
  als neue Person erfasst wird, behält die echte Uhrzeit.
- **Rückgängig:** ↶ über der Liste nimmt den letzten Schritt zurück, ↷ stellt ihn direkt
  danach wieder her, auch mit ⌘Z / Ctrl+Z. Zurückgenommen wird genau, was der Schritt
  geändert hat, auch eine geplante Zeit. Hat inzwischen jemand anders eine der Personen
  geändert, bleibt deren Stand; die Meldung sagt, wie viele zurückgesetzt wurden und wer
  nicht. Die Schritte gelten, solange du im Appell bleibst.
- Nach einem Klick auf einen Suchtreffer ist die Suche wieder leer und bereit für den
  nächsten Namen. «Nur Anwesende» blendet alle anderen aus.
- «Gegangen» heisst: war da und hat sich abgemeldet. Wer um 20:40 heimgegangen
  ist, ist nicht dasselbe wie jemand, der nie da war. Der Ereignisbericht führt
  nur, wer da war – mit Von und Bis.
- **Zeiten korrigieren:** Die Uhr am Ende der Zeile öffnet alle Aufenthalte der Person,
  jeder mit «Von» und «Bis». Ein Tipp auf eine Zeit öffnet das Zeitrad: drehen oder die
  Uhrzeit eintippen («2339» wird 23:39), dann «OK» – einen Speichern-Knopf gibt es
  nicht. «Jetzt» setzt die aktuelle Zeit, «ab Beginn» den Ereignisbeginn. Die Stunden
  im Ereignisbericht folgen.
- **Eine Zeit für mehrere:** «Mehrere» neben «Nur Anwesende» gibt jeder Zeile ein
  Kästchen; ein Klick auf die Zeile wählt die Person aus und checkt niemanden ein oder
  aus. Über der Liste wählst du mit «Alle Anwesenden» oder «Seit Beginn 18:04» (alle, die
  seit dem Ereignisbeginn anwesend sind) auf einmal aus, «Keine» leert die Auswahl. Die
  Auswahl bleibt beim Suchen und mit «Nur Anwesende» bestehen. Unten setzt «Von setzen»
  oder «Bis setzen» eine Zeit für alle Ausgewählten, jeweils im letzten Aufenthalt; «Bis»
  checkt Anwesende auf diese Zeit aus, eine Zuweisung bleibt bestehen. Vor «OK» steht,
  wie viele Personen die Zeit erhalten und wer ausgelassen wird – wer nicht eingecheckt
  ist oder bei wem sich die Zeit mit einem früheren Aufenthalt überschneidet. Das Ganze
  ist ein Schritt: ↶ nimmt ihn für alle zurück.
- **«Bis» geht auch, solange die Person da ist:** setzt du es, ist sie ab dieser Zeit
  «gegangen». Ein offenes «Bis» heisst «noch da»; ist das Ereignis beendet, steht dort
  das Ereignisende. «noch da» im Zeitrad öffnet den letzten Aufenthalt wieder.
- **Nach dem Ereignisende zählt keine Zeit.** Eine Zeit danach nimmt das Zeitrad nicht
  an, und wer beim Ereignisende noch da war, steht im Ereignisbericht bis zum
  Ereignisende – in der Liste und in den Stunden.
- Der Papierkorb löscht einen Aufenthalt, «Wieder da» beginnt einen neuen.
- Kopfzeile: `{anwesend} anwesend · {gegangen} gegangen · {total} Personal`.
- **«Alle auschecken»** (am Computer) setzt am Ende des Ereignisses alle Anwesenden auf
  «gegangen». Zuweisungen bleiben bestehen, andere Ereignisse werden nicht berührt. Ein
  ↶ holt alle zurück – ausser wer inzwischen geändert wurde; diese nennt eine Meldung.
- Ist eine Person noch einem Einsatz zugewiesen, fragt der Appell beim Auschecken
  nach. Du kannst trotzdem auschecken; die Zuweisung bleibt, und du entfernst sie
  danach auf dem Board. Ein hartes Verbot würde zwingen, zum Auschecken die Ansicht
  zu wechseln.
- Wer als *nicht verfügbar* geführt ist, erscheint ausgegraut mit «nicht verfügbar»
  und lässt sich nicht anklicken.
- **«Neue Person hinzufügen»** im Appell erfasst eine zusätzliche Person **und checkt
  sie direkt ein** – sie ist sofort anwesend. Sie gilt als Gast **nur für dieses
  Ereignis**: in *Einstellungen → Personal* und in anderen Ereignissen erscheint sie
  nicht. Dasselbe gilt für «Neue Person hinzufügen» auf dem Check-in-Link und
  «Person hinzufügen» im Fahrer-Dialog. In den Bestand gehört, wer in den
  Einstellungen erfasst wird.

> **Nachbarhilfe und Zivilschutz können sich nicht selbst einchecken.** Der Check-in
> zeigt nur den eigenen Bestand, und Sichtbarkeit kommt aus den Zuweisungen. Der
> vorgesehene Weg ist: im Appell (oder in der Seitenleiste) über **«Neue Person
> hinzufügen»** erfassen und anschliessend dem Einsatz zuweisen. Das ist kein
> Fehler und kein fehlendes Feature – es ist der Arbeitsweg.

**Reko-Bericht über Funk.** Im Einsatz-Detail, Reiter *Reko*, steht der Reko-Bericht
des Einsatzes als offenes Formular – auch bei einem Einsatz, bei dem noch nie jemand
draussen war. Es ist dasselbe Formular wie auf dem Reko-Link: Trupp und KP
bearbeiten denselben Bericht. Hat der Trupp schon übermittelt, ergänzt du seinen
Bericht direkt; ein zweiter Bericht entsteht nicht. Erfassungsweg und Absender bleiben
nachvollziehbar: in der Chronik des Einsatzes und in den Ausdrucken mit «(Feld)» oder
«(Funkmeldung)». Fotos, die per WhatsApp oder
Telefon hereinkommen, hängst du unter «Fotos» an, auch nachträglich.
Einen Speichern-Knopf gibt es nicht: jede Angabe wird sofort gespeichert, und
oben rechts im Block steht kurz «Synchronisiert – hh:mm». Ein neuer Bericht bleibt ein Entwurf,
bis **«Einsatz relevant?»** beantwortet ist (Ja oder Nein) – dann ist er übermittelt wie
ein Bericht des Trupps: die Reko gilt als erledigt, die Glocke meldet den Bericht, und
steht der Einsatz in «Reko», kommt er auf «Reko abgeschlossen».
Ein Statuswechsel reicht nichts ein.

**«Reko vor Ort» über Funk.** Meldet die Reko über Funk, dass sie am Einsatzort ist,
setzt du «Reko vor Ort» im Einsatz-Detail: zuoberst im Reiter *Reko* oder in der
Übersicht unter *Funkmeldungen*, wo auch «Abholung nötig» steht. «Angekommen» und
«Einsatz beendet» sind keine Schalter: sie kommen als Meldungen vom Feld herein, den
Status setzt du über die Spalten. Im Reiter *Reko* passt du die Uhrzeit an – eine fünf
Minuten später notierte Meldung gehört fünf Minuten zurück. Schaltest du «Reko vor Ort»
wieder aus, ist die Uhrzeit entfernt: ein missverstandener Funkspruch wird korrigiert,
nicht ergänzt.

**«Telefonisch».** Du findest den Schalter im Dialog *Neuer Einsatz* in der Zeile
**Merkmale** ganz unten (nach Kontakt/Melder und Telefonnummer). Im Einsatz-Detail
setzt oder änderst du ihn nachträglich in derselben Zeile – die realistische
Reihenfolge ist «erst eintippen, dann merken, dass es ein Anruf war». Der Einsatz bekommt
dasselbe [Telefon-Abzeichen](#telefon-laufkundschaft-abzeichen) wie eine Meldung
über den Alarm-Link. «Telefonisch» ist eine Behauptung, kein Nachweis: es heisst nur,
dass eine Bedienperson es so erfasst hat. Für die Statistik ist das kein Herkunftsbeleg.

**Woran man sieht, welcher Weg es war.** Gedruckte und exportierte Unterlagen
(Lageblatt, Ereignisbericht-PDF, Einsätze-Export, Thermo-Board-Ausdruck) schreiben
**«(Feld)»** neben eine Erfassung vom Feld. **«(Funkmeldung)»** kennzeichnet eine
Erfassung im KP. Ein Bericht, den der Trupp übermittelt und der KP ergänzt hat, zeigt
beide Einträge, jeden mit seiner Herkunft. Beim Normalfall – ein AdF checkt sich
selbst ein – steht bewusst nichts.

**Grenzen, die man kennen sollte:**

- Der Check-in-Link braucht keine Anmeldung und ist **anonym**: wer den QR-Code hat,
  kann jede Person aus der Liste einchecken, und KP Rück hält nicht fest, wer das
  war. Eine Erfassung am Board trägt dagegen den Namen der Bedienperson.
- Ist ein Link an die falschen Leute gelangt: Fusszeile → *Links & QR* → der
  **Kreispfeil** in der Zeile → «Neu erzeugen». Das geht für den **Check-in-Link**, den
  **Alarm-Link** («Alarm erfassen») und den **Wandanzeige-Link**. Der neue Link und sein
  QR-Code stehen sofort in der Zeile; der bisherige gilt nicht mehr. Den Feld-Zugang
  ersetzt du über «Neu» beim Feld-Code.
- Das Board kennt **drei** Zustände, der Check-in auf dem Handy **zwei**: «Anwesend»
  und «Nicht anwesend». Ein Tipp auf eine anwesende Person checkt sie dort aus; sie
  erscheint danach als «Nicht anwesend», nicht als «Gegangen», und ist mit einem Tipp
  wieder da. Den Unterschied zu «nie da gewesen» hält nur das Board fest.
- Ob die Reko vor Ort ist, ist eine Funkmeldung: zuoberst im Reiter *Reko*, in der
  Übersicht unter *Funkmeldungen* und im Rechtsklick-Menü der Karte setzt du immer
  dieselbe Angabe.

### Anforderungen vom Feld

Was ein Trupp auf `/feld` schickt – ein Chip, ein getippter Satz, eine Abholung – ist
eine Aufgabe, nicht bloss eine Benachrichtigung: **offen → in Arbeit** (gegebenenfalls) **→
erledigt**, mit wer und wann. «Material nötig» und «Verstärkung nötig» kommen
strukturiert an (Gerät aus dem Inventar, Anzahl, Notiz), also «Material: Tauchpumpe
Gr. ×2» statt Prosa.

- **Wo:** als kurze Zeile auf der Einsatzkarte, im Einsatz-Detail im Reiter **Feld**
  und zuoberst unter «Meldungen» (`B`, die Glocke) bei **«Vom Feld – offen»**.
- **In Arbeit · Erledigt · Wieder öffnen.** Der Trupp sieht den Stand auf dem Handy
  («KP: in Arbeit», «erledigt · 14:32 · Name»). **Erledigt** hält die Uhrzeit und den
  Namen der bearbeitenden Person fest, nimmt die Anforderung von Karte und Seitenleiste
  und schliesst ihre Meldung in der Glocke. Im Reiter **Feld** bleibt sie gedämpft stehen,
  mit «Wieder öffnen».
- **Eine Meldung in der Glocke schliessen erledigt nichts:** die Anforderung gilt dann als
  «gesehen» (der Trupp liest «Vom KP gesehen») und bleibt offen. Dasselbe macht
  **Gesehen** direkt an der Anforderung. «Alle schliessen» lässt Anforderungen
  stehen. Die Glocke zählt weiterhin alle offenen Anforderungen.
- **Material zuweisen / Mannschaft zuweisen** öffnet den gewohnten Zuweisungsdialog für
  diesen Einsatz und setzt die Anforderung auf «in Arbeit». Bei Material ist die Suche
  schon auf das benötigte Gerät eingegrenzt; ausgewählt ist noch nichts.
- **Abholung:** *Erledigt* hier und «Abholung disponiert» am Abholungs-Band sind
  dieselbe Aktion.
- Fassen zwei Bedienende gleichzeitig dieselbe Anforderung an, bekommt der zweite
  «inzwischen geändert», statt den ersten zu überschreiben. Wird der Einsatz
  abgeschlossen, schliessen sich seine offenen Meldungen; Material, Verstärkung und
  Abholung bleiben offen, bis sie jemand erledigt.

### Mehrere Einsätze gleichzeitig

- Mit `S` oder `/` die richtige Karte gezielt suchen, statt das Board von Auge abzusuchen
- Prioritäten helfen beim Überblick (Rot = dringend)
- Alters-Badges zeigen, welche Einsätze lange offen sind
- Werden mehrere gleichzeitig überfällig, kommt eine einzige Meldung («8 Einsätze warten lange»); «Anzeigen» öffnet die Liste
- Seitenpanel für die Details nutzen (auf breiten Bildschirmen), Karte auf `G M`
- Im offenen Detail-Dialog wechseln `←`/`→` zwischen den Reitern

### Gelöschten Einsatz wiederherstellen

Löschen fragt nicht nach: `Delete` auf der ausgewählten Karte oder der Papierkorb im
Einsatz-Detail nimmt den Einsatz sofort vom Board und gibt frei, was ihm zugewiesen war. Der
Hinweis unten rechts («Einsatz gelöscht») nennt, wie viele Personen und welche Fahrzeuge
dabei frei wurden, und holt den Einsatz mit **«Rückgängig»** zurück.

Ist der Hinweis weg, führt der Weg über den **Verlauf** (`J`): unter der Zeile «Einsatz
gelöscht» steht der Knopf **«Einsatz wiederherstellen»** – auch nach einem Neuladen und an
einem anderen Gerät. Der Filter «Status» kürzt die Suche ab. Den Knopf sehen Editoren und
Admins.

- Der Einsatz kommt mit seinen Zuweisungen zurück, in die Spalte, in der er stand. War er
  ein Stopp eines Auftrags, steht er danach am Ende des Auftrags. Der Verlauf hält beides
  fest: «Einsatz gelöscht» und «Einsatz wiederhergestellt».
- Steht eine seiner Ressourcen im Weg, kommt nichts zurück. Der Hinweis «Nicht
  wiederhergestellt» nennt sie: «… ist nicht verfügbar. Die aktuelle Zuweisung bleibt
  bestehen.» Beheben, was im Weg steht, dann den Knopf noch einmal drücken:
  - Die Ressource wurde seither anderswo neu zugewiesen (Verbrauchsmaterial zählt nicht):
    diese neue Zuweisung dort abziehen.
  - Die Person ist ausgecheckt: im Appell wieder einchecken.
  - Die Person ist als «Nicht verfügbar» geführt: Einstellungen → Personal → Bearbeiten,
    «Verfügbarkeit» auf «Verfügbar» stellen.
  - Das Fahrzeug oder Gerät ist «Nicht einsatzbereit»: Einstellungen → Fahrzeuge bzw.
    Material, das Häkchen bei «Nicht einsatzbereit» wegnehmen.
  - Das Fahrzeug oder Gerät ist archiviert: ebendort «Archivierte anzeigen», dann
    «Zurückholen».
- Eine **zusammengeführte** Meldung hat diesen Knopf nicht. Sie kommt mit **Trennen** in der
  Chronik des verbleibenden Einsatzes zurück – wann das geht, steht unter
  [Neuer Einsatz kommt rein](#neuer-einsatz-kommt-rein).

---

## Einsatz-Workflow

Einsätze durchlaufen 7 Spalten: **Eingegangen** → **Reko** → **Reko abgeschlossen** → **Disponiert / Anfahrt** → **Im Einsatz** → **Rückfahrt** → **Abgeschlossen**

| Spalte | Beschreibung |
|-------|-------------|
| Eingegangen | Neu gemeldet, Details erfassen |
| Reko | Erkundung vor Ort läuft (optional) |
| Reko abgeschlossen | Reko-Bericht liegt vor, Entscheid steht aus |
| Disponiert / Anfahrt | Ressourcen zugewiesen, Trupp unterwegs |
| Im Einsatz | Aktive Arbeitsphase |
| Rückfahrt | Arbeit fertig, Trupp fährt zurück |
| Abgeschlossen | Erledigt, Personal & Fahrzeuge automatisch freigegeben. Die Spalte lässt sich einklappen. |

**Rückfahrt oder Abgeschlossen?**

- **Rückfahrt** – Die Arbeiten am Schadenplatz sind beendet. Mannschaft und Fahrzeuge befinden sich auf der Rückfahrt oder sind noch nicht vollständig zurück. Material kann weiterhin am Schadenplatz stehen.
- **Abgeschlossen** – Der Einsatz ist vollständig erledigt. Mannschaft und Fahrzeuge sind wieder verfügbar. Beim Material ist geklärt, was ins Magazin zurückgekehrt, verbraucht oder vor Ort geblieben ist. Der Rapport ist eingegangen oder sein Fehlen wurde bewusst geprüft.

Ein «Archiv» für einzelne Einsätze gibt es nicht – archiviert wird das **Ereignis** als Ganzes (`G E`).

**Verschieben:** Karte in neue Spalte ziehen, oder `>` / `<` Tasten nutzen.

**Reihenfolge innerhalb einer Spalte:** Karten lassen sich innerhalb derselben Spalte per Drag & Drop sortieren – oder ohne Ziehen über **Nach oben** / **Nach unten** im Rechtsklick-Menü der Karte. Die manuelle Reihenfolge bleibt erhalten und wird auch nach einem Reload bzw. auf anderen Geräten gleich angezeigt (sie springt nicht mehr in die ursprüngliche Reihenfolge zurück).

**Spalten überspringen:** Erlaubt. Nicht jeder Einsatz braucht Reko.

**«Status wurde gerade geändert» – zwei Boards gleichzeitig:** Hat jemand anderes die Karte verschoben, kurz bevor dein Verschieben ankommt, ändert sich nichts. Die Karte steht wieder dort, wo der Server sie hat, und ein kleiner Dialog sagt, wer sie wann wohin gesetzt hat («Jetzt» gegenüber «Du wolltest»). Der hervorgehobene Knopf (oder `Esc`) lässt sie so. «Trotzdem …» führt dein Verschieben doch aus und sagt vorher, was es bewirkt – etwa dass ein abgeschlossener Einsatz wieder geöffnet und die freigegebene Mannschaft erneut zugewiesen wird. In der Chronik des Einsatzes stehen beide Schritte; deiner ist markiert mit «war schon abgeschlossen (gerade eben)».

**Meldung vom Feld «Einsatz beendet»:** Der Hinweis auf der Karte bzw. im Detail schiebt den Einsatz mit einem Klick nach **Rückfahrt** – und hört dort auf. Er startet **nicht** den Abschluss (Materialabfrage, Rückfragen): der Trupp fährt gerade heim, das ist genau diese Spalte. Abgeschlossen wird nachher, wie sonst auch. Braucht der Trupp eine Mitfahrgelegenheit, meldet er eine **Abholung** – die erscheint als eigenes Band im Einsatz-Detail, gleich neben der Feld-Meldung.

---

## Aufträge (mehrere Stopps)

Bei einer **Flächenlage** (z. B. Sturm- oder Hochwasserschäden mit vielen kleinen Einsätzen) fährt oft **ein Trupp** mehrere Schadenplätze nacheinander ab. Ein **Auftrag** bündelt dazu mehrere Einsätze zu **geordneten Stopps** für genau diesen Trupp – statt jeden Einsatz einzeln zu disponieren, planst du die ganze Abfahrt als eine Einheit.

Öffnen mit der Taste `A` oder über die **Aufträge**-Leiste am unteren Bildschirmrand.

### Auftrag erstellen & Stopps hinzufügen

1. **Neuer Auftrag** in der Aufträge-Leiste (Name + Farbe wählen – die Farbe kennzeichnet den Auftrag auf Board und Karte).
2. **Stopps (Einsätze) hinzufügen** – drei Wege:
   - **Einsatz-Auswahl** («Stopp hinzufügen»): bestehende Einsätze auswählen. Das Fenster öffnet auf der **Karte** – ein Klick auf einen Marker wählt den Einsatz aus; **Liste** zeigt sie zum Ankreuzen, dazu die Einsätze ohne Koordinaten, die auf der Karte fehlen. Hat der Auftrag schon einen Stopp mit Koordinaten, steht über der Liste «Nächste zuerst · Luftlinie ab …»: zuerst die Einsätze, die dem letzten solchen Stopp am nächsten liegen, jeder mit seiner Distanz («≈ 400 m»); dann die Einsätze ohne Koordinaten; zuletzt, angekreuzt, die Stopps, die der Auftrag schon hat – die beiden letzten Gruppen ohne Distanz.
   - **Karte** (`/map` → Auftrags-Editor): auf einen Einsatz-Marker oder eine freie Stelle klicken.
   - **Drag & Drop**: eine Einsatzkarte direkt auf den Auftrag ziehen.

Ein Einsatz, der bereits in einem anderen Auftrag liegt, wird beim Hinzufügen **verschoben** (ein Einsatz gehört zu höchstens einem Auftrag).

### Standard-Aufträge

Aufträge, die bei jeder Lage vorkommen, muss niemand jedes Mal neu tippen. Unter **Einstellungen → Standard-Aufträge** legst du Vorlagen an – Name, Farbe, eine feste Notiz und die Fahrzeuge und das Material, die der Auftrag üblicherweise mitbringt. Typische Beispiele: «Sturmholz», «Absperren», «TLF-Backup».

Der Schalter pro Vorlage entscheidet, was damit passiert:

- **Bei jeder Lage** – der Auftrag wird bei jedem neuen Ereignis automatisch angelegt, leer und bereit für Stopps.
- **Nur auf Abruf** – die Vorlage steht oben in der Aufträge-Leiste als Knopf; ein Klick legt den Auftrag an.

Zwei Dinge, die bewusst so sind: Ein hinterlegtes Fahrzeug wird **auch dann zugewiesen, wenn es schon anderswo im Einsatz ist** – die Konfliktwarnung auf dem Board soll genau das sichtbar machen. Und eine Vorlage enthält **kein Personal**: wer im Trupp ist, entscheidet sich pro Lage danach, wer da ist.

Ein aus einer Vorlage entstandener Auftrag ist danach ein ganz normaler Auftrag – die Vorlage später zu ändern oder zu löschen wirkt **nicht** in laufende Lagen zurück.

### Ressourcen des Auftrags

Das Grundmodell: **Ein Auftrag umfasst mehrere Stopps, die derselbe Trupp nacheinander abarbeitet** – wir leiten diesen einen Trupp nur von Stopp zu Stopp.

Daraus folgt:

- Ein Auftrag **besitzt seine Ressourcen selbst**: Fahrzeuge, AdF und Material weist du **dem Auftrag** zu, und sie gelten **für alle Stopps gemeinsam** – der Trupp fährt sie ja der Reihe nach ab. Die einzelnen Stopps erhalten **keine eigenen Ressourcen**; nur die Reko gehört zum einzelnen Stopp. Material auf einem Auftrag gilt überall als **gebunden** – in der Materialleiste, ihrem Zähler und auf der Status-Wand –, wie die AdF.
- Ein Einsatz ist **ganz im Auftrag oder gar nicht** – es gibt kein «halb drin». Zusätzliche Ressourcen nur für einen einzelnen Stopp (halb-im-Auftrag) werden **nicht** unterstützt. Braucht ein Schadenplatz einen eigenen Trupp mit eigenen Ressourcen, bleibt er ein eigenständiger Einsatz oder kommt in einen eigenen Auftrag.
- Ist der **letzte offene Stopp abgeschlossen**, gibt KP Rück die **Fahrzeuge und AdF** des Auftrags automatisch frei. Das **Material bleibt zugewiesen**, bis du es zurücknimmst. Öffnest du den Stopp wieder, sind die Fahrzeuge und AdF wieder zugewiesen.

### Auftrag planen & optimieren

- **Auftrags-Editor** (in der Aufträge-Leiste): grosse Karte mit nummerierten Stopps + Auftragslinie neben der geordneten Stopp-Liste. Stopps per Drag & Drop umsortieren oder über das **⋮** am Stopp (**Nach oben**, **Nach unten**, **An den Anfang** – dasselbe in der Aufträge-Leiste), per Kartenklick neue Stopps anhängen. Der **Status eines Stopps** steht ausgeschrieben auf einem Knopf; ein Klick öffnet die Auswahl aller Status und ändert von sich aus nichts.
- **Auftrags-Editor** auf `/map`: dieselbe Planung auf der grossen Vollbild-Karte. Die Leiste rechts zeigt die Reihenfolge als **Zeitleiste**: zuoberst der Start mit seiner Herkunft («Start · Magazin» – Standort aus den Einstellungen oder, wenn keiner eingerichtet ist, «Ersatzstandort»; nach einer Optimierung der Start, den sie tatsächlich benutzt hat, etwa Fahrzeug-GPS mit Zeit der letzten Meldung), darunter die Stopps mit **denselben Nummern wie ihre Pins auf der Karte**, zuletzt «Stopp hinzufügen». Lange Adressen brechen um, statt abgeschnitten zu werden.
- **Breite der Leiste:** Seitenleisten lassen sich an ihrer Kante breiter oder schmaler ziehen – auch die des Auftrags-Editors. Ein Doppelklick auf die Kante setzt die Standardbreite zurück; die Breite wird pro Gerät gemerkt.
- **Reihenfolge optimieren**: schlägt per Nächster-Nachbar-Heuristik **nach Luftlinie** eine kurze Reihenfolge ab einem Startpunkt vor (**Magazin**, **Fahrzeug-GPS** oder **erster Stopp**) – das Menü nennt vorher bei jedem Startpunkt, woher er kommt und wie alt er ist. Der Vorschlag gilt sofort; **Rückgängig** in der Meldung stellt die alte Reihenfolge wieder her, solange niemand den Auftrag inzwischen geändert hat. Es braucht mindestens zwei Stopps mit Koordinaten. Eine Planungshilfe, keine Strassenroute.

### Funkdurchsage für einen Auftrag

Ein Auftrag wird **einmal vergeben, nicht bei jedem Stopp neu**. Die App erkennt selbst, welcher Fall vorliegt – es gibt keinen zusätzlichen Knopf, der Disponiert-Dialog bleibt der Auslöser, nur der Text unterscheidet sich:

- **Der erste Stopp, der auf «Disponiert» geht, ist die Auftragsvergabe.** Die Durchsage nennt den ganzen Auftrag: Mannschaft, Fahrzeuge und Material zuerst, danach die nummerierte Liste aller Stopps.
- **Jeder weitere Stopp ist eine Fortsetzung** und wird nur noch kurz angesagt: «Auftrag ‹Sturmholz Oberwil› weiter mit Stopp 3: Mühlemattstrasse 12.» Die Mannschaft wird nicht ein zweites Mal vorgelesen.
- **Bekommt der Auftrag zwischendurch Mannschaft, ein Fahrzeug oder Material dazu**, gibt es wieder die volle Durchsage – wer neu dabei ist, hat den Auftrag noch nie gehört.

**Erledigte Stopps fallen aus der Liste, behalten aber ihre Nummer.** Ist Stopp 1 abgearbeitet, heisst es «2 Stopps: 2. …, 3. …». So meint «Stopp 3» über die ganze Lebensdauer des Auftrags dieselbe Adresse.

**Besonderes** (Reko-Gefahren, Nachbarhilfe) steht gesammelt am Schluss, jeweils mit der Adresse dazu – nicht verstreut zwischen den Stopps.

**Durchsage wiederholen:** Funkverkehr geht verloren. In der Aufträge-Leiste hat jeder Auftrag den Knopf **Durchsage wiederholen** (im aufgeklappten Auftrag neben «Auftrags-Editor», ausserdem im ⋮-Menü und per Rechtsklick). Er zeigt die zuletzt gemachte Durchsage im selben Wortlaut noch einmal an – ohne einen Stopp-Dialog wieder aufmachen zu müssen und ohne sie neu zu zählen.

### Auf der Karte anzeigen

Der Schalter **«Aufträge»** in den «Ebenen» auf `/map` zeichnet alle Aufträge als farbige Linien mit nummerierten Stopps. Dabei wird die Marker-Einfärbung automatisch auf **Färben nach: Auftrag** umgestellt, sodass jeder Einsatz die Farbe seines Auftrags trägt (Einsätze ohne Auftrag = «Kein Auftrag»).

---

## Ressourcen zuweisen

**Drag & Drop:** Person/Material aus Seitenleiste auf Einsatzkarte ziehen.

**Fahrzeuge:** Einsatz auswählen, dann die Zahlentaste des Fahrzeugs (`1-9`). Die Zahl ist seine «Reihenfolge (Tastaturkürzel)» unter Einstellungen → Fahrzeuge; ein Fahrzeug ab Reihenfolge 10 hat keine Taste.

**Per Dialog:** Auf [+] Button bei Ressourcen-Kategorie klicken, Ressource auswählen.

Die Punkte zeigen, ob eine Ressource frei ist:

- **Grüner Punkt:** verfügbar und zuweisbar
- **Leerer Ring:** gebunden – auf einem Einsatz, einem Auftrag, als Reko oder in einer Funktion
- **Hellgrauer Punkt:** nicht verfügbar

**Orange** heisst Priorität Mittel. **Gelb** ist kein Zustand, sondern ein Hinweis – «schau hin»: Am Warten, zu lange offen, doppelt zugewiesen.

**Rückgängig nach dem Freigeben.** Gibst du eine Person, ein Fahrzeug, Material, einen Auftrags-Stopp oder eine Ressource eines Auftrags frei, erscheint «… freigegeben · Rückgängig». Rückgängig weist sie auf dem normalen Weg wieder zu, mit denselben Rückfragen. Hat sie inzwischen jemand anderswo zugewiesen, bleibt diese Zuweisung, und die Meldung sagt, wo.

**Auf dem Touchscreen** öffnet ein Tipp auf einen Personen-Chip ein kleines Menü: «Details öffnen», wo es passt «Als Einsatzleiter markieren», und abgesetzt das rote «Vom Einsatz freigeben». Mit der Maus ändert sich bei Personen nichts. Ein Tipp auf einen Fahrzeug-Chip öffnet ein Menü mit «Details öffnen», «Fahrer ändern …», «Fahrzeug bleibt vor Ort» und «Fahrzeug freigeben»; mit der Maus öffnest du es per Rechtsklick auf den Chip.

### Spezialrollen (Klick oder Rechtsklick auf Person)

| Rolle | Bedeutung |
|-------|-----------|
| **Fahrer** | AdF, der ein bestimmtes Fahrzeug fährt. Ermöglicht Shuttle-Betrieb ohne ständigen Fahrerwechsel. |
| **Reko** | AdF, der den Einsatzort rekognosziert und beurteilt, ob weitere Kräfte nötig sind – bevor das ganze Team ausrückt. |
| **Magazin** | Feldweibel im Magazin. Koordiniert Rücknahme, Reinigung und Retablierung des Materials. |

Erneuter Rechtsklick entfernt die Zuweisung.

**Klick auf eine Person in der Personen-Leiste** öffnet eine Checkliste: oben angehakt, was die Person hält (Einsätze, Aufträge, Funktionen), darunter der Rest. Häkchen setzen = zuweisen, Häkchen weg = beenden (fragt nach) bzw. vom Einsatz freigeben. Das Entfernen einer Einsatzzuweisung kannst du über «Rückgängig» zurücknehmen. Ein Klick auf einen Einsatz öffnet ihn, «Fahrer ›» wählt das Fahrzeug. Das gilt auch, wenn die Person nur auf einem Einsatz ist. Unten siehst du, seit wann die Person anwesend ist, daneben **«Auschecken»** und darunter die geplanten Zeiten «ab» und «bis». Hat sie noch Zuweisungen (auch Funktionen), fragt «Auschecken» nach; die Zuweisung bleibt. Der Rechtsklick auf eine Person öffnet die Funktionen (Fahrer, Reko, Magazin …).

**Fahrer: kehrt zurück oder bleibt vor Ort?** Bei jedem zugewiesenen Fahrzeug schaltest du mit einem Klick auf das Fahrer-Badge um, ob der Fahrer nach dem Transport von AdF oder Material **zurückkehrt** oder **vor Ort bleibt**. Standard ist **«kehrt zurück»** – bei diesen Einsätzen sollen unsere Fahrzeuge nur pendeln, statt am Einsatzort gebunden zu bleiben. Das Badge ist eine Angabe, kein Automatismus: es steht so in der Funkdurchsage, auf dem Einsatzzettel und in der WhatsApp- und Divera-Nachricht, und beim Beenden fragt KP Rück nach, wenn kein Fahrzeug vor Ort bleibt («Kein Fahrzeug vor Ort»). Freigeben musst du das Fahrzeug selbst.

### Sicherheitsabfragen – das Auffangnetz

In den folgenden Situationen blendet das System automatisch eine Rückfrage ein. Hinweise und Warnungen helfen, in hektischen Momenten Fehler zu vermeiden. Sie sind als **Fallback** gedacht: der normale Ablauf funktioniert auch ohne sie – vergisst du etwas, weist dich die Abfrage oft noch darauf hin. Der empfohlene (sichere) Knopf ist jeweils hervorgehoben.

| Situation | Abfrage |
|-----------|---------|
| **Fahrzeug ohne Fahrer zuweisen** | Direkt beim Zuweisen erscheint die Fahrer-Auswahl – auch bei einem Auftrag. Eine Person antippen setzt das Häkchen, «Übernehmen» macht sie zum Fahrer; der bisherige Fahrer steht mit «aktuell» da, und wer ihn abwählt, bekommt «Ohne Fahrer». «Abbrechen» lässt das Fahrzeug bewusst ohne Fahrer; der Auftrag zeigt dann «Kein Fahrer · Fahrer wählen», und Disponiert-Text, WhatsApp-Text und A4-Druck sagen «ohne Fahrer». |
| **Schon gebunden** (Doppelbelegung) | Eine Person, ein Fahrzeug oder ein Gerät ist nur einmal vorhanden und «Jetzt» nur auf einer Karte – beim erneuten Zuweisen eine Karte von Hand wählen: **Jetzt verschieben** (`V`, von der anderen Karte entfernen; ein Fahrzeug von einem einzigen Einsatz nimmt seinen Fahrer mit, die übrige Mannschaft bleibt) oder **Danach vormerken** (`D`, bleibt, wo es ist; die neue Karte zeigt es gestrichelt unter «Danach», und sobald es frei ist, erscheint dort «Zuweisen»). Enter und Esc ändern nichts. |
| **In die Reko-Spalte ohne Reko-Person** | Wird ein Einsatz nach «Reko» verschoben, ohne dass eine Reko-Person zugewiesen ist, öffnet sich gleich die Reko-Auswahl «Reko zuweisen»: eine Person wählen und **Zuweisen** – die Karte bleibt in «Reko», die Person erhält das Reko-Formular. Die gestrichelte Zeile «Ohne Reko-Person verschieben» lässt die Karte ohne Zuweisung dort; «Abbrechen» oder `Esc` stellt sie zurück. |
| **Nach «Reko abgeschlossen» ohne Reko-Bericht** | Die Karte wartet, und das Reko-Formular «Reko-Bericht · …» öffnet sich; jedes Feld wird sofort gespeichert. Eingereicht wird der Bericht mit der Antwort auf «Einsatz relevant?» – erst dann geht **Reko abschliessen**, das die Karte nach «Reko abgeschlossen» schiebt. Solange die Frage offen ist, schiebt «Ohne Bericht abschliessen» sie ohne Bericht; Erfasstes bleibt Entwurf. «Abbrechen» oder `Esc` lässt die Karte, wo sie war. |
| **Disponieren ohne Ressourcen** | Fehlen beim Verschieben nach «Disponiert» **Personal, Fahrzeuge oder Material** (Fahrzeuge entfallen bei «zu Fuss»), erscheint die Abfrage «Ressourcen fehlen» – fehlt nur eines davon, heisst sie «Mannschaft fehlt», «Fahrzeug fehlt» oder «Material fehlt». Jede Zeile nennt, was schon da ist: die Mannschaft mit dem EL zuerst, jedes Fahrzeug mit seinem Fahrer und «bleibt vor Ort» oder «kehrt zurück» zum Umstellen, das Material mit Namen; «Hinzufügen» öffnet die Zuweisung. Nach dem Zuweisen steht die Abfrage wieder da; fehlt nichts mehr, heisst sie «Alles bereit», und **Disponieren** führt zum Funk-/Alarm-Dialog. Ohne Fahrzeug bietet die Zeile **Zuweisen** und **Zu Fuss** an: «Zu Fuss» markiert den Einsatz «zu Fuss» und gilt als Antwort. Fehlt nur noch Material, führt **Disponieren** ohne Rückfrage weiter. Fehlt Mannschaft oder Fahrzeug, fragt der erste Klick auf **Disponieren** nach: die Zeile wird gelb («Keine Mannschaft – wirklich so ausrücken?» oder «Kein Fahrzeug – wirklich so ausrücken?»), und der Knopf sagt, was er tun wird – «Ohne Mannschaft disponieren», «Ohne Fahrzeug disponieren» oder «Ohne Mannschaft und Fahrzeug disponieren». Erst der zweite Klick (oder `Enter`) disponiert unterbestückt. **Zurück** oder `Esc` nimmt die Rückfrage zurück. |
| **Abgeschlossenen Einsatz als Stopp hinzufügen** | Wird ein bereits abgeschlossener Einsatz an einen Auftrag gehängt – per Stopp-Auswahl, «An Auftrag verteilen» oder Drag & Drop –, fragt das System nach. Es ist **erlaubt** (Wiederaufnahme, zweiter Besuch derselben Adresse), soll aber nicht unbemerkt passieren. |
| **Abschliessen mit zugewiesenem Material** | Wird ein Einsatz abgeschlossen, während noch Material zugewiesen ist, fragt das System «Material vor Ort oder ins Magazin?»: für jedes Gerät **Magazin** (freigeben) oder **Vor Ort** (zugewiesen lassen, weil es dort bleibt). «Bestätigen» geht erst, wenn jedes Gerät eine Antwort hat. |

Personal und Fahrzeuge werden beim Abschliessen automatisch freigegeben; nur Material wird abgefragt, weil es bewusst vor Ort bleiben kann.

---

## Tastaturkürzel

Drück `Cmd/Ctrl+K` für die Befehlspalette – sie listet alle Befehle samt
Tastaturkürzel und ist auch über das Benutzermenü («Befehle & Kürzel»)
erreichbar. Kürzel sind inaktiv, während ein Eingabefeld fokussiert ist.

Auch was eine Karte im Rechtsklick-Menü anbietet, steht dort unter **Ausgewählter Einsatz**:
Reko, Mannschaft, Fahrzeug und Material zuweisen, Ressourcen übertragen, an Auftrag verteilen,
Nachbarhilfe und Am Warten umschalten, Einsatz abschliessen, Einsatzzettel drucken. Dazu die
Ansichten **Alarmeingang**, **Appell** und **Checkliste** – nichts davon braucht die Maus.

### Zuweisen durch Tippen
Auf dem Board versteht die Befehlspalette auch Einsätze, Personen, Fahrzeuge und Material –
nur mit Leerzeichen, ohne Sonderzeichen. Vorne steht der Einsatz: seine Nummer (klein vor der
Adresse auf der Karte) oder seine Adresse (`bachweg 3`, auch nur der Anfang `bachw`) bzw.
Einsatzart; danach folgt alles in beliebiger Reihenfolge:

| Eingabe | Was ↵ macht |
|---------|-------------|
| `14 tlf meier` | TLF und Meier dem Einsatz 14 zuweisen |
| `bachweg 3 tlf meier` | dasselbe, den Einsatz über seine Adresse genannt |
| `14 einsatz`, `14 dispo` | Einsatz 14 nach «Im Einsatz» bzw. «Disponiert / Anfahrt» schieben |
| `14 hoch` | Priorität Hoch |
| `14` | Einsatz 14 öffnen |
| `meier`, `tlf` | zeigen, wo Meier bzw. das TLF gerade ist |

Namen gehen mit Vor- oder Nachname oder beidem, Anfänge reichen (`must` für Muster), Umlaute
sind egal (`muller`, `mueller`), ein Tippfehler wird erkannt – zugewiesen wird ein so gefundener
Name aber erst nach einem Klick auf «meintest du?». Statuswörter verstehen Deutsch und
Französisch. Die Zeile unter der Eingabe zeigt genau, was ↵ tun wird; unbekannte Wörter sind
grau und werden ignoriert. Passt ein Wort auf mehrere (zwei Meier, oder «Hoch» als Name und als
Priorität, zwei Einsätze am Bachweg), stehen sie darunter zur Auswahl – geraten wird nie. Die
Adresse endet dort, wo ein Fahrzeug, eine Person oder ein Statuswort beginnt; eine Hausnummer
allein ist nie eine Adresse (`14` bleibt Einsatz 14). Ohne Nummer vorne bleibt ↵ bei
den gewohnten Befehlen («neu» ist weiterhin «Neuer Einsatz»). Es gelten dieselben Rückfragen wie beim Ziehen
(Doppelbelegung, Fahrer), und die Meldung danach hat **Rückgängig**.

**`⇥` ergänzt** das angefangene Wort: `14 kell` wird zu `14 Keller Marco`, `grenz` zu `Grenzweg 1`. Passen mehrere, nimmt `⇥` nochmals den nächsten (rechts in der Zeile steht, welcher), `⇧⇥` den vorigen.

Die globalen Kürzel (`G …` und `?`) gelten auf jeder Seite der Bedienoberfläche – Board,
Karte, Ereignisse, Einstellungen, Hilfe, Übung. Sie ruhen,
solange ein Dialog oder ein Menü offen ist, und auf den Wandanzeigen (`/display`) sowie den
Handy-Formularen (Feld, Reko, Check-in) gibt es sie bewusst nicht.

### Global
| Shortcut | Aktion |
|----------|--------|
| `Cmd/Ctrl+K` oder `?` | Befehlspalette öffnen/schliessen |
| `G B` oder `G K` | Board |
| `G M` | Kartenansicht |
| `G E` | Ereignisse |
| `G S` | Einstellungen |
| `G H` | Hilfe |
| `Esc` | Abbrechen / Eingabefeld verlassen / Dialog schliessen |

### Kanban-Board – Aktionen
| Shortcut | Aktion |
|----------|--------|
| `N` | Neuer Einsatz |
| `Ctrl ↵` | Im Dialog «Neuer Einsatz»: erstellen und gleich den nächsten erfassen |
| `A` | Aufträge öffnen/schliessen |
| `S` / `/` | Suche fokussieren |
| `D` | Drucken & Export öffnen/schliessen |
| `T` | Links & QR öffnen/schliessen |
| `O` | Rapporte öffnen/schliessen |
| `R` / `F5` | Aktualisieren |
| `F` | Fahrzeugstatus |
| `J` | Verlauf öffnen/schliessen |
| `E` | Notiz auf die ausgewählte Karte schreiben; ohne Auswahl: neuer Eintrag im Verlauf |
| `1`–`8`, dann `Enter` / `Tab` | In der Notiz-Liste: festen Text anbieten, dann speichern / in die Zeile setzen und ergänzen |
| `⌘Z` / `Ctrl Z` | «Rückgängig» der neuesten Meldung, die noch steht (überall, ausser beim Tippen in einem Feld) |
| `Z` | Kennzahlen (Lage, Reaktionszeiten) öffnen/schliessen |

### Kanban-Board – Einsatz (ausgewählte Karte)
Ausgewählt ist die zuletzt angeklickte Karte – oder die, zu der du mit den Pfeiltasten gegangen
bist. Was etwas ändert, wirkt nur auf die ausgewählte Karte, nie auf die unter der Maus.

| Shortcut | Aktion |
|----------|--------|
| `←` `↑` `↓` `→` | Auswahl zur Nachbarkarte bewegen (eingeklappte und leere Spalten werden übersprungen) |
| `Enter` / `Leertaste` | Details öffnen (die Karte unter der Maus, sonst die ausgewählte) |
| `1-9` | Fahrzeug zuweisen/entfernen (Taste = Reihenfolge des Fahrzeugs) |
| `Shift+1-3` | Priorität: Niedrig / Mittel / Hoch |
| `0` | Zu Fuss umschalten |
| `>` / `.` | Status vorwärts |
| `<` / `,` | Status zurück |
| `Delete` / `Backspace` | Löschen – sofort, «Rückgängig» im Toast holt den Einsatz zurück, später «Einsatz wiederherstellen» im Verlauf |

### Kanban-Board – Ansicht
| Shortcut | Aktion |
|----------|--------|
| `Q` / `[` | Personal-Seitenleiste ein/aus |
| `W` / `]` | Material-Seitenleiste ein/aus |
| `I` / `\` | Seitenpanel ein/aus |
| `K` | Ausgewählten Einsatz auf der Kartenseite öffnen |
| `B` | Meldungen |
| `P` | Personal suchen |
| `M` | Material suchen |

### Auswählen (Mannschaft, Fahrzeuge, Material zuweisen, Fahrer, Reko)
| Shortcut | Aktion |
|----------|--------|
| `↓` | Aus der Suche in die Liste |
| `↑` `↓` `←` `→` | Zur nächsten Kachel (`↑` auf der ersten: zurück in die Suche) |
| `Leertaste` | Kachel an- oder abwählen (in der Suche: ein Leerzeichen) |
| `Enter` | Auswahl abschliessen – die Hauptschaltfläche unten rechts («Übernehmen», «… Änderungen übernehmen», «Fertig», «Schliessen», «Ohne Fahrer» …), auch aus der Suche |
| `1-9` | Im Zuweisen-Dialog: die n-te Kachel der Liste an- oder abwählen, wie ein Klick («Zu Fuss», Modulköpfe und gesperrte Kacheln zählen mit) – ein Fahrzeug gilt sofort (ist es anderswo zugewiesen, fragt der Dialog zuerst), Mannschaft und Material erst mit «… Änderungen übernehmen» |

### Kartenansicht (Lagekarte)
| Shortcut | Aktion |
|----------|--------|
| `L` | Labels (Marker-Beschriftungen) ein/aus |
| `I` | Zuweisungslinien ein/aus |
| `1-9` | Auf das entsprechende Fahrzeug zoomen |
| `Enter` / `Leertaste` | Details des ausgewählten Einsatzes öffnen |
| `Z` | Zoom zurücksetzen / Auswahl aufheben |
| `R` / `F5` | Aktualisieren |
| `S` / `/` | Suche fokussieren |
| Doppelklick | Auf Listen-Karte → Details öffnen |

---

## Übungsmodus & Demo

Ereignisse können als **Übung** markiert werden (Badge «Übung»). Einsätze, Meldungen und Rapporte einer Übung bleiben in der Übung, und «Fahrzeug fällt aus» ändert die Einsatzbereitschaft des echten Fahrzeugs nicht. **Geteilt ist die Fahrzeugposition:** solange eine simulierte Fahrt läuft (höchstens 30 Minuten), zeigen Karte und GPS-Automatik für dieses Fahrzeug die simulierte Position statt seines echten Trackers – auch in einem echten Ereignis. Ein echter Alarm, der aufs Board kommt, stoppt alle simulierten Fahrten.

### Übungs-Steuerung

Ist das ausgewählte Ereignis eine Übung, erscheint **in der Fusszeile des Boards** (neben «Drucken») der Knopf **«Übungs-Steuerung»**; auf dem Handy steht sie unter «Mehr». Er öffnet die Seite `/training`. Wer die Übung leitet, spielt von dort aus **das Feld** – mit dem Handy in der Hand oder am Pult –, und das KP arbeitet am Board wie im Ernstfall.

**Feld-Autopilot.** Der oberste Schalter. Eingeschaltet, meldet er von selbst, was sonst die Trupps melden: «Reko vor Ort», den Reko-Bericht, die Fahrt zum Einsatz, «Einsatz beendet», die Rückfahrt ins Magazin und nach dem Abschluss den Rapport. Zum Einsatz fährt jedes Fahrzeug für sich, auch Ersatz und Verstärkung, die später dazukommen. Wo keine Fahrt simuliert wird (Einsatz ohne Koordinaten, Demo), meldet das Feld nur «Angekommen»; auf «Im Einsatz» schiebt das KP den Einsatz selbst, wie nach der Ankunft per GPS. Bei etwa jedem fünften abgeschlossenen Einsatz bleibt der Rapport aus – die Zeile trägt «Rapport bleibt aus»: ihn nachzufordern gehört zur Übung. Die Rückfahrt gibt es nur mit hinterlegten Magazin-Koordinaten; fehlen sie, steht unter «Vorbereiten»: «Magazin-Koordinaten fehlen – in Einstellungen → GPS hinterlegen.» Reko aufbieten, disponieren und abschliessen bleibt Sache des KP: liegt der nächste Schritt dort, wartet der Autopilot. Er läuft auf dem Server und damit weiter, wenn das Handy der Übungsleitung gesperrt ist.

**Automatik.** Der zweite Schalter: «Generiert laufend neue Einsätze.» Intervall und Höchstzahl stehen unter «Vorbereiten»; ist die Höchstzahl erreicht, stoppt die Automatik und sagt es. Die ersten 30 Minuten nach dem Einschalten sind die **heisse Phase** mit doppeltem Takt (Standardwerte); zusammen mit «Sturm» ist das der vierfache Takt – bei 5 Minuten Intervall ein Alarm alle 75 Sekunden. Ist noch niemand eingecheckt oder läuft das gestaffelte Einchecken noch, steht beim Schalter ein Hinweis: zuerst «Personal einchecken». Auf einem Rechner, der als Spiegel von KP Rück Online eingerichtet ist, und in der Demo laufen Feld-Autopilot und Automatik nicht von selbst.

**Übungstempo.** Die drei Knöpfe darunter: **Ruhig** halbiert das Tempo, **Sturm** verdoppelt es, **Normal** liegt dazwischen. Es gilt für die Wartezeit vor jedem Schritt des Feldes, den Takt der Automatik und die Geschwindigkeit der simulierten Fahrten.

**Pause.** Ab dem ersten Einschalten von Autopilot oder Automatik zählt zuoberst die Übungszeit («Übung läuft · 12:40»), daneben steht **«Pause»**. Pausiert warten Autopilot, Automatik, Fahrten und das gestaffelte Einchecken, und keine Wartezeit läuft ab; **«Weiter»** setzt fort.

**«Als Nächstes».** Die Karte nennt den nächsten Schritt: wo, was und wann («Als Nächstes · in 0:40», danach «fällig»). «Danach» listet die folgenden Schritte, «Vorhin» das, was schon geschah – mit «Du:» vor allem, was von Hand ausgelöst wurde.

| Knopf | Wirkung |
|-------|---------|
| **Jetzt** | Löst den Schritt sofort aus, ohne die Wartezeit – auch bei ausgeschaltetem Autopiloten. So spielst du eine Übung Schritt für Schritt von Hand. Steht auf der Karte «Automatik: neuer Alarm», löst «Jetzt» sofort einen Alarm aus, wie «Normal» unter «Störung einspielen» |
| **Halten** | «Der Autopilot lässt diesen Einsatz in Ruhe, bis du ihn wieder loslässt.» Der Einsatz trägt «gehalten» und steht nicht mehr unter «Als Nächstes» und «Danach». Seine Schritte löst du weiter mit «Jetzt» aus, und dort lässt du ihn auch wieder los: unter «Alle Einsätze» auf seine Zeile tippen. Ist das Nächste ein Alarm der Automatik, heisst der Knopf «Automatik aus» und schaltet sie aus |
| **⋯** | Öffnet alle Aktionen für diesen Einsatz – dieselben wie unter «Alle Einsätze» |

**Mitspieler.** Ist jemand aus der Mannschaft eines Einsatzes mit dem Handy auf `/feld` in dieser Übung angemeldet, trägt der Einsatz «Mitspieler»: dieser Trupp meldet selbst, und der Autopilot lässt den Einsatz in Ruhe. Er steht darum nicht unter «Als Nächstes»; «Jetzt» in seinen Aktionen geht trotzdem.

**«Alle Einsätze».** Jeder offene Einsatz und jeder abgeschlossene, dem der Rapport noch fehlt, mit seinem Status und – wenn einer ansteht – dem nächsten Schritt des Feldes. Ein Tipp auf die Zeile öffnet seine Aktionen: den Schalter «Halten», unter «Das Feld meldet» die Schritte mit «Jetzt» (ist das KP am Zug, steht dort – und in der Zeile – was es tun muss und seit wann, etwa «KP: disponieren · wartet 6:20», «KP: abschliessen» nach einer Reko ohne Handlungsbedarf oder «KP: Ersatz disponieren»), unter «Ins Feld» die Störungen für genau diesen Einsatz, und die Fahrzeuge mit ihrer Fahrt. «Einsatz beendet» fragt zuerst «Kommt der Trupp selbst zurück?» – «Fährt selbst», «Abholung nötig» oder «Lage entscheidet».

**«Störung einspielen».** Der grosse Knopf unten (am Pult in der linken Spalte) öffnet, was die Übungsleitung dem KP vorsetzt – zuerst die Alarme, dann die Störungen ins Feld:

| Alarme | Wirkung |
|--------|---------|
| **Normal** | Ein zufälliger Alarm |
| **Kritisch** | Ein zufälliger Alarm mit hoher Priorität |
| **Telefon** | Eine Meldung wie über den Alarm-Link: der Einsatz erhält das **Telefon-Abzeichen**, einen erfundenen Melder (Name + Nummer) und eine kurze Kontext-Notiz. Bewusst nur **unkritische** Lagen (Wasser, Baum, Lift o. ä.) – für einen echten Brand ruft man die offizielle Alarmzentrale, nicht den KP |
| **Welle** | 5 Alarme auf einmal, fast immer normale |
| **Gezielt …** | Ein bestimmtes Szenario an einem bestimmten Ort: Szenario wählen, Adresse suchen oder Pin auf der Karte setzen, dann «Auslösen» |

| Ins Feld | Wirkung |
|----------|---------|
| **Lage verschärft sich** | Lagemeldung vom Feld; die Priorität geht auf Hoch |
| **Fahrzeug fällt aus** | Ein zugewiesenes Fahrzeug fällt in der Übung aus und bleibt auf der Karte stehen, wo es war – das KP muss Ersatz disponieren. Auf der Einsatzkarte und in den Aktionen des Einsatzes steht es als «ausgefallen (Übung)», und in dieser Übung lässt es sich nicht neu zuweisen. Die Einsatzbereitschaft des echten Fahrzeugs bleibt, wie sie ist |
| **Verstärkung anfordern** | Der Trupp fordert Leute oder Material an; was kommt, entscheidet das KP |
| **Abholung nötig** | Der Trupp steht ohne Fahrzeug da und braucht eine Abholung. Wartet eine, heisst die Kachel in den Aktionen des Einsatzes «Abholung disponiert» und hebt die Warnung auf |
| **Meldung vom Feld** | Eine kurze Meldung des Trupps ans KP |
| **Neuer Schadenplatz …** | Ein Trupp meldet in freiem Text einen neuen Schadenplatz – er trifft ein wie eine echte Meldung vom Feld |
| **Rapporte eintreffen lassen** | Für die ganze Übung, ohne Ziel: von den abgeschlossenen Einsätzen ohne Rapport erhalten 80 % ihren Rapport, abgerundet – fehlt nur einer, kommt keiner. Der Rest fehlt weiter; nachfassen ist Teil der Übung |

Eine Störung trifft den Einsatz, den du über der Liste als Ziel wählst – oder mit «Ziel: zufällig» einen offenen Einsatz, zu dem sie passt. Passt sie nicht zum gewählten Ziel oder zu keinem offenen Einsatz, ist ihre Zeile ausgegraut. «Rapporte eintreffen lassen» hat kein Ziel. Jeder Alarm und jede Störung bestätigt mit einer kurzen Meldung (Toast), was ausgelöst wurde.

**«Vorbereiten».** Für den Start: «Personal einchecken» (eine Anzahl zufälliger Personen, sofort oder über 5, 10 oder 15 Minuten gestaffelt) und für die Automatik Intervall und Höchstzahl. Sobald Autopilot oder Automatik laufen, klappt der Block zu – ausser du hast ihn von Hand auf- oder zugeklappt: dann bleibt er so.

**Eine Übung aufs Mal.** Pro Installation gibt es eine Übungs-Steuerung. Wer in einer zweiten Übung den Feld-Autopiloten oder das Tempo stellt, die Automatik einschaltet, einen Schritt des Feldes mit «Jetzt» auslöst oder einen Einsatz hält, holt sie dorthin – in der ersten läuft der Autopilot dann nicht mehr. Alarme und Störungen holen sie nicht. Die Automatik speist die Übung, in der sie zuletzt eingeschaltet wurde; solange sie läuft, steht in jeder anderen bei ihrem Schalter «Läuft gerade für eine andere Übung. Einschalten holt sie in diese Übung.»

**Auf dem Handy** hat der Knopf «Neuer Einsatz» unter der Einsatzliste in einer Übung einen Pfeil ▴ neben sich (für Editoren und Admins): «Normal», «Kritisch» und «Telefon» lösen dort sofort einen Alarm aus, und «Übungs-Steuerung öffnen» führt auf diese Seite.

### Demo-Sandbox

Im öffentlichen Demo-Modus erhält jeder Editor-Login (`demo-editor`) eine **persönliche Übungslage** (eigene «Demo-Lage»), damit sich gleichzeitige Demo-Besucher nicht dasselbe Board teilen. Das Demo-Banner kennzeichnet eine solche Sandbox und zeigt die verbleibende Zeit bis zum Reset.

Die Übungs-Steuerung hat dort jeder Besucher für sich, und gespielt wird von Hand: die Schritte löst du mit «Jetzt» aus, die Alarme über «Störung einspielen». Feld-Autopilot und Automatik laufen in der Demo nicht von selbst, und simulierte Fahrten sind gesperrt.

---

## Online vs. Offline

### KP Rück Online (übers Internet)
- QR-Code Check-in und Reko funktionieren
- Automatische Synchronisation aller Geräte
- Mobile Zugriffe von überall

### Viewer-Link (Nur-Lesen)

Für Personen ohne Login: Fusszeile → «Links & QR» → **Wandanzeige** – ein Link mit 24 h Gültigkeit. Er öffnet die Übersicht `/display`, von dort Board, Karte, Status und Bereitschaft, ohne Bearbeitungsmöglichkeit – dieselbe Einsatzkarte wie der Kommandoposten. Aktualisiert automatisch alle 5 Sekunden.

**Der Link zeigt neu auch das Reko-Ergebnis**: relevant ja/nein, Gefahren, Aufwandschätzung, Kurzbericht **und die Fotos vom Schadenplatz**. Vorher stand dort nur, *dass* eine Reko stattgefunden hat – was den Link für die Gemeinde oder eine Nachbarwehr wenig wert machte.

> **Wer den Link hat, sieht das.** Bewusst **nicht** enthalten: das Feld «Weitere Bemerkungen» (freier Text, in dem regelmässig Anwohner namentlich vorkommen), **wer** den Bericht erfasst hat, und die Fotos eines noch nicht übermittelten Entwurfs. Fotos aus dem Schadenplatz-Rapport bleiben ebenfalls hinter der Anmeldung. Der Link gilt für **ein** Ereignis: ein weitergegebener Link öffnet nichts aus einem anderen. Entsprechend überlegt weitergeben.

### Alarm-Link (Telefon / Laufkundschaft)

Für Personen, die einen Alarm **erfassen** sollen, ohne Login und ohne Kenntnis des restlichen Systems – z. B. jemand am Telefon oder am Schalter (Laufkundschaft).

**Erstellen:** Fusszeile → «Links & QR» → **Alarm erfassen** – ein Link bzw. QR-Code, der pro Ereignis **30 Tage** gültig ist. Einmal generieren, beim Telefon-Arbeitsplatz aufhängen oder als Lesezeichen speichern.

**Benutzen:** Wer den Link öffnet, sieht ein schlankes, mobil-optimiertes Formular und kann damit beliebig viele Alarme erfassen – kein Login nötig. Reihenfolge der Felder: zuerst der **Standort** (mit Adresssuche), dann die **Meldung** (was gemeldet wurde – die Adresse steht ja schon oben, also nicht doppelt eingeben), die **Priorität** als drei Schnellauswahl-Tasten (Niedrig / Mittel / Hoch), Einsatzart, weitere Hinweise und Melder/Anrufer.

**Auf dem Board:** So erfasste Alarme landen in der Spalte «Eingegangen» und tragen ein **«Telefon»-Abzeichen** – damit die Einsatzleitung erkennt, dass die Meldung von einer ungeprüften Quelle stammt, und sie prüfen kann. Adresse und Standort werden direkt mitgeschickt.

> Der Link erlaubt nur das **Anlegen** von Alarmen (kein Lesen/Bearbeiten) und ist durch ein striktes Anfragelimit geschützt. Da er 30 Tage gültig ist: nur an vertrauenswürdige Stellen weitergeben.

### KP Rück Offline (im Magazin, ohne Internet)
- Vollständiges Kanban-Board verfügbar
- QR-Codes funktionieren nur im lokalen Netzwerk
- Rückfall bei Internetausfall. Ist der Rechner als Spiegel von KP Rück Online eingerichtet, hält er jedes Ereignis bereit; ihr übernehmt es dort mit einem Knopf – siehe [KP Rück Offline: das Band über der Seite](#kp-rück-offline-das-band-über-der-seite)
- Wenn möglich via mobilem Hotspot
- Ansonsten Kommunikation nur via Funk und alles manuell in einem anderen Tab eintragen (Check-in, Reko)

### Verbindungsstatus (Benutzermenü)

Im Benutzermenü (oben rechts) zeigt der Bereich «Verbindung» den Status aller Systeme:

| System | Bedeutung |
|--------|-----------|
| **Server** | Verbindung zu KP Rück |
| **Laufende Aktualisierung** | Änderungen der anderen erscheinen sofort (sonst alle paar Sekunden) |
| **Drucker** | Thermodrucker-Status: Deaktiviert / Bereit / Fehler |

**Offline.** Ist KP Rück nicht erreichbar, steht oben rechts auf dem Board statt der Uhr «Offline · Stand 01:27» – so alt ist, was du siehst. Ein Klick darauf zeigt die Einzelheiten.

**Neue Version verfügbar.** Läuft auf dem Server eine neuere Version als die offene Seite, erscheint leise «Neue Version verfügbar · Neu laden» – neu laden, sobald es passt. Wandanzeigen laden sich selbst neu, einmal pro neuer Version. Die Versionsangabe («v‹Version› · ‹Commit› · ‹Datum›») steht im Benutzermenü unter «Abmelden».

---

## Ausfallsicherheit (KP Rück Offline und Papier)

Zwei Rückfälle halten den Board-Stand bereit, bevor man ihn braucht:

- **KP Rück Offline** – ein Rechner im Magazin, der KP Rück Online laufend spiegelt (die
  Standby-Box). Fällt das Internet aus, übernehmt ihr dort das laufende Ereignis und arbeitet
  am Bildschirm weiter. Es gibt ihn nur, wo er eingerichtet wurde (`docs/STANDBY.md`). Was
  sein Band sagt und wann ihr was drückt, steht unter
  [KP Rück Offline: das Band über der Seite](#kp-rück-offline-das-band-über-der-seite).
- **Papier** – die zwei Schalter unten. Der Thermodruck braucht einen eingerichteten
  [Thermodrucker](#thermodrucker), der Lageblatt-Download keinen Drucker. Ihr Papier bleibt,
  wenn kein Bildschirm mehr läuft.

Die zwei Schalter halten den aktuellen Board-Stand ausserhalb des Systems bereit – an zwei
Orten, weil der eine für die ganze Station gilt und der andere nur für den Rechner, an dem
du sitzt: der Thermodruck unter Einstellungen → Betrieb → **Ausfallsicherheit**, der
Lageblatt-Download unter Einstellungen → **Dieses Gerät**.

| Schalter | Was er tut | Reichweite |
|----------|------------|------------|
| **Board automatisch drucken (Thermo)** | Legt in einem festen Takt einen Board-Schnappschuss auf den Thermodrucker – nur, wenn sich seit dem letzten Ausdruck etwas geändert hat | Ganze Station |
| **Lageblatt Auto-Download** | Legt in einem festen Takt ein A4-Lageblatt (PDF) in den Download-Ordner; bleibt auch ohne Netz lesbar und druckbar | Nur dieses Gerät |

**Beides läuft auch in einer Übung.** Ein Papier-Fallback, den niemand üben kann, ist
keiner – darum druckt der automatische Schnappschuss bei Übungs-Ereignissen genauso.
Ein Übungs-Zettel trägt den Kopf **ÜBUNG** und ist damit nicht mit einem echten zu
verwechseln.

### KP Rück Offline: das Band über der Seite

Wo KP Rück Offline eingerichtet ist, steht über jeder Seite ein Band, das sich nicht
wegklicken lässt – auf der Box immer, auf KP Rück Online, solange die Box das offene Ereignis
führt oder daraus noch Konflikte offen sind. Es sagt, **welches der beiden Systeme dieses
Ereignis führt**: dort wird gearbeitet. Auf dem anderen lässt es sich ansehen, auf KP Rück
Online zudem Neues erfassen (siehe unten). Die Führung wird nie übergeben, sondern **übernommen**: wer weiterarbeitet, drückt den Knopf im Band (Editoren und
Admins, auf dem Desktop).

| Band | Wo | Was es heisst |
|------|----|---------------|
| **Spiegel von KP Rück Online** – «Stand 19:30:12 · nur ansehen» (grau) | Box | Die Box zeigt den Stand von KP Rück Online, wenige Sekunden alt. Ändern lässt sich nichts. Steht «keine Verbindung zu KP Rück Online» dabei, ist es der letzte Stand vor dem Ausfall |
| **Offline geführt** – «seit 19:42 · alles an KP Rück Online übertragen · Stand 19:58:10» (gelb) | Box | Die Box führt dieses Ereignis, du arbeitest wie gewohnt. Ohne Verbindung steht dort, wie viele Änderungen warten – sie gehen von selbst raus, sobald KP Rück Online wieder erreichbar ist |
| **Geführt auf KP Rück Offline** – «Neues erfassen geht, Bestehendes ändern nicht» (grau) | KP Rück Online | Die Box führt dieses Ereignis. Neue Einsätze, Einträge im Verlauf und alles vom Feld kommen hier weiter herein; Bestehendes ändert nur die Box |
| **Konflikte** – «bitte entscheiden» (grau) | KP Rück Online | KP Rück Online führt wieder, und aus der Zeit auf der Box sind Konflikte offen |

**Wann du was drückst:**

- **Das Internet im Magazin fällt aus.** Die Geräte öffnen die Adresse der Box im lokalen Netz.
  Das laufende Ereignis öffnen, **«Dieses Ereignis offline übernehmen …»**, bestätigen. Ab jetzt
  führt die Box dieses Ereignis; alle anderen bleiben gespiegelt. Gab es das Ereignis vor dem
  Ausfall noch nicht: Ereignisse → **«Neues Ereignis offline anlegen …»**.
- **Vor dem Übernehmen die Rückfrage lesen.** Sie startet auf «Abbrechen» und sagt, wenn KP Rück
  Online noch erreichbar ist: «Wer dort weiterarbeitet, kann danach nur noch ansehen.»
- **Nach dem Übernehmen wechseln alle im KP sofort auf das System, das führt.** Das andere
  erfährt von der Übernahme erst mit der nächsten Übertragung – bei einem Ausfall also erst,
  wenn das Internet zurück ist –, und sein Band zeigt bis dahin noch die alte Führung. Was dort
  in dieser Zeit noch geändert wird, läuft durch die Zusammenführung unter «Konflikte» weiter
  unten.
- **Die Trupps arbeiten weiter wie bisher.** Ihre Handys bleiben bei KP Rück Online. Was sie
  melden, und Alarme aus der Alarmierung, kommen auf der Box an, sobald das Internet zurück
  ist – bis dahin gilt der Funk.
- **Das Internet ist zurück.** Nichts von Hand nachtragen: die Box überträgt ihre Arbeit von
  selbst, bis das Band «alles an KP Rück Online übertragen» sagt. Wer weiterarbeitet, übernimmt –
  auf der Box bleiben, oder auf KP Rück Online **«Hier übernehmen …»**; die Box wird für dieses
  Ereignis wieder zum Spiegel. Die Rückfrage nennt, wann die Box zuletzt gehört wurde und wie
  viel sie damals noch nicht übertragen hatte.

**Konflikte.** Was nur eines der beiden Systeme geändert hat, kommt ohne Rückfrage zusammen,
Neues von beiden fast immer auch. Haben beide dasselbe Feld geändert, gilt die Fassung des
führenden Systems, und die andere wartet in der Konfliktliste: **«n Konflikte ›»** im Band.
Entschieden wird auf dem führenden System, pro Konflikt mit einer Wahl – diese Fassung oder
die andere, und wenn nur Text betroffen ist, auch **«Beide zusammen – frei bearbeitbar»** –
und «Übernehmen». Ist etwas auf der einen Seite gelöscht und auf der anderen geändert worden,
heisst die Wahl «Gelöscht lassen» oder «Wiederherstellen» bzw. «Behalten (seither geändert)»
oder «Löschen». Haben beide dasselbe erfasst – dieselbe Person eingecheckt, dieselbe Ressource
demselben Einsatz zugewiesen, denselben Rapport geschrieben –, bleibt die Fassung des führenden
Systems, und die andere wird nicht übernommen: der Konflikt heisst «doppelt erfasst» und hat
nur diese eine Wahl, «Übernehmen» bestätigt sie. Was sich nicht zusammenführen lässt – zum
Beispiel haben beide demselben Fahrzeug einen anderen Fahrer gegeben –, bleibt auf jeder
Seite stehen, wie es ist: kein Konflikt in der Liste, sondern, solange die Box führt,
wartende Änderungen in ihrem Band («… Änderungen warten auf KP Rück Online»), bis jemand
eines der beiden ändert. Viewer sehen nur die Zahl der offenen Konflikte.

### Wenn das System ausfällt

Mit KP Rück Offline arbeitet ihr am Bildschirm weiter: das laufende Ereignis auf der Box
übernehmen, wie oben beschrieben. Ohne die Box – oder wenn auch sie ausfällt – führt das Papier:

1. **Nicht neu anfangen.** Der zuletzt gedruckte Board-Schnappschuss ist der Stand –
   ab hier wird auf Papier weitergeführt: neue Einsätze, Zuweisungen und Statuswechsel
   von Hand darauf nachtragen.
2. **Das letzte Lageblatt dazunehmen.** Es liegt im Download-Ordner dieses Geräts und
   braucht kein Netz.
3. **Eine Person führt das Papier**, so wie sonst eine Person das Board führt. Zwei
   parallele Papierstände sind schlimmer als gar keiner.
4. **Kommt das System zurück**, wird der Papierstand nachgetragen – erst dann gilt
   wieder der Bildschirm.

Deshalb gehören beide Schalter zum Aufstarten des KP (die Setup-Checkliste fragt sie
ab) und nicht in den Moment, in dem der Bildschirm schwarz ist.

---

## Lokale Installation

Für den Einsatz ohne Internetverbindung kann KP Rück lokal auf einem Kommandoposten-Rechner betrieben werden.

### Voraussetzungen
- Docker installiert
- Die Aufstellung eingerichtet (`.env` vorhanden)

### Erstes Mal einrichten
```bash
just init       # Legt die .env an und führt durch die Einrichtung
```

### Starten und stoppen
```bash
just up         # Startet die Anlage
just down       # Stoppt die Anlage (die Daten bleiben)
just doctor     # Prüft, ob alles läuft – Datenbank, Drucker, Kacheln, Backup
```

Die lokale Instanz läuft auf dem Rechner, der den Server betreibt: `http://<dieser-rechner>:8080` – oder unter eurer eigenen Adresse, falls eine eingerichtet ist.

> **Die `dev-`Rezepte sind nicht für den Betrieb.** `just dev`, `just dev-stop` und
> `just dev-clean` gehören zur Entwicklung und wirken nur auf den Entwicklungs-Stack;
> `just dev-clean` **löscht dessen Datenbank und Kartenkacheln**. Am Kommandoposten gelten die
> vier Verben oben.

---

## Thermodrucker

Druckt Einsatzzettel und Board-Ausdrucke auf einem **80 mm** ESC/POS Thermodrucker (z. B. Epson TM-T20III oder kompatibel). Die Formatierung ist fix auf 80 mm ausgelegt – 48 Zeichen pro Zeile in Schrift A; auf einem 58-mm-Gerät bricht jede Zeile um.

### Aufbau

Ein **Print-Agent** läuft auf einem Raspberry Pi im Kommandoposten-Netzwerk. Er fragt das Backend regelmässig nach neuen Druckaufträgen ab und sendet diese über das lokale Netzwerk an den Drucker. Keine Portfreigaben nötig – nur ausgehende Verbindungen.

### Einrichtung
1. Drucker per Ethernet ans lokale Netzwerk anschliessen
2. Raspberry Pi einrichten (siehe `docs/PRINT_AGENT.md` im Repository)
3. Einstellungen → Drucker → IP-Adresse und Port konfigurieren, Drucker aktivieren

> **Hinweis (Betrieb):** Die Print-Agent-Endpunkte lassen sich mit einem geteilten Token absichern (`PRINT_AGENT_TOKEN`). Wird er auf dem Server gesetzt, muss derselbe Wert auch in der systemd-Unit des Pi hinterlegt werden – sonst erhält der Agent 401-Fehler. Ohne Token sind die Endpunkte offen (nur für reine LAN-Installationen gedacht); in der Produktion wird dann eine Warnung geloggt.

### Druckaufträge

| Auftrag | Auslöser | Inhalt |
|---------|----------|--------|
| **Einsatzzettel** | Automatisch beim Wechsel auf **«Disponiert / Anfahrt»** – einmal pro Einsatz –, oder jederzeit von Hand über Rechtsklick → «Einsatzzettel drucken» | Adresse, Typ, Priorität, Beschreibung, Fahrzeuge, Personal, Material |
| **Board-Ausdruck** | Footer → «Drucken» (oder Taste `D`) → Spalte **Thermodruck** → Optionen wählen → «Drucken» | Ereignis-Übersicht, Einsätze mit Details, Fahrzeugstatus, Personal-Liste |
| **QR-Code-Zettel** | Fusszeile → «Links & QR» (Check-in, Feld, Alarm, Wandanzeige) → Drucker-Symbol | Titel, Kurzbeschreibung und scannbarer QR-Code des Links – zum Verteilen auf Papier |

### QR-Code-Zettel

Jede Zeile im Sheet «Links & QR» (Check-in, Feld, Alarm erfassen, Wandanzeige) hat neben «Kopieren» und «Öffnen» ein Drucker-Symbol (nur sichtbar, wenn der Drucker aktiviert ist). Der Feld-Zettel trägt zusätzlich den Feld-Code und das Ablaufdatum des Links. Damit wird ein kompakter Zettel mit dem QR-Code und einer kurzen Beschreibung gedruckt – praktisch, um jemandem den passenden Link in die Hand zu drücken, ohne ein Gerät teilen zu müssen.

### Optionen für den Board-Ausdruck

Die Spalte **Thermodruck** im Drucken-Slide-up hat dazu drei Schalter:

- **Abgeschlossene Einsätze** – auch archivierte Einsätze einbeziehen (Standard: aus)
- **Fahrzeug-Status** – Verfügbarkeit aller Fahrzeuge anzeigen (Standard: ein)
- **Personal-Übersicht** – Liste aller anwesenden Personen mit Zuweisungsstatus (Standard: ein)

### Polling-Verhalten

Um unnötige Abfragen zu vermeiden, verwendet der Agent **adaptives Polling**:

- **Ruhezustand**: Abfrage alle **60 Sekunden**
- **Nach einem Druckauftrag**: Wechsel auf **5 Sekunden** für **15 Minuten**, danach zurück auf 60s

So werden im Normalbetrieb nur ca. 60 Anfragen pro Stunde gesendet, während bei aktiven Einsätzen weitere Druckaufträge fast sofort verarbeitet werden.

---

## Technische Angaben

### Chips in der Kopfleiste
Mit beiden Seitenleisten passen auf 1920 px fünf Spalten ganz ins Bild. Ein Chip erscheint nur für eine Spalte, die ganz verdeckt ist oder von der nur noch ein schmaler Streifen (unter rund 96 px) zu sehen ist. Sobald mehr davon zu sehen ist, verschwindet der Chip. Keine Spalte wird für die Chips schmaler; passt alles (Seitenleisten zu, breiterer Bildschirm), gibt es keine.

Ist die Kopfleiste knapp, geht es in dieser Reihenfolge:

1. Der Chip zeigt einen kurzen Spaltennamen («Disponiert» statt «Disponiert / Anfahrt»), und das Suchfeld wird schmaler. Klickst du hinein, wird es wieder breit und liegt so lange über den Chips.
2. Der Name fällt weg, Zahl und Hoch-Zeichen bleiben. Der volle Name steht im Tooltip.
3. Ein Chip pro Seite fasst alles zusammen – «4 Spalten · 11 · 2 Hoch ›»; ein Klick schiebt das Board um eine Bildschirmbreite weiter. Für diesen Chip macht das Suchfeld Platz, nötigenfalls auch der Ereignisname. Auf ihn lässt sich keine Karte ziehen, er steht ja für mehrere Spalten.

### Bildschirmbreiten
Das Seitenpanel mit den Details gibt es ab 1536 px Breite. Darunter öffnen sich die Details in einem Fenster.
