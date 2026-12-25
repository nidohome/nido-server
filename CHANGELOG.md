# Changelog

What changed, why and in which file. Newest entries first. Entries before 2026-12-25 are in German.

## 2026-12-25 · Tests pass on Linux

- Two tests called the real WireGuard programs on Linux and failed wherever those are missing, for example on GitHub. They now use a stand-in
  (`fakeWireguard` in `server/test/helpers.ts`). Nido itself did not change.
- If tests fail on GitHub, the run page now names them (`.github/workflows/build.yml`).

## 2026-12-25 · Repository in English

- README, GitHub workflow and package description are in English now, with an English screenshot (`docs/images/admin.jpg`).
- Renamed: `deploy/bauen.yml` → `deploy/build.yml`, `deploy/Nido Server starten.cmd` → `deploy/Start Nido Server.cmd`,
  `scripts/mac-paket.mjs` → `scripts/mac-package.mjs`, `docs/bilder` → `docs/images`. If you build with Docker Compose, use the new file name.
- The README links to the contributing guide.
- Releasing no longer needs a GitHub token, because the sibling repos are public.

## 2026-12-22 · Lizenz AGPL-3.0

- Nido steht jetzt unter der AGPL-3.0 (`LICENSE`), sie liegt auch im Docker-Image und im Mac-Paket.

## 2026-12-22 · Bau auf GitHub läuft wieder durch

- Der Bluetooth-Test findet nido-plugins jetzt auch im GitHub-Bau, wo das Repo im Ordner `plugins/` liegt.

## 2026-12-22 · Auftritt und Startklang für alle Oberflächen

- Der Auftritt liegt jetzt in `packages/ui/src/entrance.tsx` und `entrance.css`, die Einrichtung benutzt ihn von dort.
- Neu `packages/ui/src/chime.ts`: ein Klang, Ton für Ton passend zum Auftritt. Er entsteht im Browser, es gibt keine Audiodatei.

## 2026-12-22 · Seiten nennen ihre Sprache

- Das `lang` am `<html>`-Element folgt der gewählten Sprache (`packages/ui/src/lang.ts`). Vorleseprogramme sprechen dadurch richtig aus, und
  Themes können eigene Worte mit `html[lang="en"]` übersetzen.

## 2026-12-22 · Einrichtung mit Auftritt

- Beim ersten Start entsteht das Nido-Zeichen, rückt zur Seite, und der Name gleitet heraus. Danach wandert das Logo klein nach oben und
  drei kurze Schritte folgen. Zum Schluss geht im Logo das Licht an (`admin/src/setup.tsx`, `admin/src/intro.tsx`, `admin/src/admin.css`).
- Die Sprache lässt sich schon auf dem ersten Bildschirm wählen.
- Die Einrichtung gibt es auch als Demo: in der Verwaltung unter Einstellungen, „Einrichtung ansehen“, oder direkt unter
  `/admin/?einrichtung`. Sie schickt nichts an den Server und ändert nichts (`admin/src/main.tsx`).

## 2026-12-22 · Tresor für Nido Passwords

- Neue Schnittstelle `/api/passwords`: Der Server bewahrt je Konto einen verschlüsselten Tresor auf und gleicht ihn zwischen Geräten ab. Er
  sieht nur unlesbare Blöcke, wann sie geändert wurden und wie viele es sind (`server/src/storage/passwords.ts`, `server/src/api/api.ts`).
- Ändern zwei Geräte gleichzeitig denselben Eintrag, meldet er das, statt etwas zu überschreiben. Zusammengeführt wird auf dem Gerät.
- Den Tresor ändern oder auf ein neues Hauptpasswort umstellen kann nur, wer ihn öffnen kann. Löschen verlangt das Nido-Passwort.
- Wird ein Konto umbenannt oder gelöscht, geht der Tresor mit (`server/src/core/auth.ts`). Tests in `server/test/passwords.test.ts`.

## 2026-12-22 · Format für Uhrzeit und Datum wählbar

- In der Verwaltung unter „Einstellungen“ gibt es die Karte „Uhrzeit und Datum“: 24 oder 12 Stunden und vier Schreibweisen fürs Datum, für
  alle im Zuhause und für das eigene Gerät. Ohne Wahl richtet sich beides nach der Sprache (`packages/ui/src/format-card.tsx`).
- Alle Apps formatieren jetzt an einer Stelle: `packages/shared/src/format.ts` und `packages/ui/src/format.ts`. Geräte übernehmen eine
  Änderung sofort, ohne neu zu laden.
- Neue Einstellungen `clock` und `dateStyle` (`server/src/api/api.ts`, `server/src/home/hub.ts`, Test in `server/test/format.test.ts`).

