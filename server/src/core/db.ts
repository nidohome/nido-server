import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

type Param = string | number | bigint | null | Uint8Array;

/** Dünne Hülle um SQLite. Objekte liegen als JSON in der Spalte `data`. */
export class Db {
  readonly sql: DatabaseSync;
  readonly file: string;
  constructor(dataDir: string) {
    this.file = join(dataDir, 'nido.db');
    this.sql = new DatabaseSync(this.file);
    this.sql.exec(`
      PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 4000;
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS objects (kind TEXT NOT NULL, id TEXT NOT NULL, pos INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL, PRIMARY KEY (kind, id));
      CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, role TEXT NOT NULL, color TEXT NOT NULL,
        rooms TEXT NOT NULL DEFAULT '[]', expires INTEGER, pass TEXT, pin TEXT, home INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device TEXT NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS direct_keys (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, fp TEXT NOT NULL UNIQUE, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, user TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, remote INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, level TEXT NOT NULL, text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, source TEXT NOT NULL, rel TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, hash TEXT,
        taken INTEGER NOT NULL, width INTEGER NOT NULL DEFAULT 0, height INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL, mtime INTEGER NOT NULL,
        lat REAL, lon REAL, camera TEXT, owner TEXT NOT NULL DEFAULT '', thumb INTEGER NOT NULL DEFAULT 0, deleted INTEGER, UNIQUE (source, rel));
      CREATE INDEX IF NOT EXISTS photos_taken ON photos (taken DESC);
      CREATE INDEX IF NOT EXISTS photos_hash ON photos (hash);
      CREATE TABLE IF NOT EXISTS photo_parts (photo_id TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, rel TEXT NOT NULL, hash TEXT NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (photo_id, kind));
      CREATE TABLE IF NOT EXISTS mirror_files (path TEXT PRIMARY KEY, origin TEXT NOT NULL, rel TEXT NOT NULL, size INTEGER NOT NULL, mtime REAL NOT NULL, hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS photo_purged (owner TEXT NOT NULL, hash TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (owner, hash));
      CREATE TABLE IF NOT EXISTS favorites (user_id TEXT NOT NULL, photo_id TEXT NOT NULL, PRIMARY KEY (user_id, photo_id));
      CREATE TABLE IF NOT EXISTS albums (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner TEXT NOT NULL, shared TEXT NOT NULL DEFAULT '[]', updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS album_photos (album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE, photo_id TEXT NOT NULL, PRIMARY KEY (album_id, photo_id));
      CREATE TABLE IF NOT EXISTS file_trash (id TEXT PRIMARY KEY, source TEXT NOT NULL, rel TEXT NOT NULL, name TEXT NOT NULL, dir INTEGER NOT NULL, size INTEGER NOT NULL, user_id TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS shares (id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, source TEXT NOT NULL, rel TEXT NOT NULL, name TEXT NOT NULL, user_id TEXT NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS photo_links (id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL, album_id TEXT REFERENCES albums(id) ON DELETE CASCADE, name TEXT NOT NULL, pass TEXT,
        download INTEGER NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL, views INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS photo_link_uploads (link_id TEXT NOT NULL REFERENCES photo_links(id) ON DELETE CASCADE, photo_id TEXT NOT NULL, PRIMARY KEY (link_id, photo_id));
      CREATE TABLE IF NOT EXISTS photo_link_items (link_id TEXT NOT NULL REFERENCES photo_links(id) ON DELETE CASCADE, photo_id TEXT NOT NULL, PRIMARY KEY (link_id, photo_id));
      CREATE TABLE IF NOT EXISTS media (id TEXT PRIMARY KEY, source TEXT NOT NULL, rel TEXT NOT NULL, data TEXT NOT NULL, UNIQUE (source, rel));
      CREATE TABLE IF NOT EXISTS progress (user_id TEXT NOT NULL, media_id TEXT NOT NULL, sec REAL NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, media_id));
    `);
    // Später dazugekommene Spalten
    this.column('albums', 'mode', "TEXT NOT NULL DEFAULT 'keep'");
    this.column('albums', 'cover', 'TEXT');
    this.column('photos', 'caption', 'TEXT');
    this.column('photos', 'duration', 'REAL');
    this.column('photo_links', 'look', 'INTEGER NOT NULL DEFAULT 1'); this.column('photo_links', 'upload', 'INTEGER NOT NULL DEFAULT 0');
    this.column('photo_links', 'tv', 'TEXT'); this.column('photo_link_uploads', 'by', 'TEXT');
    this.column('photo_links', 'max_bytes', 'INTEGER NOT NULL DEFAULT 0'); this.column('photo_links', 'used', 'INTEGER NOT NULL DEFAULT 0');
    this.column('photos', 'broken', 'INTEGER NOT NULL DEFAULT 0');
    // Seit wann die Datei auf der Platte fehlt, 0 = ist da
    this.column('photos', 'missing', 'INTEGER NOT NULL DEFAULT 0');
    // Was sich an Fotos geändert hat, fortlaufend nummeriert. So holt eine App nur das Neue statt jedes Mal die ganze Liste.
    // Als Trigger, damit keine Stelle im Code es vergessen kann. Löschen und neu einfügen statt „OR REPLACE“: Das würde eine Regel der auslösenden Anweisung überschreiben.
    const log = (id: string) => `BEGIN DELETE FROM photo_log WHERE photo_id = ${id}; INSERT INTO photo_log (photo_id, owner) SELECT id, owner FROM photos WHERE id = ${id}; END`;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS photo_log (rev INTEGER PRIMARY KEY AUTOINCREMENT, photo_id TEXT NOT NULL UNIQUE, owner TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS log_photo_new AFTER INSERT ON photos ${log('new.id')};
      CREATE TRIGGER IF NOT EXISTS log_photo_set AFTER UPDATE ON photos ${log('new.id')};
      CREATE TRIGGER IF NOT EXISTS log_photo_gone AFTER DELETE ON photos BEGIN DELETE FROM photo_log WHERE photo_id = old.id; INSERT INTO photo_log (photo_id, owner) VALUES (old.id, old.owner); END;
      CREATE TRIGGER IF NOT EXISTS log_fav_new AFTER INSERT ON favorites ${log('new.photo_id')};
      CREATE TRIGGER IF NOT EXISTS log_fav_gone AFTER DELETE ON favorites WHEN EXISTS (SELECT 1 FROM photos WHERE id = old.photo_id) ${log('old.photo_id')};
      CREATE TRIGGER IF NOT EXISTS log_part_new AFTER INSERT ON photo_parts ${log('new.photo_id')};
      CREATE TRIGGER IF NOT EXISTS log_part_set AFTER UPDATE ON photo_parts ${log('new.photo_id')};
    `);
    if (!this.one('SELECT 1 FROM photo_log LIMIT 1')) this.sql.exec('INSERT INTO photo_log (photo_id, owner) SELECT id, owner FROM photos');
  }
  private column(table: string, name: string, type: string) {
    if (!this.all<{ name: string }>(`PRAGMA table_info(${table})`).some((c) => c.name === name)) this.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
  all<T>(q: string, ...p: Param[]): T[] { return this.sql.prepare(q).all(...p) as T[]; }
  one<T>(q: string, ...p: Param[]): T | undefined { return this.sql.prepare(q).get(...p) as T | undefined; }
  run(q: string, ...p: Param[]) { return this.sql.prepare(q).run(...p); }

  get<T>(key: string, fallback: T): T {
    const r = this.one<{ data: string }>('SELECT data FROM kv WHERE key = ?', key);
    return r ? (JSON.parse(r.data) as T) : fallback;
  }
  set(key: string, value: unknown) {
    this.run('INSERT INTO kv (key, data) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET data = excluded.data', key, JSON.stringify(value));
  }
  list<T>(kind: string): T[] {
    return this.all<{ data: string }>('SELECT data FROM objects WHERE kind = ? ORDER BY pos, rowid', kind).map((r) => JSON.parse(r.data) as T);
  }
  put<T extends { id: string }>(kind: string, obj: T) {
    this.run('INSERT INTO objects (kind, id, data) VALUES (?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET data = excluded.data', kind, obj.id, JSON.stringify(obj));
  }
  drop(kind: string, id: string) { return this.run('DELETE FROM objects WHERE kind = ? AND id = ?', kind, id).changes > 0; }
  tx<T>(fn: () => T): T {
    this.sql.exec('BEGIN IMMEDIATE');
    try { const r = fn(); this.sql.exec('COMMIT'); return r; } catch (e) { this.sql.exec('ROLLBACK'); throw e; }
  }
  close() { this.sql.close(); }
}
