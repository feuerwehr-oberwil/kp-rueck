# Ausfall-SOP – Papier-Fallback für KP Rück

**Eine Seite. Ausgedruckt im KP aufbewahren – zusammen mit dem Magnetboard/Formularvorrat.**

## Grundsatz

KP Rück ist das **primäre** Führungsmittel. Fällt es aus, gilt: **das zuletzt
gedruckte oder heruntergeladene Lageblatt wird zum Board.** Ab diesem Moment ist
Papier führend, bis der Wiederanlauf ausgerufen wird.

## Vorbereitung (einmalig bzw. bei Ereignisstart)

- [ ] Thermodrucker aktiv **und** *Board automatisch drucken (Thermo)* unter
      Einstellungen → Betrieb → Ausfallsicherheit eingeschaltet (Standard: alle 15 Min,
      nur bei Änderungen)
- [ ] Alternativ/zusätzlich am Führungs-Gerät: *Lageblatt Auto-Download* unter
      Einstellungen → **Dieses Gerät** aktivieren (lädt alle 15 Min ein aktuelles
      A4-Lageblatt in den Download-Ordner dieses Rechners; gilt nur für dieses Gerät)
- [ ] Physischer Fallback bereit: Magnetboard **oder** leere Führungsformulare
      (Elementarschaden FWI BL/BS) + Stifte + Klemmbrett im KP
- [ ] Das Lageblatt aus KP Rück hat dieselben Spalten wie das kantonale
      Führungsformular – es kann direkt von Hand weitergeführt werden
- [ ] **Eigener Server im Magazin:** USV für die Box (und den Switch/AP) geprüft. Ohne sie
      nimmt ein Stromausfall das Board sofort mit – bei dieser Aufstellung ist die Box der
      einzige Punkt, an dem alles hängt
- [ ] **Eigener Server im Magazin:** Offline-Kacheln installiert (`just tiles-download`),
      sonst ist die Karte beim Internetausfall leer, obwohl das Board weiterläuft

## Auslösung (Trigger)

Das Board gilt als ausgefallen, wenn **eine** der Bedingungen zutrifft:

- Board länger als **2 Minuten** nicht erreichbar oder eingefroren – auch von
  einem zweiten Gerät aus (damit ein defektes Gerät nicht zum Fehlalarm führt)
- Stromausfall der KP-Infrastruktur ohne Notstrom-Weiterbetrieb der Geräte

**Wer:** Jede Bedienperson darf den Fallback ausrufen; die Einsatzleitung bestätigt.

## Übergang auf Papier (Ziel: unter 2 Minuten)

1. Ansage im KP: **«Papier führt.»** (laut und eindeutig)
2. Letztes Lageblatt aufs Klemmbrett / Zeilen aufs Magnetboard übertragen
3. Neue Meldungen auf den **leeren Zeilen** des Lageblatts erfassen:
   Zeit, Wo, Was – danach Reko und Auftrag wie gewohnt nachführen
4. Jede Änderung mit **Uhrzeit und Kürzel** – das Blatt ist nachher die
   einzige Quelle für die Nachführung
5. Funkbetrieb läuft unverändert weiter

## Wiederanlauf

1. Board auf **zwei** Geräten prüfen (lädt, Anmeldung funktioniert, Daten aktuell)
2. **Eine** designierte Person überträgt die Papieränderungen chronologisch
   zurück ins System – alle anderen fassen das Board noch nicht an
3. Ansage: **«Online führt wieder.»**
4. Papierblätter aufbewahren – sie sind Teil der Einsatzdokumentation
   (Beilage zum Einsatztagebuch im Einsatzbericht)

## Was fällt wann aus? (Merkhilfe)

> **Zuerst klären: wo läuft euer Board?** Die Tabelle unterscheidet zwei Aufstellungen, und
> die Antworten sind teils entgegengesetzt. **Eigener Server im Magazin** ist der Weg, den
> `DEPLOYMENT.md` beschreibt und für den die Releases gebaut werden. **Gehostet** (Railway
> o. ä.) ist die Aufstellung, mit der Oberwil angefangen hat.

