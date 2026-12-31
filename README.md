# homebox-addon

Die Knöpfe **Etiketten**, **Prüfen** und **+ Druckliste** stehen gemeinsam in einer kleinen Leiste unten
rechts. Ist sie im Weg, lässt sie sich am Griff **⠿** verschieben; die Stelle bleibt in diesem Browser
gespeichert. Ein Doppelklick auf den Griff setzt sie zurück.

## Qualitätsprüfung

Der Knopf **Prüfen** listet Artikel mit fehlenden oder widersprüchlichen Tags, typischen KI-Fehlern im
Text, ohne Foto oder Lagerort und mit doppelten Namen. Ein Klick auf das Vorschaubild zeigt alle Fotos gross (blättern mit den Pfeiltasten, schliessen mit Esc).
Jede Karte nennt den Lagerplatz; für die «Ziert …»-Plätze gelten zusätzliche Tag-Regeln. Gleich benannte Artikel stehen direkt untereinander. Die Liste lässt sich nach Fundart und Besitzer filtern; **Alle Artikel** zeigt auch die ohne Funde.
Mit **✎** lassen sich Name und Beschreibung an Ort und Stelle ändern.
Tags lassen sich direkt in der Liste ändern: fehlende per Klick ergänzen, vorhandene mit **×**
entfernen. Die `XXX_`-Marker haben eigene Knöpfe. Das wird sofort gespeichert. Ein Besitzer ersetzt dabei `BesitzerXXX_…`.
**ß → ss** ersetzt nach Rückfrage das «ß» in
Name und Beschreibung; mehr ändert die Prüfung nicht. Der Haken **Besitzer-Warnungen** blendet fehlende und noch zu
klärende Besitzer aus.

**Auf dem Server:** Sie wird mit den Etiketten eingebunden (siehe unten), der Knopf **Prüfen** steht
in der Leiste. Erstmals nach `git -C addon pull` zusätzlich `docker compose restart homebox-addon`, weil
sich `deploy/nginx.conf` geändert hat. Die lokale Entwicklungsversion hat Vorrang vor der vom Server.

**Regeln ändern:** [`src/qs-regeln.js`](src/qs-regeln.js).

**Regeln ausprobieren:** in Homebox die Sammlung exportieren, die ZIP-Datei nach `tmp/` entpacken
(wird nicht eingecheckt), dann:

```
npm run qs -- tmp/backupdata            # alle Funde mit Zusammenfassung
npm run qs -- tmp/backupdata bügel      # nur Funde mit diesem Wort, samt Beschreibung
```

**Im Browser mit den echten Daten** (LibreWolf, Firefox, Chrome):

1. `npm run dev` starten und laufen lassen.
2. http://127.0.0.1:8377/qs-lokal.user.js öffnen und in Tampermonkey installieren.

Danach: Datei speichern, Homebox neu laden.

## SAMLA-Etiketten

