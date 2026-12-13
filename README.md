# homebox-addon

## SAMLA-Etiketten

Userscript für [Homebox](https://github.com/sysadminsmedia/homebox), das zwei Arten von Etiketten druckt:

- **Boxen:** voller Boxname, Lagerpfad, Beschreibung, Fotos und QR-Code. Die Grössen M, L und XL haben ein
  eigenes Layout mit grosser Boxnummer.
- **Artikel** (z. B. Kleider): grosses Foto, Name, Tags, Beschreibung und QR-Code auf einem halben A4-Blatt.

### Auf dem Server einbinden (für alle Benutzer)

Ein nginx-Container zwischen Cloudflare-Tunnel und Homebox fügt das Skript in jede Seite ein. Das
Homebox-Image bleibt unverändert, die Benutzer brauchen nichts zu installieren.

1. Im Ordner der `docker-compose.yml` dieses Repository nach `addon` klonen:
   `git clone https://github.com/pafei/homebox-addon.git addon`
2. Aus [`deploy/docker-compose.yml`](deploy/docker-compose.yml) den Dienst `homebox-addon` übernehmen.
3. `docker compose up -d`
4. Im Cloudflare-Tunnel das Ziel von `http://homebox:7745` auf `http://homebox-addon:7745` ändern.
5. Homebox neu laden. Unten rechts erscheint der Knopf **Etiketten**.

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
3. Homebox neu laden. Unten rechts erscheint der Knopf **Etiketten**.

Das Skript nutzt die bestehende Anmeldung bei Homebox und Cloudflare Access. Ein API-Schlüssel ist
nicht nötig.

Das Skript läuft auf `https://homebox.partnerstudio.ch`. Für eine andere Adresse beim Skript unter
**Einstellungen → Benutzer-Matches** zusätzlich eintragen.

Zum Aktualisieren den Inhalt in Tampermonkey ersetzen.

### Boxen

- Boxen sind Lagerplätze mit dem Namen `Box_<Nr>_<Grösse>`, Grösse `XS`, `S`, `M`, `L` oder `XL`.
- Boxen im Dialog ankreuzen oder auf der Seite einer Box **+ Druckliste** wählen.
- Je Box ist bei XS und S ein Etikett für die kurze und eines für die lange Seite voreingestellt, bei M, L
  und XL zwei gleiche.
- Auf die Etiketten XS und S kommen die ersten Fotos (nach Name sortiert), 3 oder, wenn die Etiketten höher
  als 80 mm eingestellt sind, 4. Mit **Bilder wählen** lassen sie sich austauschen.
- Taschen (Lagerplätze in der Box) und deren Inhalt erscheinen nicht.
- Druckliste, Bildauswahl und Masse bleiben im `localStorage` dieses Browsers gespeichert.
- **Testdruck** druckt von jeder Grösse ein kurzes und ein langes Etikett mit Platzhaltern, Massangabe und
  50-mm-Kontrolllinie (5 Seiten mit den Standardmassen), zum Anprobieren an den Boxen. Passt ein Mass
  nicht, unter **Masse und Optionen** ändern; die Vorschau folgt sofort.

### Etiketten M, L und XL

Für alle Seiten der Box gleich: M 180 × 210 mm, L 297 × 210 mm (ganzes Blatt), XL 270 × 210 mm.

- **Kopf:** die Boxnummer übergross, daneben Name, Lagerpfad und QR-Code.
- **Beschriftung:** die Beschreibung der Box, mit Markdown.
  - `#`, `##`, `###` sind Titel verschiedener Stufen. Ohne jeden Titel wird der erste Absatz zum Titel.
  - Wie in Homebox beginnt ein neuer Absatz erst nach einer Leerzeile.
  - Listen, **fett** und *kursiv* funktionieren; Links erscheinen als Text, Bilder im Text fehlen.
  - Langer Text wird kleiner gesetzt; reicht das nicht, wird er abgeschnitten und der Dialog warnt.
- **Bilder:** ohne Bildunterschrift. Von selbst kommen die Fotos am Lagerplatz, sonst Fotos der Gegenstände.
  - M: unter der Beschriftung, ein Querformat oder bis zu drei Hochformate.
  - L und XL: in einer Spalte rechts, bis zu zwei Bilder übereinander; ein einzelnes bekommt die ganze Spalte.
- Unter **Bilder wählen** stehen die Fotos am Lagerplatz und jene der Gegenstände, frei kombinierbar. Eine
  eigene Auswahl (M bis zu drei, L und XL bis zu zwei) wird immer vollständig gedruckt.

### Beim Bearbeiten einer Box

Unter dem Feld **Beschreibung** eines Lagerplatzes `Box_…` steht die Schaltfläche **Vorschau ▾**. Sie öffnet
eine kurze Anleitung und eine Vorschau des Etiketts, die dem Tippen folgt (auch noch nicht gespeicherten Text).

- **ⓘ, blau:** nichts zu beachten; aufgeklappt steht allenfalls, dass die Schrift verkleinert wird.
- **⚠, gelb mit Kurztext:** Text wird abgeschnitten, bei M, L und XL verschmelzen die ersten Zeilen zum Titel (Leerzeile
  fehlt), oder HTML, Tabellen, Codeblöcke oder Bilder stehen im Text.
- Für XS und S zeigt die Vorschau die erste Etikettenseite (kurz).

Das Skript liest die Eingabefelder nur. Baut Homebox die Seite einmal anders auf, fehlt einfach der Hinweis.

### Artikel

- Im Reiter **Artikel** suchen und ankreuzen oder auf der Seite eines Artikels **+ Druckliste** wählen.
- Je Blatt zwei Artikel. Das Format ist wählbar: **A5 hoch** (A4 quer) oder **A5 quer** (A4 hoch).
- Gedruckt wird das Hauptfoto. Lange Beschreibungen werden kleiner gesetzt; passt der Text trotzdem
  nicht, warnt der Dialog.
- Halbiert wird entlang der zwei Schnittzeichen in der Blattmitte, Skalierung **100 %**.

### Boxen drucken

A4 quer, Skalierung **100 %**, Ränder auf „Standard“, Kopf- und Fusszeilen aus. Geschnitten wird entlang
der Schnittzeichen.

- **L:** ein Etikett füllt das Blatt, kein Schnitt.
- **M und XL:** ein Etikett je Blatt, links, oben und unten am Blattrand. Ein Schnitt genügt.
- **XS und S:** Schnittzeichen an jeder Ecke aussen und innen, damit nach dem ersten Schnitt noch Zeichen
  für die übrigen Kanten bleiben.

Die Masse sind Startwerte, keine vermessenen SAMLA-Wände. Unter **Masse und Optionen** lassen sie sich
anpassen; dort gibt es auch eine 50-mm-Kontrolllinie, um die Skalierung zu prüfen.

## Entwicklung

`npm test` prüft die Logik ohne Browser (nur Node, keine Abhängigkeiten).