### A) Eigener Server im Magazin (docker compose)

| Ausfall | Board | Karte | Thermodrucker (Pi, lokal) | Massnahme |
|---|---|---|---|---|
| Internet im Magazin | ✓ (alles läuft lokal) | ✓ **wenn Offline-Kacheln installiert** | ✓ | Weiterarbeiten. Divera, Traccar und Geokodierung fallen aus – Adressen von Hand setzen |
| Server (Box) defekt | ✗ | ✗ | ✗ | **Papier führt.** Das ist der eigentliche Single Point of Failure dieser Aufstellung |
| Einzelnes Gerät defekt | ✓ (anderes Gerät) | ✓ | ✓ | Gerät wechseln, kein Fallback |
| Stromausfall (mit Notstrom) | ✓ solange die Box läuft | ✓ | ✓ | Beobachten, Lageblatt drucken. **USV für die Box?** siehe Vorbereitung |
| Stromausfall (ohne Notstrom) | ✗ | ✗ | ✗ | Papier führt |

### B) Gehostetes Backend (Railway o. ä.)

| Ausfall | Board | Karte | Thermodrucker (Pi, lokal) | Massnahme |
|---|---|---|---|---|
| Internet im Magazin | ✗ (Backend ist ausser Haus) | ✗ | ✗ (erreicht Backend nicht) | Papier führt – darum **vorher** drucken/downloaden |
| Störung beim Anbieter | ✗ | ✗ | ✗ | Papier führt |
| Einzelnes Gerät defekt | ✓ (anderes Gerät) | ✓ | ✓ | Gerät wechseln, kein Fallback |
| Stromausfall (mit Notstrom) | ✓ solange Internet steht | ✓ | ✓ | Beobachten, Lageblatt drucken |

Der Unterschied in der ersten Zeile ist der ganze Punkt: bei A) ist ein Internetausfall ein
Ärgernis, bei B) ist er ein Totalausfall des Boards.

**B) mit Standby-Box im Magazin:** Ein Compose-Stack, der das gehostete Board laufend spiegelt –
Ereignisse, Einsätze, Personal, Fotos (`docs/STANDBY.md`). Fällt das Internet aus, öffnen die
Geräte die LAN-Adresse der Box; dort das laufende Ereignis mit «Dieses Ereignis offline
übernehmen …» übernehmen und weiterführen. Sobald das Internet zurück ist, geht die Arbeit der Box
von selbst an das gehostete Board – nichts von Hand nachtragen; was beide Seiten gleichzeitig
geändert haben, steht in der Konfliktliste. Erst wenn die Box «alles an KP Rück Online übertragen»
zeigt und die Konflikte gelöst sind, übernimmt, wer weiterführt («Hier übernehmen» auf dem gehosteten
Board). Diese Anzeige zählt die Fotos nicht mit, sie folgen danach: Die Box eingeschaltet lassen, bis
die Fotos auf dem gehosteten Board zu sehen sind. Papier braucht es dann nur, falls auch die Box ausfällt.

Der Wert des automatischen Druckens/Downloads liegt darin, dass **im Moment des
Ausfalls** ein höchstens 15 Minuten alter Stand auf Papier bzw. lokal auf dem
Gerät liegt.

---

## Failover-Übung (halbjährlich, ~15 Minuten)

1. Übungsereignis mit 5–10 Einsätzen laufen lassen (Übungssteuerung → Automatik)
2. Ohne Vorwarnung: WLAN am Führungs-Gerät trennen («Ausfall»)
3. Stoppuhr: Team führt gemäss dieser SOP auf Papier weiter – **Ziel < 2 Minuten**
   bis zur ersten auf Papier erfassten Änderung
4. 5 Minuten auf Papier arbeiten (mind. 1 neue Meldung, 1 Statuswechsel, 1 Auftrag)
5. WLAN wieder verbinden, Wiederanlauf gemäss SOP durchspielen
6. Debrief: Was fehlte auf dem Lageblatt? Zeiten notiert? Ansagen klar?
   → Erkenntnisse in diese SOP einarbeiten
