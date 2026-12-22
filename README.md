# Nido Server

Die Zentrale von Nido. Läuft per Docker zu Hause, zum Beispiel auf einem NAS oder Mini-PC, und kümmert sich um Geräte, Räume, Szenen, Abläufe, Fotos, Dateien und Medien. Keine Cloud, kein Konto bei uns.

Eingerichtet wird er im Browser über die Verwaltung. Die Apps liegen in eigenen Repos und reden über die API mit dem Server.

![Verwaltung](docs/bilder/verwaltung.png)

## Installieren

```
curl -fsSL https://nidohome.org/install.sh | sh
```

**Der Befehl geht erst, wenn die erste Version veröffentlicht ist** (siehe [Veröffentlichen](#veröffentlichen)). Noch einmal ausgeführt, aktualisiert er Nido.

| Gerät | So läuft Nido dort |
| --- | --- |
| Linux, NAS | Mit Docker. Fehlt Docker, bietet das Skript die Installation an, auf einem Synology-NAS verweist es auf „Container Manager“. Liegt in `~/nido`, als root in `/opt/nido`, bei Synology in `/volume1/docker/nido`. |
| Mac | Direkt, ohne Docker und ohne Adminrechte. Node.js steckt im Paket. Startet mit der Anmeldung von selbst. Liegt in `~/Library/Application Support/Nido`. |

Optionen kommen hinter `sh -s --`, zum Beispiel `… | sh -s -- --port=8090 --storage=/mnt/platte`. Alle zeigt `--help`, `--remove` entfernt Nido und lässt die Daten liegen.

## Aus dem Quellcode starten

Diese Repos müssen nebeneinander liegen:

```
nidohome/
├── nido-server/
├── nido-plugins/
├── nido-themes/
└── nido-app-desktop/     Dashboard und Web-Apps, einmal „npm run web“
```

**Mit Docker:**

```
cd deploy
docker compose -f docker-compose.yml -f bauen.yml up -d --build
```

**Ohne Docker** (braucht [Node.js 24](https://nodejs.org)):

```
npm ci --ignore-scripts
npm run build
npm start
```

Unter Windows geht auch ein Doppelklick auf `deploy/Nido Server starten.cmd`.

Danach `http://localhost:8080` öffnen, im Heimnetz `http://nido.local:8080`. Ohne smarte Geräte hilft das Plugin „Demo“ zum Ausprobieren.

## Aufbau

| Ordner | Inhalt |
| --- | --- |
| `server` | Der Server (Node.js, ohne Build-Schritt) |
| `admin` | Die Verwaltung im Browser |
| `packages/shared` | Typen der API, Verbindung zum Server |
| `packages/ui` | Gemeinsame Bausteine für die Oberfläche (Verwaltung und Web-Apps) |
| `deploy` | Installationsskript, Docker Compose, dazu optional Jellyfin und Samba |
| `scripts` | Mac-Paket bauen, fehlende Übersetzungen finden |

In `server/src`:

| Ordner | Inhalt |
| --- | --- |
| `api` | Schnittstelle für die Apps: HTTP und Live-Verbindung |
| `home` | Geräte, Räume, Szenen, Abläufe, Plugins |
| `storage` | Dateien, Fotos und Medien auf dem Speicher, dazu der verschlüsselte Tresor von Nido Passwords |
| `network` | Heimnetz, Nido Connect, Verknüpfung |
| `core` | Anmeldung, Datenbank, Einstellungen, Sicherung |

Die Oberflächen von Photos, Files, Media und Passwords liegen nicht hier, sondern in den App-Repos. Der Server verwaltet nur die Daten dazu. Den Tresor von Nido Passwords kann er nicht öffnen: Verschlüsselt wird auf den Geräten, der Schlüssel kommt nie zum Server.

`packages/` wird hier gepflegt. [nido-app-desktop](https://github.com/nidohome/nido-app-desktop) hat eine Kopie und holt sie mit `npm run sync:shared`.

## Einstellungen

| Variable | Bedeutung |
| --- | --- |
| `NIDO_PORT`, `NIDO_HTTPS_PORT` | Ports, sonst 8080 und 8443 |
| `NIDO_DATA` | Ordner für Datenbank und Einstellungen |
| `NIDO_PLUGINS` | Ordner mit den mitgelieferten Plugins |
| `NIDO_THEMES` | Ordner mit den mitgelieferten Themes |
| `NIDO_WEB` | Ordner mit gebauten Web-Apps aus nido-app-desktop. Ohne ihn liefert der Server nur die Verwaltung aus |

## Entwickeln

```
npm run dev                     Server, startet bei Änderungen neu
npm run dev -w @nido/admin      Verwaltung mit Live-Vorschau
npm test                        Tests
npm run typecheck               Typen prüfen
```

## Foto-Backup

Freiwillig, einzustellen in der Verwaltung unter *Sicherungen*. Nido kopiert Fotos und Dateien auf eine zweite Platte oder ein eingebundenes anderes NAS. Ziel, Umfang, Zeitplan, Aufbewahrung und Prüfung sind wählbar. Wer schon anders sichert, lässt es aus.

- Im Ziel liegen normale Ordner und Dateien, dazu eine Anleitung zum Wiederherstellen.
- Auf Wunsch verschlüsselt, mit eigenem Passwort und Ersatzcode. Dann sind auch Namen, Alben und Konten nicht lesbar. Sichtbar bleiben Anzahl, ungefähre Größe und Zeitpunkt der Dateien. Einschalten, Ausschalten und ein neues Passwort gehen jederzeit, Vorhandenes stellt Nido beim nächsten Lauf um.
- Verschlüsselt wird jede Datei einzeln mit AES-256-GCM, das Passwort schützt scrypt. Das Format steht in `server/src/storage/vault.ts`. `Nido-Backup öffnen.html` auf der Platte öffnet alles im Browser, ohne Nido und ohne Internet.
- Den Schlüssel merkt sich der Server in `backup-key.json` im Datenordner. Er steht in keiner Sicherung der Datenbank. Ein neu aufgesetzter Server fragt nach dem Passwort.
- Ist die Platte nicht da, schreibt Nido nichts und versucht es jede Stunde wieder.
- Fehlt am Original plötzlich mehr als die Hälfte, entfernt das Backup nichts, bis jemand entscheidet.

## Nido AI

In der Verwaltung unter *Nido AI*. Ein Sprachmodell, das komplett zu Hause rechnet: Es schaltet Geräte und schlägt Abläufe vor, wenn man es in eigenen Worten sagt („Mach es im Wohnzimmer gemütlich“). Im Dashboard gibt es dafür „Frag Nido“ unter der Begrüßung.

- Rechenprogramm ist llama.cpp, die Modelle sind Qwen3 in drei Größen (1,8 GB, 2,5 GB und 5 GB). Beides lädt Nido erst, wenn ein Admin es ausdrücklich möchte, prüft die Prüfsummen und legt es im Datenordner unter `ai/` ab. Danach braucht die KI kein Internet.
- Rechnen kann jedes Nido-Gerät im Zuhause. Nido zeigt alle gekoppelten Geräte mit Arbeitsspeicher und schlägt das stärkste vor, ein Mac mini mit Apple-Chip rechnet am schnellsten. Das Gerät mit den Räumen und Geräten fragt dann dort an. Gekoppelt wird wie beim Speicher, mit einem Code.
- Es gelten die Rechte der Person, die fragt. Türen öffnet Nido AI nie, abschließen schon. Das prüft Nido selbst im Code, nicht das Modell. Abläufe sind nur ein Vorschlag, bis man sie speichert.
- Mit `NIDO_AI_URL` lässt sich statt des eigenen Rechenprogramms ein schon laufender llama.cpp-Server nutzen.

## Sprachen

Nido gibt es auf Deutsch und Englisch. Die Sprache stellt man in den Einstellungen ein: für das ganze Zuhause in der Verwaltung, für ein einzelnes Gerät in der Verwaltung oder im Dashboard. Ohne Wahl nimmt jedes Gerät die Sprache seines Browsers oder Systems. Fehlermeldungen kommen in der Sprache des Geräts zurück, Push-Mitteilungen in der Sprache, die das Handy beim Einschalten hatte.

Geschrieben wird überall auf Deutsch, der deutsche Text ist zugleich der Schlüssel: `t('Gerät entfernen')`, mit Platzhaltern `t('{0} Geräte', n)`. Die Übersetzungen liegen als einfache Liste „deutsch → übersetzt“ in Sprachdateien. Fehlt ein Eintrag, bleibt der deutsche Text stehen.

- `lang/en.json`: Server und Verwaltung
- `packages/ui/lang/en.json`: gemeinsame Bausteine wie Anmelden und Mitteilungen
- `nido-app-desktop/apps/<App>/lang/en.json`: Dashboard, Photos, Files, Media, Control
- `nido-plugins/<erweiterung>/lang/en.json`: je Erweiterung, auch für ihre Fehlermeldungen
- Themes bringen Name und Beschreibung im Manifest unter `i18n` mit

Fehlende Übersetzungen findet `node scripts/i18n.mjs lang/en.json admin/src`. Eine weitere Sprache braucht einen Eintrag in `packages/shared/src/i18n.ts` und je eine Datei `xx.json` neben den `en.json`.

## VPN von unterwegs

In der Verwaltung unter *Von unterwegs*, Abschnitt WireGuard. Der Server ist selbst der VPN-Server, kein fremder Dienst ist beteiligt. Pro Handy wählt man, was durch den Tunnel geht:

- **Alles über Zuhause**: Das ganze Handy surft über den eigenen Anschluss, auch IPv6. Namen fragt es beim eigenen Router. Im fremden WLAN sieht niemand, was aufgerufen wird.
- **Ganzes Heimnetz**: Nido, Router, Drucker und NAS sind erreichbar, das übrige Internet geht direkt.
- **Nur Nido**: nur der Nido Server.

Für die ersten beiden leitet der Server weiter (Linux, `iptables`, `ip_forward` muss an sein, Docker macht das meist schon). Jedes Handy darf nur so weit, wie es eingerichtet ist, auch wenn jemand am Handy seinen Tunnel ändert. Dazu braucht es eine Portfreigabe für UDP im Router und eine DynDNS-Adresse. Am iPhone schaltet „Bei Bedarf aktivieren“ in der WireGuard-App den Tunnel überall ein außer im eigenen WLAN, unter Android „Durchgehend aktives VPN“. Die Verwaltung zeigt das nach dem QR-Code Schritt für Schritt.

## Veröffentlichen

1. Als Secret `NIDO_REPOS_TOKEN` ein GitHub-Token mit Lesezugriff auf nido-plugins, nido-themes und nido-app-desktop hinterlegen, solange diese Repos privat sind.
2. `VERSION` in `server/src/core/config.ts` setzen und ein passendes Tag pushen, zum Beispiel `v0.1.0`. GitHub testet, baut und startet das Image einmal zur Probe. Danach liegen das Image `nido-server` und das Mac-Paket `nido-mac` bei ghcr.io.
3. Beim ersten Mal beide Pakete auf GitHub öffentlich stellen. Der Quellcode des Servers ist darin für jeden lesbar, auch wenn das Repo privat bleibt.
4. `deploy/install.sh` in das Repo nido-website kopieren, damit es unter `nidohome.org/install.sh` liegt.

## Updates und Mitteilungen

In der Verwaltung unter *Einstellungen*. Nido fragt zweimal am Tag bei GitHub nach einer neuen Version (abschaltbar) und installiert sie per Knopf oder nachts. Im Docker-Container übernimmt das der Update-Helfer aus `deploy/docker-compose.yml`, auf dem Mac `install.sh`, aus dem Quellcode `git` und `npm`. Vor jedem Update legt Nido eine Sicherung an.

Push-Mitteilungen laufen über Web Push direkt vom Server zum Push-Dienst des Browsers, verschlüsselt und ohne Vermittler. Das braucht eine sichere Verbindung: `localhost`, Tailscale oder ein anderes gültiges Zertifikat. Auf dem iPhone geht es mit Nido als Web-App auf dem Home-Bildschirm.

## Themes

In der Verwaltung unter *Aussehen*. Ein Theme ist CSS mit Bildern und Schriften und darf das Aussehen aller Oberflächen frei ändern. JavaScript und Dateien aus dem Internet sind nicht erlaubt. Mitgeliefert werden die Themes aus dem Repo nido-themes, dort steht auch, wie man eigene baut. Eigene liegen im Datenordner unter `themes/`.

## Platten und RAID

In der Verwaltung unter *Speicher* stehen alle Nido-Geräte im Zuhause, jedes mit seinen Schächten, Platten und Speicherverbünden.

- Erkannt wird Linux-RAID (Synology, QNAP, UGREEN, Asustor, TerraMaster und die meisten Homeserver), Synology SHR, ZFS und Btrfs über mehrere Platten. Dazu einzelne Platten, USB-Platten und Netzwerkfreigaben.
- Alles kommt aus `/sys` und `/proc`. Das sieht auch der Docker-Container ohne Sonderrechte. Für ZFS braucht es zusätzlich das Programm `zpool`.
- Die Zahl der Schächte kommt aus dem Modell. Kennt Nido es nicht, zählt es die Platten und man trägt die richtige Zahl selbst ein.
- Jeder Ordner zeigt, auf welchem Verbund er liegt, wie viel frei ist und wie viele Platten ausfallen dürfen.
- Fehlt eine Platte, fällt ein Verbund aus oder wird eine Platte heißer als 60 °C, meldet Nido das einmal. Wird ein Verbund wiederhergestellt, warten Fotosuche und Foto-Backup, bis er fertig ist.
- Andere Nido-Geräte findet der Server im Heimnetz (mDNS, Kennung im TXT-Eintrag). In ihre Platten schaut er erst nach dem Koppeln mit einem Code vom anderen Gerät. Gekoppelte Geräte sehen nur Platten und RAID, keine Dateien. Das verknüpfte Nido Speicher ist ohne Code dabei.
- Der Schalter *Beispielgeräte zeigen* blendet ein Synology mit SHR, ein UGREEN mitten in der Wiederherstellung und einen Homeserver mit ZFS ein. Sie laufen durch denselben Lesecode wie ein echtes Gerät (`server/src/storage/hardware-demo.ts`).

## Sicherheit

- Es gibt keine Standard-Passwörter. Ohne PIN macht Nido keine Tür auf.
- Jedes Gerät hat seinen eigenen Zugang und lässt sich in der Verwaltung sperren.
- Im Heimnetz läuft Nido über HTTP, verschlüsselt über `https://nido.local:8443` mit eigenem Zertifikat.
- Die Ports 8080 und 8443 nie im Router freigeben. Für unterwegs gibt es in der Verwaltung Nido Connect (Port 8444, nur für Nido-Apps mit eigenem Schlüssel), Tailscale (ohne Portfreigabe) und WireGuard für Geübte. Foto-Links lassen sich dort auch öffentlich machen, erreichbar ist dann nur die Gästeseite.

## Stand

Automatische Tests laufen durch. Das Installationsskript ist auf einem Mac getestet, mit nachgeahmtem Download-Server. Der Docker-Weg darin lief nur mit nachgeahmtem Docker. Docker, Tailscale, Nido Connect und echte Geräte sind noch nicht getestet. Platten und RAID sind nur mit nachgebauten Systemdateien getestet, noch nicht auf einem echten NAS.

## Lizenz

[AGPL-3.0](LICENSE), © 2026 Mio und Sandro. Jeder darf Nido nutzen, ändern und weitergeben. Wer eine geänderte Fassung weitergibt oder für andere betreibt, muss seinen Code ebenfalls offenlegen. Fremde Bausteine behalten ihre eigene Lizenz. Name und Logo gehören nicht dazu.
