import { createReadStream, createWriteStream, existsSync, mkdirSync, promises as fs, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { type Readable, Transform } from 'node:stream';
import { basename, dirname, extname, join, sep } from 'node:path';
import type { FileEntry, NidoUser, StorageSource } from '@nido/shared';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import { HttpError, bad, forbidden, notFound, secret, sha, uid } from '../core/util.ts';

export const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.heic': 'image/heic', '.heif': 'image/heif',
  '.dng': 'image/x-adobe-dng', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.aac': 'audio/aac',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.csv': 'text/plain; charset=utf-8', '.json': 'text/plain; charset=utf-8',
  '.zip': 'application/zip', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm'
};
export const mimeOf = (name: string) => MIME[extname(name).toLowerCase()] || 'application/octet-stream';

const MARK = '.nido-speicher', OWN = 'Nido', TRASH = '.nido-trash', TMP = '.nido-tmp', SHARED = 'Gemeinsam', DOCS = 'Dateien';
const inside = (root: string, p: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

/** Ein einzelner Datei- oder Ordnername. Fängt auch Windows-Tricks ab (Punkt am Ende, Alternate Data Streams, CON …). */
export function cleanName(n: string): string {
  const s = n.normalize('NFC').trim();
  if (!s || s.length > 200 || s === '.' || s === '..' || /[\\/:*?"<>|\x00-\x1f]/.test(s) || /[. ]$/.test(s) || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) throw bad(`Unerlaubter Name: ${n.slice(0, 60)}`);
  return s;
}
const splitRel = (rel: string) => rel.split('/').filter(Boolean).map((s) => {
  if (s === '.' || s === '..' || /[\\:\x00-\x1f]/.test(s) || /[. ]$/.test(s)) throw bad('Unerlaubter Pfad');
  return s;
});

interface Root { id: string; name: string; dir: string; source: StorageSource; writable: boolean; own: boolean }
interface TrashRow { id: string; source: string; rel: string; name: string; dir: number; size: number; user_id: string; at: number }
interface ShareRow { id: string; source: string; rel: string; name: string; user_id: string; expires: number; created: number }

export class Storage {
  db: Db; private cfg: Config;
  constructor(cfg: Config, db: Db) {
    this.cfg = cfg; this.db = db;
    if (!this.sources().length) {
      const path = join(cfg.dataDir, 'speicher');
      mkdirSync(path, { recursive: true });
      db.put('storage', { id: 'intern', name: 'Nido-Speicher', path, writable: true, uses: ['photos', 'files', 'media'], access: ['*'], primary: true } satisfies StorageSource);
      this.mark(this.source('intern'));
    }
  }
  sources() { return this.db.list<StorageSource>('storage'); }
  source(id: string) { const s = this.sources().find((x) => x.id === id); if (!s) throw notFound('Speicherquelle nicht gefunden'); return s; }
  primary() {
    const s = this.sources().find((x) => x.primary);
    if (!s || !existsSync(s.path)) throw new HttpError(503, 'Der Speicher ist gerade nicht erreichbar');
    if (!this.real(s)) throw new HttpError(503, 'Im Speicherordner liegt nicht der Speicher von Nido. Ist die Platte eingehängt?');
    return s;
  }
  // Ein Zeichen im Hauptspeicher. Ist die Platte nicht eingehängt, gibt es den Ordner oft trotzdem, nur leer.
  // Ohne das Zeichen hielte Nido alles für gelöscht und schriebe neue Fotos auf das falsche Laufwerk.
  mark(s: StorageSource) { writeFileSync(join(s.path, MARK), JSON.stringify({ id: s.id })); this.db.set('storage.mark', s.id); }
  /** Hat dieser Hauptspeicher schon sein Zeichen? */
  marked(s: StorageSource) { return this.db.get('storage.mark', '') === s.id; }
  real(s: StorageSource) { if (!s.primary || !this.marked(s)) return true; try { return JSON.parse(readFileSync(join(s.path, MARK), 'utf8')).id === s.id; } catch { return false; } }
  /** Jemand bestätigt: Das ist der richtige Ordner, auch wenn er leer ist */
  confirm(id: string) { const s = this.source(id); if (!existsSync(s.path)) throw bad('Dieser Ordner ist nicht erreichbar'); if (s.primary) this.mark(s); return s; }
  async withStatus(): Promise<StorageSource[]> {
    return Promise.all(this.sources().map(async (s) => {
      try { const f = await fs.statfs(s.path); return { ...s, online: true, foreign: !this.real(s), free: f.bavail * f.bsize, total: f.blocks * f.bsize }; }
      catch { return { ...s, online: false }; }
    }));
  }
  async save(b: Partial<StorageSource>, id?: string) {
    const old = id ? this.source(id) : undefined;
    const s: StorageSource = { id: id || uid(), name: b.name ?? old?.name ?? 'Speicher', path: b.path ?? old?.path ?? '', writable: b.writable ?? old?.writable ?? false, uses: b.uses ?? old?.uses ?? [], access: b.access ?? old?.access ?? [], primary: b.primary ?? old?.primary ?? false };
    const st = await fs.stat(s.path).catch(() => null);
    if (!st?.isDirectory()) throw bad('Diesen Ordner kann Nido nicht öffnen. Stimmt der Pfad, und ist das NAS an?');
    const real = realpathSync(s.path), data = realpathSync(this.cfg.dataDir);
    // Sonst ließen sich Datenbank und Schlüssel über „Dateien“ herunterladen
    if (s.id !== 'intern' && (inside(real, data) || inside(data, real))) throw bad('Nidos eigener Datenordner kann keine Speicherquelle sein');
    if (s.primary) {
      const probe = join(s.path, `.nido-test-${secret(4)}`);
      try { await fs.writeFile(probe, ''); await fs.rm(probe); } catch { throw bad('In diesen Ordner darf Nido nicht schreiben'); }
      for (const o of this.sources()) if (o.primary && o.id !== s.id) this.db.put('storage', { ...o, primary: false });
    } else if (old?.primary) throw bad('Wähle zuerst eine andere Quelle als Hauptspeicher');
    this.db.put('storage', s);
    if (s.primary) this.mark(s);
    return s;
  }
  remove(id: string) {
    const s = this.source(id);
    if (s.primary) throw bad('Der Hauptspeicher lässt sich nicht entfernen');
    this.db.drop('storage', id);
    this.db.run('DELETE FROM photos WHERE source = ?', id);
    this.db.run('DELETE FROM media WHERE source = ?', id);
  }
  canUse(u: NidoUser, s: StorageSource) { return u.role === 'admin' || (u.role === 'member' && (s.access.includes('*') || s.access.includes(u.id))); }

  /** Fester Ordnername je Benutzer, bleibt auch nach Umbenennen gleich */
  folderOf(u: NidoUser) {
    const key = `folder:${u.id}`, old = this.db.get<string>(key, '');
    if (old) return old;
    const base = u.name.normalize('NFC').replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'Person';
    const used = new Set(this.db.all<{ data: string }>("SELECT data FROM kv WHERE key LIKE 'folder:%'").map((r) => String(JSON.parse(r.data)).toLowerCase()).concat(SHARED.toLowerCase()));
    let name = base; for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} ${i}`;
    this.db.set(key, name);
    return name;
  }
  ownerOfFolder(folder: string) {
    return this.db.all<{ key: string; data: string }>("SELECT key, data FROM kv WHERE key LIKE 'folder:%'").find((r) => JSON.parse(r.data) === folder)?.key.slice(7);
  }
  photoDir(u: NidoUser, d: Date) { return [OWN, this.folderOf(u), String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0')].join('/'); }

  // ---- Pfade ----
  roots(u: NidoUser): Root[] {
    if (u.role !== 'admin' && u.role !== 'member') return [];
    const p = this.primary();
    const own = (id: string, name: string, ...parts: string[]): Root => {
      const dir = join(p.path, OWN, ...parts);
      mkdirSync(dir, { recursive: true });
      return { id, name, dir, source: p, writable: true, own: true };
    };
    return [own('me', 'Meine Dateien', this.folderOf(u), DOCS), own('shared', 'Gemeinsam', SHARED),
      ...this.sources().filter((s) => s.id !== 'intern' && s.uses.includes('files') && this.canUse(u, s) && existsSync(s.path)).map((s) => ({ id: s.id, name: s.name, dir: s.path, source: s, writable: s.writable, own: false }))];
  }
  /** „wurzel/ordner/datei“ → echter Pfad. Folgt Verknüpfungen und prüft danach, ob das Ziel wirklich noch drin liegt. */
  resolve(u: NidoUser, p: string) {
    const [rid, ...rest] = splitRel(p);
    const root = this.roots(u).find((r) => r.id === rid);
    if (!root) throw notFound('Ordner nicht gefunden');
    const real = realpathSync(root.dir), full = join(real, ...rest);
    let probe = full;
    while (!existsSync(probe)) probe = dirname(probe);
    const target = realpathSync(probe);
    if (!inside(real, target)) throw forbidden('Dieser Pfad liegt außerhalb der Freigabe');
    if (!root.own) {
      const top = target.slice(real.length).split(sep).filter(Boolean)[0]?.toLowerCase() ?? rest[0]?.toLowerCase();
      const asked = rest[0]?.toLowerCase();
      for (const t of [top, asked]) if (t === OWN.toLowerCase() || t === TRASH || t === TMP) throw notFound('Ordner nicht gefunden');
    }
    return { root, full, rest, exists: probe === full };
  }
  private rel(s: StorageSource, full: string) {
    const base = realpathSync(s.path);
    return full.slice(base.length).split(sep).filter(Boolean).join('/');
  }

  async list(u: NidoUser, p: string): Promise<FileEntry[]> {
    const { root, full, rest } = this.resolve(u, p);
    const items = await fs.readdir(full, { withFileTypes: true }).catch(() => { throw notFound('Ordner nicht gefunden'); });
    const out = await Promise.all(items.map(async (i): Promise<FileEntry | null> => {
      if (i.name.startsWith('.') || i.name === 'Thumbs.db' || i.name === 'desktop.ini' || i.name.startsWith('@eaDir') || i.isSymbolicLink()) return null;
      if (!root.own && !rest.length && i.name.toLowerCase() === OWN.toLowerCase()) return null;
      const st = await fs.stat(join(full, i.name)).catch(() => null);
      return st && { name: i.name, path: [root.id, ...rest, i.name].join('/'), dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs, mime: st.isDirectory() ? undefined : mimeOf(i.name), writable: root.writable };
    }));
    return out.filter((x) => x !== null).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, 'de', { numeric: true }));
  }
  async search(u: NidoUser, q: string): Promise<FileEntry[]> {
    const want = q.toLowerCase(), out: FileEntry[] = [], queue = this.roots(u).map((r) => r.id), end = Date.now() + 5000;
    while (queue.length && out.length < 200 && Date.now() < end) {
      for (const e of await this.list(u, queue.shift()!).catch(() => [])) { if (e.name.toLowerCase().includes(want)) out.push(e); if (e.dir) queue.push(e.path); }
    }
    return out;
  }
  private needWrite(r: Root) { if (!r.writable) throw forbidden('Diesen Ordner darf Nido nur lesen. Schreibrecht gibt der Admin unter Speicher.'); }

  async mkdir(u: NidoUser, p: string, name: string) {
    const { root, full, exists } = this.resolve(u, p); this.needWrite(root);
    if (!exists) throw notFound('Ordner nicht gefunden');
    await fs.mkdir(join(full, cleanName(name))).catch((e) => { throw e.code === 'EEXIST' ? bad('Das gibt es schon') : e; });
  }
  async move(u: NidoUser, from: string, toDir: string, name: string) {
    const a = this.resolve(u, from), b = this.resolve(u, toDir); this.needWrite(a.root); this.needWrite(b.root);
    if (!a.rest.length || !a.exists || !b.exists) throw notFound();
    const dest = join(b.full, cleanName(name));
    if (inside(a.full, dest) && dest !== a.full) throw bad('Ein Ordner passt nicht in sich selbst');
    if (existsSync(dest) && dest.toLowerCase() !== a.full.toLowerCase()) throw bad('Am Ziel gibt es das schon');
    await moveAny(a.full, dest);
  }
  /** Nimmt einen Upload an: erst in eine Zwischendatei, dann ein einziger Schritt. Abgebrochenes landet nie im Ordner. */
  receive(req: IncomingMessage, s: StorageSource) { return this.store(req, s, Number(req.headers['content-length'] || NaN)); }
  async store(req: Readable, s: StorageSource, want = NaN) {
    const dir = join(s.path, TMP); await fs.mkdir(dir, { recursive: true });
    const tmp = join(dir, uid()), h = createHash('sha256'); let size = 0;
    const f = await fs.statfs(s.path).catch(() => null);
    // Nie ganz volllaufen lassen, sonst bleibt das Gerät selbst stehen
    if (f && (want || 0) > f.bavail * f.bsize - Math.min(5e9, f.blocks * f.bsize * 0.02)) throw new HttpError(507, 'Auf dem Speicher ist nicht genug Platz');
    try {
      await pipeline(req, new Transform({ transform(c, _e, cb) { h.update(c); size += c.length; cb(null, c); } }), createWriteStream(tmp));
      if (Number.isFinite(want) && size !== want) throw bad('Der Upload ist unvollständig');
    } catch (e) { await fs.rm(tmp, { force: true }); throw e; }
    return { tmp, hash: h.digest('hex'), size };
  }
  async put(u: NidoUser, p: string, name: string, req: IncomingMessage) {
    const { root, full, exists } = this.resolve(u, p); this.needWrite(root);
    const clean = cleanName(name);
    if (!exists) throw notFound('Ordner nicht gefunden');
    const { tmp, size } = await this.receive(req, root.source);
    const dest = await freeName(full, clean);
    await fs.rename(tmp, dest);
    return { name: basename(dest), size };
  }

  // ---- Papierkorb ----
  async trash(u: NidoUser, p: string) {
    const { root, full, rest, exists } = this.resolve(u, p); this.needWrite(root);
    if (!exists || !rest.length) throw notFound();
    const st = await fs.stat(full), id = uid(), dir = join(root.source.path, TRASH);
    await fs.mkdir(dir, { recursive: true });
    const rel = this.rel(root.source, full);
    await fs.rename(full, join(dir, id));
    this.db.run('INSERT INTO file_trash (id, source, rel, name, dir, size, user_id, at) VALUES (?,?,?,?,?,?,?,?)', id, root.source.id, rel, basename(full), st.isDirectory() ? 1 : 0, st.size, u.id, Date.now());
  }
  trashList(u: NidoUser) { return this.db.all<TrashRow>('SELECT * FROM file_trash WHERE user_id = ? ORDER BY at DESC', u.id).map((r) => ({ id: r.id, name: r.name, dir: r.dir === 1, size: r.size, at: r.at })); }
  private trashRow(u: NidoUser, id: string) { const r = this.db.one<TrashRow>('SELECT * FROM file_trash WHERE id = ? AND user_id = ?', id, u.id); if (!r) throw notFound(); return r; }
  async restore(u: NidoUser, id: string) {
    const r = this.trashRow(u, id), s = this.source(r.source), dest = join(s.path, ...r.rel.split('/'));
    await fs.mkdir(dirname(dest), { recursive: true });
    await fs.rename(join(s.path, TRASH, r.id), await freeName(dirname(dest), r.name));
    this.db.run('DELETE FROM file_trash WHERE id = ?', id);
  }
  async purge(u: NidoUser, id: string) {
    const r = this.trashRow(u, id);
    await fs.rm(join(this.source(r.source).path, TRASH, r.id), { recursive: true, force: true });
    this.db.run('DELETE FROM file_trash WHERE id = ?', id);
  }
  async purgeOld(days = 30) {
    for (const r of this.db.all<TrashRow>('SELECT * FROM file_trash WHERE at < ?', Date.now() - days * 86400000)) {
      const s = this.sources().find((x) => x.id === r.source);
      if (s && !existsSync(s.path)) continue; // NAS aus: später noch einmal
      if (s) await fs.rm(join(s.path, TRASH, r.id), { recursive: true, force: true });
      this.db.run('DELETE FROM file_trash WHERE id = ?', r.id);
    }
  }

  // ---- Links teilen ----
  async share(u: NidoUser, p: string, hours: number) {
    const { root, full, exists, rest } = this.resolve(u, p);
    if (!exists || !rest.length || !(await fs.stat(full)).isFile()) throw bad('Teilen geht nur mit einzelnen Dateien');
    const token = secret(24), id = uid(), expires = Date.now() + hours * 3600000;
    this.db.run('INSERT INTO shares (id, hash, source, rel, name, user_id, expires, created) VALUES (?,?,?,?,?,?,?,?)', id, sha(token), root.source.id, this.rel(root.source, full), basename(full), u.id, expires, Date.now());
    return { id, path: `/s/${token}`, expires };
  }
  shares(u: NidoUser) { return this.db.all<ShareRow>('SELECT id, name, expires, created FROM shares WHERE user_id = ? AND expires > ? ORDER BY created DESC', u.id, Date.now()).map((r) => ({ ...r })); }
  unshare(u: NidoUser, id: string) { if (!this.db.run('DELETE FROM shares WHERE id = ? AND user_id = ?', id, u.id).changes) throw notFound(); }
  openShare(token: string) {
    const r = this.db.one<ShareRow>('SELECT * FROM shares WHERE hash = ? AND expires > ?', sha(token), Date.now());
    const s = r && this.sources().find((x) => x.id === r.source);
    if (!r || !s) throw notFound('Dieser Link ist abgelaufen oder falsch');
    const base = realpathSync(s.path), full = join(base, ...r.rel.split('/'));
    if (!existsSync(full) || !inside(base, realpathSync(full))) throw notFound('Die Datei gibt es nicht mehr');
    return { full, name: r.name };
  }
}

export async function freeName(dir: string, name: string) {
  const ext = extname(name), stem = name.slice(0, name.length - ext.length);
  let p = join(dir, name);
  for (let i = 2; existsSync(p); i++) p = join(dir, `${stem} (${i})${ext}`);
  return p;
}
async function moveAny(a: string, b: string) {
  try { await fs.rename(a, b); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    await fs.cp(a, b, { recursive: true, errorOnExist: true, force: false });
    await fs.rm(a, { recursive: true });
  }
}

/** Datei senden, mit Teilabruf (Spulen in Videos) und sicherer Anzeige */
export async function sendFile(req: IncomingMessage, res: ServerResponse, full: string, o: { name?: string; mime?: string; download?: boolean; cache?: string } = {}) {
  const st = await fs.stat(full).catch(() => null);
  if (!st?.isFile()) throw notFound('Datei nicht gefunden');
  const name = o.name || basename(full), mime = o.mime || mimeOf(name);
  // Fremde HTML-/SVG-Dateien nie im Browser ausführen, sie liefen sonst mit deiner Anmeldung
  const show = !o.download && /^(image\/(?!svg)|video\/|audio\/|application\/pdf|text\/plain)/.test(mime);
  const h: Record<string, string | number> = {
    'Content-Type': show ? mime : 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes',
    'Content-Security-Policy': mime === 'application/pdf' ? "default-src 'none'; object-src 'self'; plugin-types application/pdf; style-src 'unsafe-inline'" : "sandbox; default-src 'none'; media-src 'self'; img-src 'self'; style-src 'unsafe-inline'",
    'Cache-Control': o.cache || 'private, max-age=0, must-revalidate', ETag: `"${st.size}-${Math.round(st.mtimeMs)}"`,
    'Content-Disposition': `${show ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`
  };
  if (req.headers['if-none-match'] === h.ETag) { res.writeHead(304, h).end(); return; }
  let start = 0, end = st.size - 1, code = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); } else start = Math.max(0, st.size - Number(m[2]));
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }).end(); return; }
    code = 206; h['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  }
  h['Content-Length'] = st.size ? end - start + 1 : 0;
  res.writeHead(code, h);
  if (req.method === 'HEAD' || !st.size) { res.end(); return; }
  await pipeline(createReadStream(full, { start, end }), res).catch(() => {}); // Abbruch durch den Browser ist normal
}

/** Dateien der eigenen Web-Apps */
export async function sendStatic(req: IncomingMessage, res: ServerResponse, full: string, immutable: boolean) {
  const st = await fs.stat(full).catch(() => null);
  if (!st?.isFile()) throw notFound();
  const etag = `"${st.size}-${Math.round(st.mtimeMs)}"`;
  const h = { 'Content-Type': mimeOf(full), ETag: etag, 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, h).end(); return; }
  res.writeHead(200, { ...h, 'Content-Length': st.size });
  if (req.method === 'HEAD') { res.end(); return; }
  await pipeline(createReadStream(full), res).catch(() => {});
}