## 2026-12-22 · Neue Adresse nidohome.org

- Nido ist jetzt unter nidohome.org zu Hause. Installationsbefehl, Store-Adresse und README sind umgestellt (`deploy/install.sh`, `README.md`,
  `server/src/home/hub.ts`).
- Wer schon ein Nido hat, bei dem ist noch die alte Store-Adresse gespeichert. Der Server ersetzt sie beim Lesen von selbst, damit er nie
  eine fremde Domain nach Erweiterungen fragt (`hub.ts`, Test in `server/test/`).
- Der Autostart auf dem Mac heißt jetzt `org.nidohome.server` (`deploy/install.sh`).

## 2026-12-22 · Installieren mit einem Befehl

- Neues Skript `deploy/install.sh`: installiert, aktualisiert und entfernt Nido. Auf Linux und NAS mit Docker, auf dem Mac direkt, weil Docker dort keine Geräte im Heimnetz findet. Es spricht Deutsch und Englisch, prüft Port und Prüfsumme und lässt beim Entfernen die Daten liegen.
- Mac-Paket mit eigenem Node.js, damit man nichts weiter installieren muss (`scripts/mac-paket.mjs`). Der Update-Knopf in der Verwaltung funktioniert damit auch auf dem Mac (`server/src/core/updates.ts`).
- Dashboard, Photos, Files, Media und Control stecken jetzt im Docker-Image. Vorher war nur die Verwaltung drin (`Dockerfile`, `server/src/core/config.ts`).
- Der Bau bei GitHub holt jetzt auch nido-themes und nido-app-desktop, ohne die er gescheitert wäre. Er startet das Image zur Probe, bevor er es veröffentlicht (`.github/workflows/build.yml`).
- Neue Versionen findet Nido auch, wenn das Repo privat ist: Dann schaut es beim öffentlichen Image nach (`server/src/core/updates.ts`).
- Jede Installation bekommt einen eigenen Schlüssel für den Update-Helfer. Selberbauen steht jetzt getrennt in `deploy/bauen.yml`.

## 2026-12-21 · Nido AI mit echtem Modell getestet

- Getestet mit echtem llama.cpp und Qwen3 1.7B auf einem Mac (Apple-Chip, 16 GB). Laden, Prüfsumme und Start klappen, Antworten kommen nach 2 bis 14 Sekunden.
- Die Seite „Nido AI“ blieb nach dem Laden bei „Wird geladen …“ hängen: Die Meldung „KI geändert“ ging nur als Gesamtstand raus, nicht an die Seite. Jetzt bekommen Admins sie direkt (`server/src/api/live.ts`).
- Türen: Das kleine Modell hat sich Gründe ausgedacht („nicht in der Liste“). Bitten wie „Mach die Haustür auf“ beantwortet Nido jetzt selbst, ohne das Modell zu fragen. Will das Modell trotzdem eine Tür öffnen, auch in einem Ablauf, bricht Nido ab und sagt dasselbe (`server/src/ai/assistant.ts`).
- Das Modell hat „30 Minuten vor Sonnenuntergang“ erfunden. Ein Versatz bleibt jetzt nur, wenn man Minuten oder vorher/nachher sagt (`server/src/ai/assistant.ts`).
- Bei „Licht in der Küche an“ ohne Lampe in der Küche hat das Modell die Kaffeemaschine eingeschaltet. Jetzt schaltet Nido bei Licht-Bitten nur Lampen und Schalter und sagt sonst, dass es dort kein Licht gibt (`server/src/ai/assistant.ts`).

## 2026-12-21 · Nido AI: lokale KI fürs Zuhause

- Neue Seite „Nido AI“ in der Verwaltung. Ein Sprachmodell rechnet komplett zu Hause, ohne Konto und ohne Abo. Es schaltet Geräte, startet Szenen und schlägt Abläufe vor, wenn man es in eigenen Worten sagt (`server/src/ai/assistant.ts`, `admin/src/ai.tsx`).
- Rechenprogramm ist llama.cpp, die Modelle Qwen3 1.7B, 4B und 8B. Nido lädt beides erst nach ausdrücklicher Zustimmung, mit Größe und Herkunft im Dialog, und prüft die Prüfsummen. Nido schlägt das Modell vor, das zum Arbeitsspeicher passt (`server/src/ai/engine.ts`).
- Rechnen kann jedes gekoppelte Nido-Gerät, etwa ein Mac mini oder Mini-PC neben dem NAS. Nido zeigt alle mit Arbeitsspeicher und schlägt das stärkste vor. Das Modell ist nur für gekoppelte Geräte erreichbar, Befehle fürs Zuhause laufen immer auf dem Gerät mit den Räumen (`server/src/storage/fleet.ts`, `server/src/api/api.ts`).
- Es gelten die Rechte der fragenden Person. Türen öffnen geht nie, Abläufe werden erst gespeichert, wenn man den Vorschlag bestätigt (`server/src/home/automations.ts` kann jetzt nur prüfen, ohne zu speichern).
- Das Docker-Image bringt die Bibliotheken für llama.cpp mit (`Dockerfile`). Neuer Test `server/test/ai.test.ts` mit nachgebautem Modell.

