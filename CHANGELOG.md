# Changelog

Was geändert wurde, warum und in welcher Datei. Neueste Einträge stehen oben.

---

## 2026-12-19 · Ordner sortiert

- `apps/server` heißt jetzt `server`, `apps/admin` heißt `admin`. Einen Ordner `apps` gibt es hier nicht mehr, weil die Apps in eigenen Repos liegen.
- `server/src` ist nach Aufgaben unterteilt: `api`, `home`, `storage`, `network`, `core`. Am Verhalten ändert sich nichts.
- `Nido Server starten.cmd` liegt jetzt in `deploy`.
- `package-lock.json`: Einträge der ausgezogenen Apps entfernt.
- `Dockerfile`, `package.json`, `admin/tsconfig.json`: Pfade angepasst.
