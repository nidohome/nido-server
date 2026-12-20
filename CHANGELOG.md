# Changelog

Was geändert wurde, warum und in welcher Datei. Neueste Einträge stehen oben.

---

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