## 2026-12-21 · VPN von unterwegs: alles, Heimnetz oder nur Nido

- Beim Koppeln eines Handys über WireGuard wählt man jetzt, was durch den Tunnel geht: „Alles über Zuhause“ (das ganze Handy surft verschlüsselt über den eigenen Anschluss, auch IPv6, Namen fragt es beim eigenen Router), „Ganzes Heimnetz“ oder wie bisher „Nur Nido“. Vorher lief immer nur Nido selbst durch den Tunnel, im Café-WLAN war der Rest ungeschützt (`server/src/network/connect.ts`, `admin/src/main.tsx`).
- Nido erkennt Heimnetz, Router und die Leitung nach draußen aus der Routing-Tabelle und richtet Weiterleitung und NAT selbst ein. Jedes Handy bekommt eigene Regeln: Ein „Nur Nido“-Handy kommt nicht weiter, auch wenn jemand seinen Tunnel am Handy ändert.
- Nach dem QR-Code steht, wie der Tunnel am iPhone von selbst überall angeht außer im eigenen WLAN, und wie Android nichts mehr am Tunnel vorbeilässt.
- Das Docker-Image bringt `iptables` mit (`Dockerfile`). Neuer Test `server/test/vpn.test.ts`.

## 2026-12-21 · Deutsch und Englisch

- Nido gibt es jetzt auf Englisch. In den Einstellungen der Verwaltung wählt man die Sprache für das ganze Zuhause und für dieses Gerät (`packages/ui/src/language.tsx`).
- Der deutsche Text bleibt im Code stehen und ist der Schlüssel für die Übersetzung: `t('Gerät entfernen')`. Fertige Meldungen vom Server mit eingesetzten Werten übersetzt `tr()` über Platzhalter-Muster (`packages/shared/src/i18n.ts`, `packages/ui/src/lang.ts`). So geht nichts kaputt, wenn eine Übersetzung fehlt.
- Der Server antwortet mit Fehlern in der Sprache der Anfrage (`X-Nido-Lang`, sonst die Browsersprache, sonst die des Zuhauses) und schickt Push-Mitteilungen in der Sprache des Handys. Unter `/api/i18n/en` liefert er seine Texte und die aller Erweiterungen an die Apps (`server/src/core/i18n.ts`, `server/src/api/http.ts`, `server/src/core/push.ts`).
- Sprachdateien: `lang/en.json` für Server und Verwaltung, `packages/ui/lang/en.json` für die gemeinsamen Bausteine. Erweiterungen bringen eigene `lang/en.json` mit, Themes Name und Beschreibung unter `i18n` im Manifest (`server/src/core/themes.ts`).
- Datum und Zahlen richten sich nach der Sprache. Sätze, die vorher aus Stücken zusammengesetzt waren (Abläufe, Speicher), sind jetzt ganze Sätze, damit sie sich übersetzen lassen (`admin/src/automations.tsx`, `admin/src/hardware.tsx`).
- `scripts/i18n.mjs` zeigt, welche Texte in einer Sprachdatei noch fehlen. Neuer Test `server/test/i18n.test.ts`.

## 2026-12-21 · Updates per Knopfdruck und Push-Mitteilungen

- Nido schaut zweimal am Tag bei GitHub nach einer neuen Version und meldet sie einmal. In den Einstellungen der Verwaltung steht, was
  neu ist, dazu „Jetzt installieren“ und auf Wunsch „Nachts von selbst installieren“ (`server/src/core/updates.ts`, `admin/src/updates.tsx`).
- Vor jedem Update legt Nido eine Sicherung an. Nach dem Neustart kommt die Meldung „Nido ist jetzt auf Version …“, sonst eine Warnung,
  dass es nicht geklappt hat. Daten, Fotos und Einstellungen bleiben, wo sie sind.
- Docker: In `deploy/docker-compose.yml` läuft jetzt ein Update-Helfer (Watchtower, gepflegter Ableger nickfedor/watchtower, weil das
  Original mit Docker 29 nicht mehr geht). Er erneuert nur den Nido-Container und nur, wenn Nido darum bittet. Er lauscht nur auf
  127.0.0.1 und verlangt einen Schlüssel. Das Image kommt jetzt aus `ghcr.io/nidohome/nido-server`.
