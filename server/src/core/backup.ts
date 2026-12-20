import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { bad, errText, notFound } from './util.ts';

const NAME = /^nido-\d{4}-\d\d-\d\d(-\d{6})?\.db$/;
/** Sichert die Konfiguration (Geräte, Konten, Szenen, Alben …), nicht die Fotos und Dateien selbst */
export class Backups {
  private dir: string; private cfg: Config; private db: Db;
  constructor(cfg: Config, db: Db) { this.cfg = cfg; this.db = db; this.dir = join(cfg.dataDir, 'backups'); mkdirSync(this.dir, { recursive: true }); }
  list() { return readdirSync(this.dir).filter((n) => NAME.test(n)).sort().reverse().map((name) => { const s = statSync(join(this.dir, name)); return { name, size: s.size, at: s.mtimeMs }; }); }
  create(manual: boolean, extra: string) {
    const d = new Date(), p = (n: number) => String(n).padStart(2, '0');
    const name = `nido-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}${manual ? `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}` : ''}.db`, f = join(this.dir, name);
    if (existsSync(f)) return name;
    this.db.run('VACUUM INTO ?', f);
    if (extra) try { mkdirSync(extra, { recursive: true }); copyFileSync(f, join(extra, name)); } catch (e) { throw bad(`Gesichert, aber die Kopie nach ${extra} ging nicht: ${errText(e)}`); }
    for (const b of this.list().slice(14)) rmSync(join(this.dir, b.name));
    return name;
  }
  file(name: string) { const f = join(this.dir, name); if (!NAME.test(name) || !existsSync(f)) throw notFound('Sicherung nicht gefunden'); return f; }
  /** Wird beim nächsten Start eingespielt, dann ist die Datenbank sicher geschlossen */
  restore(name: string) {
    const f = this.file(name), t = new DatabaseSync(f, { readOnly: true });
    try { if ((t.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check !== 'ok') throw bad('Diese Sicherung ist beschädigt'); } finally { t.close(); }
    copyFileSync(f, join(this.cfg.dataDir, 'restore.db'));
  }
}
export function applyRestore(dataDir: string) {
  const r = join(dataDir, 'restore.db'), db = join(dataDir, 'nido.db');
  if (!existsSync(r)) return false;
  if (existsSync(db)) renameSync(db, join(dataDir, `nido-vor-ruecksicherung-${Date.now()}.db`));
  for (const x of ['-wal', '-shm']) rmSync(db + x, { force: true });
  renameSync(r, db);
  console.log('Sicherung eingespielt.');
  return true;
}