Userscript für [Homebox](https://github.com/sysadminsmedia/homebox), das zwei Arten von Etiketten und eine
Bildübersicht je Lagerplatz druckt:

- **Boxen:** grosse Boxnummer, Name, Lagerpfad, Beschreibung, Fotos und QR-Code.
- **Artikel** (z. B. Kleider): grosses Foto, Name, Tags, Beschreibung und QR-Code auf einem halben A4-Blatt.

### Auf dem Server einbinden (für alle Benutzer)

Ein nginx-Container zwischen Cloudflare-Tunnel und Homebox fügt das Skript in jede Seite ein. Das
Homebox-Image bleibt unverändert, die Benutzer brauchen nichts zu installieren.

1. Im Ordner der `docker-compose.yml` dieses Repository nach `addon` klonen:
   `git clone https://github.com/pafei/homebox-addon.git addon`
2. Aus [`deploy/docker-compose.yml`](deploy/docker-compose.yml) den Dienst `homebox-addon` übernehmen.
3. `docker compose up -d`
4. Im Cloudflare-Tunnel das Ziel von `http://homebox:7745` auf `http://homebox-addon:7745` ändern.
5. Homebox neu laden. Unten rechts erscheint die Leiste mit dem Knopf **Etiketten**.

**Aktualisieren:** `git -C addon pull`, ein Neustart ist nicht nötig. Hat sich `deploy/nginx.conf`
geändert, zusätzlich `docker compose restart homebox-addon`. Der Stand von `main` ist damit der Stand
in der Produktion.

**Welche Version läuft?** Sie steht im Etiketten-Dialog oben neben dem Titel. Stimmt sie nach dem
Neuladen nicht, ein in Tampermonkey installiertes Skript deaktivieren: läuft es, startet das vom Server
nicht zusätzlich.

**Zurück:** Im Tunnel wieder `http://homebox:7745` eintragen.

### Alternative: Tampermonkey (nur der eigene Browser)

1. Tampermonkey im Browser am PC installieren. In Chrome und Edge zusätzlich in den Details der
   Erweiterung **„Nutzerscripts zulassen“** einschalten.
2. In Tampermonkey ein neues Skript anlegen, den Inhalt von
   [`src/samla-etiketten.user.js`](src/samla-etiketten.user.js) einfügen und speichern.
3. Homebox neu laden. Unten rechts erscheint die Leiste mit dem Knopf **Etiketten**.

Das Skript nutzt die bestehende Anmeldung bei Homebox und Cloudflare Access. Ein API-Schlüssel ist
nicht nötig.

Das Skript läuft auf `https://homebox.partnerstudio.ch`. Für eine andere Adresse beim Skript unter
**Einstellungen → Benutzer-Matches** zusätzlich eintragen.

Zum Aktualisieren den Inhalt in Tampermonkey ersetzen.

### Logo

Alle Ausdrucke tragen das Logo von PartnerStudio: die Boxetiketten ab M, die Artikelblätter und jede Seite
der Übersicht den Schriftzug, die niedrigen Etiketten (XS, S) nur die Kamera.

### Boxen

- Boxen sind Lagerplätze mit dem Namen `Box_<Nr>_<Grösse>`, Grösse `XS`, `S`, `M`, `L`, `XL` oder `XXL`.
- Boxen im Dialog ankreuzen oder auf der Seite einer Box **+ Druckliste** wählen.
- Je Box sind zwei gleiche Etiketten voreingestellt, bei S eines für die kurze und eines für die lange Seite.
- Taschen (Lagerplätze in der Box) und deren Inhalt erscheinen nicht.
- Druckliste, Bildauswahl und Masse bleiben im `localStorage` dieses Browsers gespeichert.
- **Testdruck** druckt von jedem Format ein Etikett mit Platzhaltern, Massangabe und 50-mm-Kontrolllinie
  (6 Seiten mit den Standardmassen), zum Anprobieren an den Boxen. Passt ein Mass nicht, unter
  **Masse und Optionen** ändern; die Vorschau folgt sofort.

### Die Etiketten

| Box | Etikett (B × H) | Aufbau |
|---|---|---|
| XS | 148 × 85 mm | Nummer links, daneben Beschriftung, darunter ein Bild |
| S | 180 × 85 mm (kurz), 240 × 85 mm (lang) | wie XS; lang mit dem Bild rechts |
| M | 180 × 210 mm | Kopf, Beschriftung, Bilder |
| L, XXL | 297 × 210 mm (ganzes Blatt) | Kopf, darunter Beschriftung und Bildspalte |
| XL | 270 × 210 mm | wie L |

- **Nummer:** übergross, dazu Name, Lagerpfad und QR-Code.
- **Beschriftung:** die Beschreibung der Box, mit Markdown.
  - `#`, `##`, `###` sind Titel verschiedener Stufen. Ohne jeden Titel wird der erste Absatz zum Titel.
  - Wie in Homebox beginnt ein neuer Absatz erst nach einer Leerzeile.
  - Listen, **fett** und *kursiv* funktionieren; Links erscheinen als Text, Bilder im Text fehlen.
  - Langer Text wird kleiner gesetzt; reicht das nicht, wird er abgeschnitten und der Dialog warnt.
- **Bilder:** ohne Bildunterschrift. Von selbst kommen die Fotos am Lagerplatz, sonst Fotos der Gegenstände.
  - XS und S: ein Bild, bevorzugt ein Querformat. Auf XS und S kurz entfällt es, wenn der Text den Platz braucht.
  - M: ein Querformat oder bis zu drei Hochformate.
  - L, XL und XXL: bis zu zwei Bilder übereinander; ein einzelnes bekommt die ganze Spalte.
- Unter **Bilder wählen** stehen die Fotos am Lagerplatz und jene der Gegenstände, frei kombinierbar. Eine
  eigene Auswahl wird vollständig gedruckt (XS und S ein Bild, M bis drei, L, XL und XXL bis zwei).

### Beim Bearbeiten einer Box

Unter dem Feld **Beschreibung** eines Lagerplatzes `Box_…` steht die Schaltfläche **Vorschau ▾**. Sie öffnet
eine kurze Anleitung und eine Vorschau des Etiketts, die dem Tippen folgt (auch noch nicht gespeicherten Text).

- **ⓘ, blau:** nichts zu beachten; aufgeklappt steht allenfalls, dass die Schrift verkleinert wird.
- **⚠, gelb mit Kurztext:** Text wird abgeschnitten, die ersten Zeilen verschmelzen zum Titel (Leerzeile
  fehlt), oder HTML, Tabellen, Codeblöcke oder Bilder stehen im Text.
- Bei S zeigt die Vorschau das kurze Etikett.

Das Skript liest die Eingabefelder nur. Baut Homebox die Seite einmal anders auf, fehlt einfach der Hinweis.

### Artikel

- Im Reiter **Artikel** suchen und ankreuzen oder auf der Seite eines Artikels **+ Druckliste** wählen.
- Je Blatt zwei Artikel. Das Format ist wählbar: **A5 hoch** (A4 quer) oder **A5 quer** (A4 hoch).
- Gedruckt wird das Hauptfoto. Lange Beschreibungen werden kleiner gesetzt; passt der Text trotzdem
  nicht, warnt der Dialog.
- Halbiert wird entlang der zwei Schnittzeichen in der Blattmitte, Skalierung **100 %**.

### Übersicht eines Lagerplatzes

Der Reiter **Übersicht** druckt alle Bilder eines Lagerplatzes dicht auf A4 hoch, zum Nachschlagen ohne
Bildschirm. Auf der Seite eines Lagerplatzes geöffnet, ist dieser schon gewählt. Die Auswahl zeigt die
Plätze eingerückt; beim Filtern bleiben die übergeordneten Plätze grau sichtbar.

- 4, 5 (Vorgabe) oder 6 Bilder je Zeile, das sind 16, 25 oder 36 je Blatt.
- Es lassen sich mehrere Plätze ankreuzen. Mit **Unterplätze mitwählen** (Vorgabe) werden die Taschen
  mit an- oder abgewählt; ohne den Haken jeder Platz einzeln.
- Jeder Platz bekommt einen Zwischentitel. Er wird nur zerschnitten, wenn er grösser als ein Blatt ist;
  sonst beginnt er auf einer neuen Seite, wenn er nicht mehr ganz Platz hat.
- **Jeder Lagerplatz auf neuer Seite** erzwingt den Umbruch immer.
- **Namen unter die Bilder** ist wählbar. Ein Artikel ohne Foto erscheint immer mit seinem Namen.
- Artikel mit dem Tag `XXX_Defekt` tragen oben rechts ein Warndreieck; der Seitenkopf erklärt es.
- Jedes Bild verweist auf seinen Artikel. In einem gespeicherten PDF bleibt das anklickbar, wenn im
  Druckdialog **Als PDF speichern** gewählt ist (nicht **Microsoft Print to PDF**, das verwirft Links).
- Jedes Blatt nennt Lagerplatz und Seitenzahl; die Ecke oben links bleibt zum Zusammenheften frei.

Drucken mit Skalierung **100 %**, Kopf- und Fusszeilen aus.

### Boxen drucken

A4 quer, Skalierung **100 %**, Ränder auf „Standard“, Kopf- und Fusszeilen aus. Geschnitten wird entlang
der Schnittzeichen. Die Etiketten liegen am Blattrand:

- **XS:** vier je Blatt, ein senkrechter und zwei waagrechte Schnitte.
- **S:** lang oben, kurz unten, vier Schnitte.
- **M und XL:** ein Etikett je Blatt, ein Schnitt.
- **L und XXL:** ein Etikett füllt das Blatt, kein Schnitt.

Die Masse sind Startwerte, keine vermessenen SAMLA-Wände. Unter **Masse und Optionen** lassen sie sich
anpassen; dort gibt es auch eine 50-mm-Kontrolllinie, um die Skalierung zu prüfen.

## Entwicklung

`npm test` prüft die Logik ohne Browser (nur Node, keine Abhängigkeiten).