- Aus dem Quellcode: Nido checkt die neue Version aus, baut sie und startet mit Code 75 neu. Der Windows-Starter startet dann von selbst
  wieder (`deploy/Nido Server starten.cmd`). Wurden Dateien im Ordner geändert, bricht das Update ab, statt etwas zu überschreiben.
- Push-Mitteilungen auch bei geschlossenem Nido, nach dem Standard Web Push: direkt vom eigenen Server an den Push-Dienst des Browsers,
  ohne Vermittler von uns und ohne Konto. Der Inhalt ist verschlüsselt (RFC 8291), der Server weist sich mit eigenem Schlüssel aus
  (VAPID), umgesetzt ohne zusätzliche Pakete (`server/src/core/push.ts`).
- Je Gerät wählbar: Alarm, Wichtig, Alles andere. Probe senden, Gerät entfernen. Abgemeldete Geräte vergisst Nido von selbst. Angenommen
  werden nur echte Push-Dienste (Apple, Google, Mozilla, Microsoft), damit der Server nicht beliebige Adressen anfragt.
- In der Verwaltung und im Dashboard unter Einstellungen (`packages/ui/src/push.tsx`). Wo es kein Push gibt, etwa in der Desktop-App,
  meldet sich Nido als Systemmitteilung, solange es läuft.
- Tests mit nachgebautem GitHub, Update-Helfer und Push-Dienst. Der Test entschlüsselt die Mitteilung wie ein Browser und prüft die
  Unterschrift (`server/test/updates.test.ts`).

## 2026-12-21 · Themes: Aussehen frei gestalten

- Neue Seite *Aussehen* in der Verwaltung. Themes ändern Verwaltung, Dashboard, Photos, Files, Media und die Gästeseiten. Der Admin
  wählt eins für alle, jedes Gerät darf zusätzlich ein eigenes nehmen (`admin/src/themes.tsx`, `packages/ui/src/theme.ts`).
- Ein Theme ist ein Ordner mit `manifest.json`, einer CSS-Datei und beliebig vielen Bildern und Schriften. Erlaubt ist alles, was CSS
  kann, auch eigene Schriften, Hintergrundbilder und Animationen. Jede App hat ein Kennzeichen (`html[data-app="photos"]`), damit sich
  jede einzeln gestalten lässt.
- Warum so streng beim Rest: Ein fremdes Theme läuft in derselben Seite, mit der man Türen öffnet. Darum kein JavaScript, kein
  `@import`, keine Dateien aus dem Internet, SVG ohne Code. Der Server prüft das beim Installieren und beim Start
  (`server/src/core/themes.ts`).
- Themes lassen sich direkt in der Verwaltung bauen: Farbwähler, freies CSS, eigene Bilder und Schriften, Vorschau auf der Seite.
  Mitgelieferte dienen als Vorlage. Jedes Theme lässt sich als `.nido-theme`-Datei weitergeben und so auch installieren.
- Mitgelieferte Themes kommen aus dem neuen Repo nido-themes (Tageslicht, Ozean, Terminal). Im Docker-Image liegen sie unter
  `themes/` (`Dockerfile`, `deploy/docker-compose.yml`, `server/src/core/config.ts`).
- Tests für die Prüfung und für Installieren, Wählen, Weitergeben und Entfernen (`server/test/themes.test.ts`).

## 2026-12-21 · Bluetooth für Erweiterungen, Fehlermeldungen von Erweiterungen

- Erweiterungen mit dem Recht „bluetooth“ bekommen die Adresse des Systembusses mit, über den Linux Bluetooth anbietet. Grund: Die neue
  Erweiterung Bluetooth (Repo nido-plugins) steuert Hue-Lampen ohne Bridge (`server/src/home/plugins.ts`).
- Im Docker-Container braucht Bluetooth `/run/dbus`. Die Zeile steht auskommentiert in `deploy/docker-compose.yml`.
- Fehlermeldungen von Erweiterungen kommen jetzt bei dir an, zum Beispiel „Drück erst den runden Knopf auf der Bridge“. Bisher stand dort
  nur „Da ist im Server etwas schiefgelaufen“ (`server/src/home/plugins.ts`).
- In der Verwaltung hat die Erweiterung Bluetooth den Knopf „Lampen koppeln“ (`admin/src/plugins.tsx`).
- Test mit einem nachgebauten BlueZ und einer Hue-Lampe: suchen, koppeln, schalten, Farbe (`server/test/bluetooth.test.ts`).

## 2026-12-21 · Platten, Schächte und RAID aller Nido-Geräte

