# homebox-addon

## SAMLA-Etiketten

Userscript für [Homebox](https://github.com/sysadminsmedia/homebox), das Etiketten für Boxen druckt:
voller Boxname, Lagerpfad, Beschreibung, Fotos einiger Gegenstände und ein QR-Code zur Box.

### Installation

1. Tampermonkey im Browser am PC installieren. In Chrome und Edge zusätzlich in den Details der
   Erweiterung **„Nutzerscripts zulassen“** einschalten.
2. In Tampermonkey ein neues Skript anlegen, den Inhalt von
   [`src/samla-etiketten.user.js`](src/samla-etiketten.user.js) einfügen und speichern.
3. Beim Skript unter **Einstellungen → Benutzer-Matches** die eigene Adresse eintragen,
   z. B. `https://homebox.example.com/*`.
4. Homebox neu laden. Unten rechts erscheint der Knopf **Etiketten**.

Das Skript nutzt die bestehende Anmeldung bei Homebox und Cloudflare Access. Ein API-Schlüssel ist
nicht nötig.

Zum Aktualisieren den Inhalt in Tampermonkey ersetzen. Die Benutzer-Matches bleiben erhalten.

### Benutzung

- Boxen sind Lagerplätze mit dem Namen `Box_<Nr>_<Grösse>`, Grösse `XS`, `S`, `M`, `L` oder `XL`.
- Boxen im Dialog ankreuzen oder auf der Seite einer Box **+ Druckliste** wählen.
- Je Box ist ein Etikett für die kurze und eines für die lange Seite voreingestellt.
- Auf das Etikett kommen die ersten Fotos (nach Name sortiert), 3 bei XS/S, sonst 4. Mit
  **Bilder wählen** lassen sie sich austauschen.
- Taschen (Lagerplätze in der Box) und deren Inhalt erscheinen nicht.
- Druckliste, Bildauswahl und Masse bleiben im `localStorage` dieses Browsers gespeichert.

### Drucken

A4 quer, Skalierung **100 %**, Kopf- und Fusszeilen aus. Geschnitten wird entlang der Schnittzeichen.

Die Masse sind Startwerte, keine vermessenen SAMLA-Wände. Unter **Masse und Optionen** lassen sie sich
anpassen; dort gibt es auch eine 50-mm-Kontrolllinie, um die Skalierung zu prüfen.

## Entwicklung

`npm test` prüft die Logik ohne Browser (nur Node, keine Abhängigkeiten).