- Die Seite *Speicher* zeigt jetzt alle Nido-Geräte im Zuhause: dieses, das verknüpfte Nido Speicher, gekoppelte und im Heimnetz
  gefundene. Wer ein NAS und mehrere Homeserver hat, sieht alles an einer Stelle (`admin/src/hardware.tsx`, `server/src/storage/fleet.ts`).
- Je Gerät: Modell, Schächte mit Platte oder frei, M.2 und USB, Größe und Temperatur jeder Platte. Die Zahl der Schächte kommt aus dem
  Modell (Synology-Liste, sonst aus dem Namen bei QNAP, UGREEN, Asustor, TerraMaster) oder wird selbst eingetragen
  (`server/src/storage/hardware.ts`).
- RAID: Linux-RAID, Synology SHR (auch mit Cache darüber), ZFS und Btrfs werden erkannt, mit Stufe, Platten, nutzbarer Größe, wie viele
  Platten ausfallen dürfen, Zustand und Fortschritt beim Wiederherstellen. Jeder Nido-Ordner zeigt, auf welchem Verbund er liegt.
- Warum: Nido soll sauber mit RAID umgehen. Fehlt eine Platte oder fällt ein Verbund aus, kommt genau eine Meldung, auch nach einem
  Neustart nicht doppelt. Während einer Wiederherstellung warten Fotosuche und Foto-Backup, damit das RAID schneller fertig ist
  (`server/src/main.ts`, `server/src/storage/mirror.ts`). Ohne Foto-Backup erinnert die Seite daran, dass RAID kein Backup ist.
- Andere Nido-Geräte melden im Heimnetz ihre Kennung, so zählt ein Gerät mit zwei Adressen nur einmal (`server/src/network/mdns.ts`).
  Koppeln geht mit einem Code vom anderen Gerät, wie beim Verknüpfen, mit festgenageltem Zertifikat. Gekoppelte sehen nur Platten
  und RAID (`GET /api/hardware`), keine Dateien. Der Einblick lässt sich auf dem anderen Gerät wieder entziehen.
- Simulatormodus: Der Schalter *Beispielgeräte zeigen* zeigt ein Synology DS923+ mit freiem Schacht, ein UGREEN mitten in der
  Wiederherstellung und einen Homeserver mit ZFS. Die Beispiele sind nachgebaute Systemdateien und laufen durch denselben Code wie
  echte Geräte (`server/src/storage/hardware-demo.ts`).
- Jedes Gerät hat eine eigene Zeile. Die Schächte stehen nebeneinander wie an der Front, M.2 und USB als eigene Gruppe dahinter.
  Vorher standen die Karten zu zweit nebeneinander, und der vierte Schacht rutschte in eine neue Zeile (`admin/src/admin.css`).
- Tests mit nachgebauten Ausgaben von Synology, QNAP, ZFS und Btrfs, dazu Koppeln zwischen zwei Servern (`server/test/hardware.test.ts`).

## 2026-12-20 · Foto-Backup verschlüsseln

- Das Backup lässt sich mit einem eigenen Passwort verschlüsseln, damit eine verlorene oder gestohlene Platte nichts verrät. Dazu gibt
  es einen Ersatzcode, falls das Passwort weg ist (`server/src/storage/vault.ts`, `server/src/storage/mirror.ts`).
- Vorhandenes wird umgestellt, auch frühere Fassungen und die Datenbank. Jede alte Datei verschwindet erst, wenn die neue geprüft ist.
  Eine Unterbrechung schadet nicht.
- Auf der Platte liegt eine Seite, die das Backup in jedem Browser öffnet, ohne Nido (`server/src/storage/open.html`).
- Ein neu aufgesetzter Server zeigt das Backup als gesperrt und fragt nach Passwort oder Ersatzcode (`admin/src/photo-backup.tsx`).

## 2026-12-20 · Live-Album für Feiern

- Diashow für Fernseher und Beamer zu jedem geteilten Link: Neue Fotos erscheinen nach wenigen Sekunden, Gelöschtes verschwindet.
  Ein QR-Code führt Gäste ohne Passwort zum Hochladen (`server/src/guest/live.*`, `server/src/storage/links.ts`).
- Fernseher verbinden sich über `/tv` mit einem sechsstelligen Code, nur im eigenen WLAN.
- Die Diashow hat einen eigenen Schlüssel. Sie zeigt Vorschauen und Videos, aber keine Originale von Fotos.

## 2026-12-20 · Upload-Links für Gäste

- Ein Link auf ein Album kann Gästen auch das Hochladen erlauben, mit oder ohne Blick auf die vorhandenen Fotos. Je Link gilt ein
  Platzlimit, das auch bei gleichzeitigen Uploads hält (`server/src/storage/links.ts`, `server/src/guest/`).
- Angenommen werden nur Fotos und Videos. Der Server prüft dafür den Inhalt, nicht nur die Endung.
- Der Name eines Gasts steht als Beschreibung am Foto, zum Beispiel „Von Lisa“.
- Schickt ein Gast eine Datei, die schon in der Mediathek liegt, wird sie dadurch nicht im Album sichtbar.

## 2026-12-20 · Geteilte Alben für die App

- Neue Anfragen für Alben: alle Fotos samt Besitzer, Leute zum Teilen und Album verlassen (`server/src/storage/photos.ts`).
- Wer ein geteiltes Album verlässt oder herausgenommen wird, dessen Fotos verschwinden aus diesem Album.
- Auf dem iPhone ausgeblendete Fotos nimmt der Server aus allen Alben und Foto-Links, damit andere sie nicht mehr sehen.

## 2026-12-20 · Foto-Links von überall

- Foto-Links gehen auf Wunsch auch außerhalb des WLANs, über Tailscale Funnel und ohne Portfreigabe. Gäste brauchen weder App noch
  Konto. Schalter: Verwaltung → Von unterwegs (`server/src/network/funnel.ts`, `admin/src/funnel.tsx`).
- Dahinter liegt ein eigener Eingang nur für die Gästeseite. Anmeldung, Verwaltung und Dateien gibt es dort nicht.
- Der Zugang endet mit Nido. Was auf dem Gerät schon über Tailscale angeboten wird, bleibt unberührt.
- Passwort raten: höchstens 30 falsche Versuche je Link und Stunde, zusätzlich zur Bremse je Anschluss (`server/src/storage/links.ts`).
- **Fehler behoben:** Beim Beenden konnten Aufräumarbeiten noch auf die geschlossene Datenbank zugreifen (`server/src/main.ts`).

## 2026-12-20 · Foto-Links für Leute ohne Konto

- Links auf ein Album oder bis zu 500 ausgewählte Fotos, mit Passwort, Ablaufdatum und Schalter fürs Herunterladen
  (`server/src/storage/links.ts`, Anfragen unter `/api/photos/links` und `/l/…`).
- Ein Link zeigt nie mehr, als die Person sehen darf, die ihn erstellt hat. Das prüft der Server bei jedem Aufruf: Gelöschtes
  verschwindet sofort, Fotos anderer in geteilten Alben bleiben außen vor.
- Ohne Passwort verrät ein geschützter Link nicht einmal seinen Namen. Falsche Versuche werden gebremst.
- Eigene kleine Seite für Gäste ohne fremde Bausteine (`server/src/guest/`). Vorschauen enthalten keinen Aufnahmeort.

## 2026-12-20 · Platz der eigenen Fotos

- `GET /api/photos/space` sagt, wie viel Platz die eigenen Fotos, Videos und der Papierkorb belegen und wie viel frei ist.
  Live-Videos, RAW und bearbeitete Fassungen zählen mit (`server/src/storage/photos.ts`).

## 2026-12-20 · Gelöscht oder verloren

- Der Server merkt sich, was jemand absichtlich endgültig gelöscht hat (`photo_purged`). Apps unterscheiden so gelöschte von verlorenen Fotos: Verlorenes sichern sie neu, Gelöschtes nur auf Wunsch (`server/src/storage/photos.ts`).
- `GET /api/reach` sagt auch, welche Wege von unterwegs eingerichtet sind.
- Uploads lassen auf dem Speicher jetzt bis zu 5 GB frei, damit das Gerät nicht vollläuft (`server/src/storage/storage.ts`).

## 2026-12-20 · Nido Connect direkt in der App

- **Nido Connect** verbindet die Nido-Apps von unterwegs direkt mit dem Server, ohne zweite App und ohne anderen Anbieter. Im Router muss ein TCP-Port frei sein, Nido kann ihn auf Wunsch selbst anfragen (`server/src/network/direct.ts`, `admin/src/direct.tsx`).
- **Eigener Eingang:** nur Fotos und Alben. Anmeldung, Verwaltung, Geräte, Türen, Dateien und Web-Apps sind darüber nicht erreichbar.
- **Nur mit Schlüssel:** Jedes Gerät bekommt seinen eigenen, und zwar nur zu Hause und verschlüsselt. Er gilt nur zusammen mit der Anmeldung desselben Geräts. Ohne ihn schließt der Server die Verbindung, bevor er eine Anfrage liest. Abmelden sperrt sofort.
- Der bisherige WireGuard-Zugang heißt jetzt *WireGuard* und steht unter *Für Geübte*.
- Neuer Port 8444, änderbar mit `NIDO_CONNECT_PORT`. Neue direkte Abhängigkeit `node-forge`, die vorher schon mitkam.

## 2026-12-20 · Fehlende Dateien am Server

- **Fehler behoben:** Wurden gesicherte Fotos direkt auf der Platte gelöscht, hielten Server und Apps sie weiter für gesichert. Jetzt gelten sie als fehlend, es gibt eine Meldung, und ein Handy, das das Original noch hat, sichert sie neu. Alben und Favoriten bleiben (`server/src/storage/photos.ts`).
- Was kein Handy mehr hat, trägt Nido erst nach 30 Tagen aus.
- **Platte nicht eingehängt:** Der Hauptspeicher trägt jetzt ein Zeichen (`.nido-speicher`). Fehlt es, hält Nido nichts für gelöscht und schreibt nichts auf das falsche Laufwerk. In der Verwaltung lässt sich ein leerer Ordner als richtig bestätigen (`server/src/storage/storage.ts`, `admin/src/main.tsx`).

## 2026-12-20 · Pfade beim Start

- **Fehler behoben:** `NIDO_WEB=../nido-app-desktop/web npm start` fand die Web-Apps nicht. Relative Pfade gelten jetzt ab dem Ordner, in dem der Befehl getippt wird (`server/src/core/config.ts`).

## 2026-12-20 · Von unterwegs ohne Portfreigabe

- **Tailscale, freiwillig:** In der Verwaltung unter *Von unterwegs* einschalten und per Link oder QR-Code anmelden. Läuft Tailscale auf dem Gerät schon, erkennt Nido es von allein (`server/src/network/tailnet.ts`, `admin/src/tailnet.tsx`).
- Nido lässt Firewall, DNS und Routen des Geräts in Ruhe und meldet sich, bevor die Anmeldung bei Tailscale abläuft.
- `GET /api/reach` nennt Apps ihre Wege zum Server, zu Hause und unterwegs.
- **Sicherheit:** Zugriffe über Tailscale zählen immer als „unterwegs“, auch über IPv6. Sonst hätten dort die Regeln für zu Hause gegolten, zum Beispiel beim Öffnen von Türen (`server/src/core/util.ts`).
- `Dockerfile` bringt Tailscale mit. In `deploy/docker-compose.yml` muss dafür `/dev/net/tun` freigegeben werden.

## 2026-12-20 · Originale prüfen, bevor das Handy sie löscht

- `POST /api/photos/verify`: Der Server liest Original und alles, was dazugehört, von der Platte und vergleicht die Prüfsumme. Nur was heil ist, darf eine App auf dem Handy löschen. Die Antwort sagt auch, ob es ein aktuelles Foto-Backup gibt (`server/src/storage/photos.ts`).
- **Selbstreparatur:** Ist eine Datei am Server beschädigt und das Handy hat das Original noch, ersetzt es die kaputte Kopie.
- **Fehler behoben:** War die alte Datei eines Live-Videos oder einer Bearbeitung schon weg, wurde die neu hochgeladene gleich wieder gelöscht.

## 2026-12-20 · Fotoliste für Apps

- `GET /api/photos/changes`: Eine App holt nur, was sich seit dem letzten Mal geändert hat. Änderungen an Fotos, Favoriten und Teilen nummeriert die Datenbank selbst (`server/src/core/db.ts`, Tabelle `photo_log`).
- `PUT /api/photos/:id/poster`: Eine App liefert Standbild und Länge eines Videos, weil der Server Videos nicht öffnen kann. Damit haben Videos auch im Browser eine Vorschau (`server/src/storage/photos.ts`).
- `PATCH /api/photos/:id`: Beschreibung ändern.

## 2026-12-20 · Umzug aus Google Fotos

- **Import** von Exporten aus takeout.google.com, als ZIP-Dateien oder als Ordner auf dem Server. Übernimmt Originale, Alben, Favoriten, Datum, Ort, Beschreibung, Live-Videos und bei Google bearbeitete Fassungen (`server/src/storage/takeout.ts`, Adressen unter `/api/photos/import`).
- **Angaben richtig zugeordnet:** auch bei gekürzten Dateinamen, gleichnamigen Fotos und Exporten, die über mehrere ZIP-Dateien verteilt sind.
- **Ohne Doppelte:** Liegt ein Foto schon gleich gut oder besser auf dem Server, zum Beispiel vom iPhone, bleibt es bei dem. Abschaltbar.
- **Unterbrechbar:** Anhalten und Neustart des Servers machen nichts, der Import geht dort weiter. Was nicht übernommen wurde, steht namentlich in der Liste.
- Fotos haben eine Beschreibung, die Suche findet sie (`server/src/storage/photos.ts`, `server/src/core/db.ts`).
- Neue Abhängigkeit `yauzl` zum Lesen großer ZIP-Dateien. Ordnerauswahl liegt jetzt in `packages/ui`, große Uploads melden ihren Fortschritt (`packages/shared/src/client.ts`).

## 2026-12-20 · Foto-Backup auf ein zweites Ziel, frei einstellbar

- **Freiwillig:** In der Verwaltung unter *Sicherungen* einrichten oder „Brauche ich nicht“ wählen. Danach fragt Nido nicht mehr (`admin/src/photo-backup.tsx`).
- **Einstellbar:** Zielordner, was gesichert wird (Fotos, Dateien, weitere Ordner), täglich, wöchentlich oder nur von Hand, wie lange Gelöschtes bleibt, und eine monatliche Prüfung auf beschädigte Dateien.
- **Lesbar ohne Nido:** Im Ziel liegen normale Ordner, dazu Konten und Alben und eine Anleitung zum Wiederherstellen (`server/src/storage/mirror.ts`).
- **Vorsichtig:** Ist die Platte ausgesteckt, wird nichts geschrieben. Fehlt am Original plötzlich mehr als die Hälfte, entfernt das Backup nichts und fragt nach.
- **Zurückholen:** Fehlende und beschädigte Dateien kommen mit einem Klick an ihren alten Platz, auch auf einem neu aufgesetzten Server.
- **Fehler behoben:** War die Platte mit den Fotos nicht eingehängt, hielt Nido alle Fotos für gelöscht und vergaß dabei auch Alben und Favoriten. Jetzt bleibt 30 Tage alles eingetragen, und es gibt eine Meldung (`server/src/storage/photos.ts`).
- `deploy/docker-compose.yml`: Beispiel für den Zielordner.

## 2026-12-20 · Alben und Favoriten mit Apps abgleichen

- `GET` und `POST /api/photos/sync`: Eine App holt ihre Alben und Favoriten und schickt nur, was sich geändert hat. Fotos stehen darin mit ihrer Prüfsumme, so erkennt sie auch eine frisch installierte App (`server/src/storage/photos.ts`, `server/src/api/api.ts`).
- Alben haben eine Art (in der Mediathek behalten oder ins Album verschieben) und ein festes Titelbild. Das Titelbild gilt auch im Browser (`server/src/core/db.ts`).
- Nach dem Einspielen einer Sicherung vergleichen die Apps von vorn. Was in der Sicherung fehlt, wird so ergänzt statt gelöscht (`server/src/core/backup.ts`, `server/src/main.ts`).

## 2026-12-20 · Fotos: Live Photos, RAW und bearbeitete Fassungen

- **Teile eines Fotos:** Das Video eines Live Photos, die RAW-Datei zum JPEG und die bearbeitete Fassung liegen neben ihrem Foto und zählen nicht als eigene Fotos. Zu sehen ist die bearbeitete Fassung, das Original bleibt erhalten. Endgültig löschen entfernt alles zusammen (`PUT /api/photos/parts/:kind`, `server/src/storage/photos.ts`, Tabelle `photo_parts` in `server/src/core/db.ts`).
- **RAW-Formate** DNG, CR2, CR3, NEF, ARW, RAF, ORF und RW2. Die Vorschau kommt aus dem JPEG, das in der Datei steckt. Dazu HIF, TIFF und 3GP.
- **Nichts doppelt übertragen:** `POST /api/photos/have` beantwortet auch, welche Teile schon da sind. So lädt eine neu installierte App nichts noch einmal hoch.
- **Fehler behoben:** Zwei gleiche Dateien, die im selben Moment ankamen, wurden doppelt abgelegt.
- **QR-Code zum Koppeln** enthält die Prüfsumme des Server-Zertifikats. Damit erkennt eine App, ob wirklich dieser Server antwortet (`server/src/main.ts`, `server/src/api/api.ts`).

## 2026-12-19 · Ordner sortiert

- `apps/server` heißt jetzt `server`, `apps/admin` heißt `admin`. Einen Ordner `apps` gibt es hier nicht mehr, weil die Apps in eigenen Repos liegen.
- `server/src` ist nach Aufgaben unterteilt: `api`, `home`, `storage`, `network`, `core`. Am Verhalten ändert sich nichts.
- `Nido Server starten.cmd` liegt jetzt in `deploy`.
- `package-lock.json`: Einträge der ausgezogenen Apps entfernt.
- `Dockerfile`, `package.json`, `admin/tsconfig.json`: Pfade angepasst.
