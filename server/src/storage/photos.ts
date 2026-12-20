import { createHash } from 'node:crypto';
import { createReadStream, existsSync, promises as fs } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';
import { basename, dirname, extname, join } from 'node:path';
import exifr from 'exifr';
import sharp from 'sharp';
import type { Album, NidoUser, Photo, StorageSource } from '@nido/shared';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import type { Hub } from '../home/hub.ts';
import { type Storage, cleanName, freeName } from './storage.ts';
import { HttpError, bad, errText, forbidden, notFound, uid } from '../core/util.ts';

/** Rohdaten der Kamera. Die Vorschau kommt aus dem JPEG, das darin steckt. */
const RAW = new Set(['.dng', '.cr2', '.cr3', '.nef', '.arw', '.raf', '.orf', '.rw2']);
const IMG = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.heic', '.heif', '.hif', '.tif', '.tiff', ...RAW]);
const HEIC = new Set(['.heic', '.heif', '.hif']);
const VID = new Set(['.mp4', '.m4v', '.mov', '.webm', '.3gp']);
export const isImage = (n: string) => IMG.has(extname(n).toLowerCase()), isVideo = (n: string) => VID.has(extname(n).toLowerCase());
interface Row { missing?: number; broken?: number; duration?: number | null; caption?: string | null; id: string; source: string; rel: string; name: string; kind: 'photo' | 'video'; hash: string | null; taken: number; width: number; height: number; size: number; mtime: number; lat: number | null; lon: number | null; camera: string | null; owner: string; thumb: number; deleted: number | null; fav?: number; parts?: string | null }
/** Gehört zu einem Foto, ist aber keins für sich: Video eines Live Photos, RAW zum JPEG, bearbeitete Fassung */
export const PARTS = ['live', 'raw', 'edited'] as const;
export type PartKind = (typeof PARTS)[number];
interface PartRow { photo_id: string; kind: PartKind; source: string; rel: string; hash: string; size: number }
interface AlbumRow { id: string; name: string; owner: string; shared: string; updated: number; mode: 'keep' | 'move'; cover: string | null }
/** Änderungen einer App an eigenen Alben und Favoriten. Fotos stehen darin immer mit ihrer Prüfsumme. */
export interface AlbumChange { id?: string; key: string; name?: string; mode?: 'keep' | 'move'; /** leer = automatisch */ cover?: string; add: string[]; remove: string[] }
export interface SyncChange { epoch: string; favorites: { add: string[]; remove: string[] }; albums: AlbumChange[]; deleted: string[] }

sharp.cache({ memory: 48 }); sharp.concurrency(2);

/** Ändert sich, sobald die Vorschau eine andere ist */
const versionOf = (r: Row & { edited: string | null }) => `${r.mtime.toString(36)}${r.thumb}${r.edited?.slice(0, 8) ?? ''}`;

export class Photos {
  private db: Db; private hub: Hub; private st: Storage; private thumbs: string;
  private scanning: Promise<void> | null = null;
  progress = { done: 0, total: 0 };
  constructor(cfg: Config, hub: Hub, st: Storage) { this.db = hub.db; this.hub = hub; this.st = st; this.thumbs = join(cfg.dataDir, 'thumbs'); }

  // ---- Einlesen ----
  /** Während das Backup Fotos zurückholt, fehlt noch vieles. Dann nicht einlesen, sonst gälte es als gelöscht. */
  paused = () => false;
  scan() { if (this.paused()) return Promise.resolve(); return (this.scanning ??= this.doScan().catch((e) => console.error('Foto-Suche:', errText(e))).finally(() => { this.scanning = null; })); }
  private async doScan() {
    const jobs: Array<{ s: StorageSource; rel: string; size: number; mtime: number; old?: Row }> = [];
    for (const s of this.st.sources().filter((x) => x.uses.includes('photos'))) {
      // Ist das NAS aus, bleibt alles wie es ist; die Fotos gelten nicht als gelöscht
      if (!existsSync(s.path)) continue;
      const known = new Map(this.db.all<Row>('SELECT * FROM photos WHERE source = ?', s.id).map((r) => [r.rel, r])), seen = new Set<string>();
      const partRows = this.db.all<PartRow>('SELECT * FROM photo_parts WHERE source = ?', s.id), parts = new Set(partRows.map((r) => r.rel)), seenParts = new Set<string>();
      if (s.primary && !this.st.marked(s) && (!known.size || existsSync(join(s.path, '.nido-tmp')) || [...known.keys()].slice(0, 200).some((rel) => existsSync(join(s.path, ...rel.split('/')))))) this.st.mark(s);
      if (!this.st.real(s)) {
        if (!this.db.get(`photos.foreign:${s.id}`, false)) { this.db.set(`photos.foreign:${s.id}`, true); this.hub.notify('warn', `In „${s.name}“ liegt nicht mehr der Speicher von Nido. Ist die Platte eingehängt?`); }
        continue;
      }
      if (this.db.get(`photos.foreign:${s.id}`, false)) this.db.set(`photos.foreign:${s.id}`, false);
      let complete = true;
      const walk = async (dir: string, rel: string, depth: number) => {
        const items = await fs.readdir(dir, { withFileTypes: true }).catch(() => { complete = false; return []; });
        for (const i of items) {
          if (i.name.startsWith('.') || i.name.startsWith('@') || i.name.startsWith('#')) continue;
          const r = rel ? `${rel}/${i.name}` : i.name;
          if (i.isDirectory()) {
            // Auf demselben NAS liegen oft auch Filme, die gehören zu Nido Media
            if (s.uses.includes('media') && /^(filme|serien|movies|series|tv|tv shows|musik|music|videos?)$/i.test(i.name) && depth < 3) continue;
            // Nido/<Person>/Dateien und Nido/Gemeinsam gehören zu „Files“, nicht in die Mediathek
            const own = r.split('/');
            if (own[0] === 'Nido' && (own[1] === 'Gemeinsam' || (own.length === 3 && own[2] === 'Dateien'))) continue;
            if (depth < 20) await walk(join(dir, i.name), r, depth + 1);
            continue;
          }
          if (parts.has(r)) { seenParts.add(r); continue; }
          const ext = extname(i.name).toLowerCase();
          if (!i.isFile() || (!IMG.has(ext) && !VID.has(ext))) continue;
          const f = await fs.stat(join(dir, i.name)).catch(() => null);
          if (!f) continue;
          seen.add(r);
          const old = known.get(r);
          if (old?.missing) this.db.run('UPDATE photos SET missing = 0 WHERE id = ?', old.id);
          if (!old || old.size !== f.size || Math.abs(old.mtime - f.mtimeMs) > 2000) jobs.push({ s, rel: r, size: f.size, mtime: f.mtimeMs, old });
        }
      };
      await walk(s.path, '', 0);
      // Fehlt auf einmal fast alles, ist eher eine Platte nicht eingehängt als alles gelöscht. Dann bleiben Fotos und Alben 30 Tage eingetragen.
      // Gesicherte Fotos aus den Apps trägt Nido nie stillschweigend aus. Sie gelten als fehlend, dann schickt sie das Handy neu.
      const mine = (r: Row) => Boolean(r.owner && r.hash); let lost = 0;
      if (complete) {
        for (const [rel, r] of known) if (!seen.has(rel) && !r.deleted && mine(r)) {
          if (!r.missing) { this.db.run('UPDATE photos SET missing = ? WHERE id = ?', Date.now(), r.id); lost++; } else if (Date.now() - r.missing > 30 * 86400000) await this.forget(r.id);
        }
        for (const x of partRows) if (x.hash && !seenParts.has(x.rel)) this.db.run("UPDATE photo_parts SET hash = '' WHERE photo_id = ? AND kind = ?", x.photo_id, x.kind);
        if (lost) { this.hub.notify('warn', `In „${s.name}“ ${lost === 1 ? 'fehlt 1 gesichertes Foto' : `fehlen ${lost.toLocaleString('de-DE')} gesicherte Fotos`}. Was noch auf einem Handy ist, sichert Nido neu.`); this.changed(); }
      }
      const gone = [...known].filter(([rel, r]) => !seen.has(rel) && !r.deleted && !mine(r)).length, key = `photos.missing:${s.id}`, since = this.db.get(key, 0);
      if (gone > known.size / 2 && (gone > 20 || !seen.size)) {
        if (!since) { this.db.set(key, Date.now()); this.hub.notify('warn', `In „${s.name}“ fehlen plötzlich ${gone.toLocaleString('de-DE')} Fotos. Ist die Platte eingehängt?`); }
        if (Date.now() - (since || Date.now()) < 30 * 86400000) continue;
      } else if (since) this.db.set(key, 0);
      if (complete) for (const [rel, r] of known) if (!seen.has(rel) && !r.deleted && !mine(r)) await this.forget(r.id);
    }
    this.progress = { done: 0, total: jobs.length };
    if (!jobs.length) return;
    let next = 0;
    await Promise.all([0, 1].map(async () => {
      while (next < jobs.length) {
        const j = jobs[next++];
        try { await this.index(j.s, j.rel, j.size, j.mtime, j.old); } catch (e) { console.warn(`Foto ${j.rel}: ${errText(e)}`); }
        this.progress.done++;
        if (this.progress.done % 25 === 0) this.hub.emit({ type: 'photo-progress', ...this.progress });
      }
    }));
    this.hub.emit({ type: 'photo-progress', ...this.progress });
    this.hub.emit({ type: 'changed', what: 'photos' });
  }
  private async index(s: StorageSource, rel: string, size: number, mtime: number, old?: Row, hash?: string) {
    const full = join(s.path, ...rel.split('/')), name = basename(full), ext = extname(name).toLowerCase(), video = VID.has(ext);
    const id = old?.id || uid(), parts = rel.split('/');
    const owner = parts[0] === 'Nido' && s.primary ? this.st.ownerOfFolder(parts[1]) || '' : '';
    let taken = dateFromName(name) ?? mtime, width = 0, height = 0, lat: number | null = null, lon: number | null = null, camera: string | null = null, thumb = 0;
    if (!video) {
      const x = await exifr.parse(full, { gps: true, pick: ['DateTimeOriginal', 'CreateDate', 'Make', 'Model', 'GPSLatitude', 'GPSLongitude', 'GPSLatitudeRef', 'GPSLongitudeRef'] }).catch(() => null);
      const d = x?.DateTimeOriginal ?? x?.CreateDate;
      if (d instanceof Date && d.getTime() > 0) taken = d.getTime();
      if (Number.isFinite(x?.latitude) && Number.isFinite(x?.longitude) && (x.latitude || x.longitude)) { lat = x.latitude; lon = x.longitude; }
      if (x?.Model) camera = [x.Make && !String(x.Model).startsWith(x.Make) ? x.Make : '', x.Model].filter(Boolean).join(' ').slice(0, 80);
      try {
        const dim = await this.makeThumbs(full, ext, id);
        width = dim.width; height = dim.height; thumb = 1;
      } catch (e) { console.warn(`Vorschau ${rel}: ${errText(e)}`); }
    }
    this.db.run(`INSERT INTO photos (id, source, rel, name, kind, hash, taken, width, height, size, mtime, lat, lon, camera, owner, thumb) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT (source, rel) DO UPDATE SET hash=excluded.hash, taken=excluded.taken, width=excluded.width, height=excluded.height, size=excluded.size, mtime=excluded.mtime, lat=excluded.lat, lon=excluded.lon, camera=excluded.camera, owner=excluded.owner, thumb=excluded.thumb`,
      id, s.id, rel, name, video ? 'video' : 'photo', hash ?? null, Math.round(taken), width, height, size, Math.round(mtime), lat, lon, camera, owner, thumb);
    return id;
  }
  thumbPath(id: string, big: boolean) { return join(this.thumbs, id.slice(0, 2), `${id}-${big ? 'l' : 's'}.webp`); }
  private async makeThumbs(full: string, ext: string, id: string) {
    let input: string | Buffer = full;
    if (HEIC.has(ext)) {
      const convert = (await import('heic-convert')).default;
      input = Buffer.from(await convert({ buffer: await fs.readFile(full), format: 'JPEG', quality: 0.92 }));
    }
    if (RAW.has(ext)) input = await embeddedJpeg(full);
    const img = sharp(input, { failOn: 'none', limitInputPixels: 3e8 }).rotate();
    const meta = await sharp(input, { failOn: 'none', limitInputPixels: 3e8 }).metadata();
    await fs.mkdir(join(this.thumbs, id.slice(0, 2)), { recursive: true });
    await Promise.all([
      img.clone().resize(480, 480, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 74 }).toFile(this.thumbPath(id, false)),
      img.clone().resize(2048, 2048, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 84 }).toFile(this.thumbPath(id, true))
    ]);
    // heic-convert hat schon gedreht; sonst tauschen Hochkant-Bilder Breite und Höhe
    const turned = !HEIC.has(ext) && (meta.orientation || 1) >= 5;
    return { width: (turned ? meta.height : meta.width) || 0, height: (turned ? meta.width : meta.height) || 0 };
  }
  private async forget(id: string) {
    this.db.run('DELETE FROM photos WHERE id = ?', id); this.db.run('DELETE FROM photo_parts WHERE photo_id = ?', id); this.db.run('DELETE FROM favorites WHERE photo_id = ?', id); this.db.run('DELETE FROM album_photos WHERE photo_id = ?', id);
    await Promise.all([fs.rm(this.thumbPath(id, false), { force: true }), fs.rm(this.thumbPath(id, true), { force: true })]);
  }

  // ---- Wer darf was sehen ----
  /** Eigene Fotos, freigegebene Ordner und geteilte Alben. Private Fotos anderer sieht auch der Admin nicht. */
  visible(u: NidoUser) {
    if (u.role !== 'admin' && u.role !== 'member') return { sql: '0', p: [] as string[] };
    const src = this.st.sources().filter((s) => this.st.canUse(u, s)).map((s) => s.id);
    return { sql: `(p.owner = ? OR (p.owner = '' AND p.source IN (${src.map(() => '?').join(',') || "''"})))`, p: [u.id, ...src] };
  }
  private albumOk = `p.id IN (SELECT ap.photo_id FROM album_photos ap JOIN albums a ON a.id = ap.album_id, json_each(a.shared) j WHERE j.value = ? UNION SELECT ap.photo_id FROM album_photos ap JOIN albums a ON a.id = ap.album_id WHERE a.owner = ?)`;
  private toPhoto(r: Row): Photo {
    return { id: r.id, name: r.name, kind: r.kind, takenAt: r.taken, width: r.width, height: r.height, size: r.size, lat: r.lat ?? undefined, lon: r.lon ?? undefined, camera: r.camera ?? undefined, favorite: Boolean(r.fav), caption: r.caption ?? undefined, duration: r.duration ?? undefined, ownerId: r.owner, hasThumb: r.thumb === 1, deletedAt: r.deleted ?? undefined, parts: r.parts ? (r.parts.split(',') as PartKind[]) : undefined };
  }
  list(u: NidoUser, f: { before?: number; limit?: number; q?: string; favorites?: boolean; album?: string; trash?: boolean; kind?: string }): Photo[] {
    const where: string[] = [], p: Array<string | number> = [u.id];
    if (f.album) { this.album(u, f.album); where.push('p.id IN (SELECT photo_id FROM album_photos WHERE album_id = ?)'); p.push(f.album); }
    else { const v = this.visible(u); where.push(v.sql); p.push(...v.p); }
    where.push(f.trash ? 'p.deleted IS NOT NULL' : 'p.deleted IS NULL');
    if (f.favorites) where.push('fv.photo_id IS NOT NULL');
    if (f.kind === 'video' || f.kind === 'photo') { where.push('p.kind = ?'); p.push(f.kind); }
    if (f.before) { where.push('p.taken < ?'); p.push(f.before); }
    for (const w of (f.q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6)) {
      const m = MONTHS.findIndex((x) => x.startsWith(w) && w.length >= 3);
      if (/^(19|20)\d\d$/.test(w)) { where.push("strftime('%Y', p.taken / 1000, 'unixepoch', 'localtime') = ?"); p.push(w); }
      else if (m >= 0) { where.push("strftime('%m', p.taken / 1000, 'unixepoch', 'localtime') = ?"); p.push(String(m + 1).padStart(2, '0')); }
      else { where.push("(p.name LIKE ? ESCAPE '\\' OR p.camera LIKE ? ESCAPE '\\' OR p.rel LIKE ? ESCAPE '\\' OR p.caption LIKE ? ESCAPE '\\')"); const l = `%${w.replace(/[%_\\]/g, '\\$&')}%`; p.push(l, l, l, l); }
    }
    p.push(Math.min(f.limit || 300, 1000));
    return this.db.all<Row>(`SELECT p.*, fv.photo_id IS NOT NULL fav, (SELECT group_concat(kind) FROM photo_parts WHERE photo_id = p.id) parts FROM photos p LEFT JOIN favorites fv ON fv.photo_id = p.id AND fv.user_id = ? WHERE ${where.join(' AND ')} ORDER BY p.taken DESC, p.id LIMIT ?`, ...p).map((r) => this.toPhoto(r));
  }
  places(u: NidoUser) {
    const v = this.visible(u);
    return this.db.all<{ id: string; lat: number; lon: number }>(`SELECT p.id, p.lat, p.lon FROM photos p WHERE ${v.sql} AND p.deleted IS NULL AND p.lat IS NOT NULL ORDER BY p.taken DESC LIMIT 20000`, ...v.p).map((r) => ({ ...r }));
  }
  /** Zufällige Auswahl für die Diashow im Wand-Modus: nur freigegebene Alben, nie private Fotos */
  slideshow(u: NidoUser) {
    const v = u.role === 'wall' ? { sql: "p.id IN (SELECT ap.photo_id FROM album_photos ap JOIN albums a ON a.id = ap.album_id, json_each(a.shared) j WHERE j.value = ?)", p: [u.id] } : this.visible(u);
    return this.db.all<{ id: string }>(`SELECT p.id FROM photos p WHERE ${v.sql} AND p.deleted IS NULL AND p.thumb = 1 ORDER BY random() LIMIT 100`, ...v.p).map((r) => r.id);
  }
  private row(u: NidoUser, id: string): Row {
    const v = this.visible(u), wall = u.role === 'guest';
    const r = wall ? undefined : this.db.one<Row>(`SELECT p.* FROM photos p WHERE p.id = ? AND (${v.sql} OR ${this.albumOk})`, id, ...v.p, u.id, u.id);
    if (!r) throw notFound('Foto nicht gefunden');
    return r;
  }
  file(u: NidoUser, id: string) { const r = this.row(u, id); return { full: join(this.st.source(r.source).path, ...r.rel.split('/')), name: r.name, row: r }; }
  part(u: NidoUser, id: string, kind: PartKind) {
    const r = this.row(u, id), x = this.db.one<PartRow>('SELECT * FROM photo_parts WHERE photo_id = ? AND kind = ?', r.id, kind);
    if (!x) throw notFound('Diese Fassung gibt es nicht');
    return { full: join(this.st.source(x.source).path, ...x.rel.split('/')), name: basename(x.rel) };
  }
  thumb(u: NidoUser, id: string, big: boolean) { const r = this.row(u, id); if (!r.thumb) throw notFound('Keine Vorschau'); return this.thumbPath(id, big); }

  // ---- Hochladen ----
  /** Welche Teile schon da sind, als „Art:Prüfsumme des Fotos:Prüfsumme des Teils“. Spart erneutes Hochladen nach einer Neuinstallation. */
  haveParts(u: NidoUser, keys: string[]) {
    return keys.filter((k) => { const [kind, of, hash] = k.split(':'); const x = this.db.one<PartRow>('SELECT x.* FROM photo_parts x JOIN photos p ON p.id = x.photo_id WHERE x.kind = ? AND p.hash = ? AND x.hash = ? AND p.owner = ?', kind, of || '', hash || '', u.id); return x && hash && this.there(x); });
  }
  /** Legt einen Teil neben sein Foto. `of` ist die Prüfsumme des Fotos, das vorher hochgeladen sein muss. */
  uploadPart(u: NidoUser, kind: PartKind, of: string, name: string, req: IncomingMessage) { return this.takePart(u, kind, of, name, req, Number(req.headers['content-length'] || NaN)); }
  async takePart(u: NidoUser, kind: PartKind, of: string, name: string, data: Readable, want = NaN) {
    const ext = extname(cleanName(name)).toLowerCase();
    if (!(kind === 'raw' ? RAW.has(ext) : kind === 'live' ? VID.has(ext) : IMG.has(ext) || VID.has(ext))) throw bad('Dieses Dateiformat kennt Nido Photos nicht');
    const find = () => this.db.one<Row>('SELECT * FROM photos WHERE hash = ? AND owner = ?', of, u.id);
    const missing = () => new HttpError(409, 'Das Foto dazu fehlt noch');
    const before = find();
    if (!before) throw missing();
    const s = this.st.source(before.source), { tmp, hash, size } = await this.st.store(data, s, want);
    return this.once(`${before.id}:${kind}`, async () => { try {
      const r = find(), old = r && this.db.one<PartRow>('SELECT * FROM photo_parts WHERE photo_id = ? AND kind = ?', r.id, kind);
      if (!r) throw missing();
      if (old?.hash === hash && this.there(old)) { await fs.rm(tmp, { force: true }); return { id: r.id, duplicate: true }; }
      const relDir = r.rel.split('/').slice(0, -1).join('/'), dir = join(s.path, ...relDir.split('/'));
      const dest = await freeName(dir, `${basename(r.rel, extname(r.rel))}${kind === 'edited' ? ' (bearbeitet)' : ''}${ext}`), rel = `${relDir}/${basename(dest)}`;
      // Erst eintragen, dann ablegen: Sonst könnte das Einlesen die Datei dazwischen für ein eigenes Foto halten
      this.db.run('INSERT INTO photo_parts (photo_id, kind, source, rel, hash, size) VALUES (?,?,?,?,?,?) ON CONFLICT (photo_id, kind) DO UPDATE SET source=excluded.source, rel=excluded.rel, hash=excluded.hash, size=excluded.size', r.id, kind, s.id, rel, hash, size);
      try { await fs.rename(tmp, dest); } catch (e) {
        if (old) this.db.run('UPDATE photo_parts SET rel = ?, hash = ?, size = ? WHERE photo_id = ? AND kind = ?', old.rel, old.hash, old.size, r.id, kind);
        else this.db.run('DELETE FROM photo_parts WHERE photo_id = ? AND kind = ?', r.id, kind);
        throw e;
      }
      if (old && old.rel !== rel) await fs.rm(join(s.path, ...old.rel.split('/')), { force: true });
      // Zu sehen ist immer die bearbeitete Fassung, das Original bleibt daneben liegen
      if (kind === 'edited' && IMG.has(ext)) try {
        const d = await this.makeThumbs(dest, ext, r.id);
        this.db.run('UPDATE photos SET width = ?, height = ?, thumb = 1 WHERE id = ?', d.width, d.height, r.id);
      } catch (e) { console.warn(`Vorschau ${rel}: ${errText(e)}`); }
      this.changed();
      return { id: r.id, duplicate: false, size };
    } catch (e) { await fs.rm(tmp, { force: true }); throw e; } });
  }
  /** Wie viel Platz die eigenen Fotos belegen, samt Live-Video, RAW und bearbeiteter Fassung */
  space(u: NidoUser) {
    const sum = { photos: { count: 0, bytes: 0 }, videos: { count: 0, bytes: 0 }, trash: { count: 0, bytes: 0 } };
    for (const r of this.db.all<{ kind: string; gone: number; n: number; bytes: number }>(`SELECT kind, deleted IS NOT NULL gone, COUNT(*) n, SUM(size + COALESCE((SELECT SUM(size) FROM photo_parts WHERE photo_id = photos.id), 0)) bytes
      FROM photos WHERE owner = ? GROUP BY kind, gone`, u.id)) { const x = r.gone ? sum.trash : r.kind === 'video' ? sum.videos : sum.photos; x.count += r.n; x.bytes += r.bytes; }
    return sum;
  }
  /** Davon hat jemand hier absichtlich endgültig gelöscht */
  purged(u: NidoUser, hashes: string[]) { return hashes.filter((h) => this.db.one('SELECT 1 FROM photo_purged WHERE owner = ? AND hash = ?', u.id, h) && !this.db.one('SELECT 1 FROM photos WHERE owner = ? AND hash = ?', u.id, h)); }
  /** Doch wieder sichern */
  unpurge(u: NidoUser, hashes: string[]) { for (const h of hashes) this.db.run('DELETE FROM photo_purged WHERE owner = ? AND hash = ?', u.id, h); }
  have(u: NidoUser, hashes: string[]) { return hashes.filter((h) => this.db.all<Row>('SELECT * FROM photos WHERE hash = ? AND owner = ? AND broken = 0', h, u.id).some((r) => this.there(r))); }
  /** Liegt die Datei wirklich auf der Platte? Ist der Speicher gerade weg, bleibt es bei dem, was bekannt ist. */
  private there(r: { source: string; rel: string }) { const s = this.st.sources().find((x) => x.id === r.source); return !s || !existsSync(s.path) || !this.st.real(s) || existsSync(join(s.path, ...r.rel.split('/'))); }
  /** Immer nur einer gleichzeitig je Schlüssel. Sonst legen zwei gleiche Uploads im selben Moment dieselbe Datei doppelt ab. */
  private locks = new Map<string, Promise<unknown>>();
  private async once<T>(key: string, work: () => Promise<T>): Promise<T> {
    const mine = (this.locks.get(key) || Promise.resolve()).catch(() => {}).then(work);
    this.locks.set(key, mine);
    try { return await mine; } finally { if (this.locks.get(key) === mine) this.locks.delete(key); }
  }
  async upload(u: NidoUser, name: string, takenAt: number | undefined, req: IncomingMessage) {
    const clean = cleanName(name), ext = extname(clean).toLowerCase();
    if (!IMG.has(ext) && !VID.has(ext)) throw bad('Dieses Dateiformat kennt Nido Photos nicht');
    const s = this.st.primary(), { tmp, hash, size } = await this.st.receive(req, s);
    return this.once(`${u.id}:${hash}`, () => this.keep(u, s, clean, takenAt, tmp, hash, size));
  }
  /**
   * Übernimmt ein Foto aus einem Import samt Angaben, die nicht in der Datei stehen.
   * `skipSame`: Liegt dasselbe Foto schon mindestens so groß da (zum Beispiel vom iPhone gesichert), bleibt es bei dem. `better` sagt das.
   */
  async take(u: NidoUser, name: string, data: Readable, m: { taken?: number; lat?: number; lon?: number; caption?: string; skipSame: boolean; /** erwartete Größe, falls bekannt */ size?: number }) {
    const ext = extname(name).toLowerCase();
    if (!IMG.has(ext) && !VID.has(ext)) throw bad('Dieses Dateiformat kennt Nido Photos nicht');
    const clean = safeName(name), s = this.st.primary(), { tmp, hash, size } = await this.st.store(data, s, m.size);
    return this.once(`${u.id}:${hash}`, async () => {
      const dated = IMG.has(ext) && (await exifr.parse(tmp, ['DateTimeOriginal', 'CreateDate']).then((x) => Boolean(x?.DateTimeOriginal ?? x?.CreateDate), () => false));
      const twin = m.skipSame && IMG.has(ext) ? await this.same(u, clean, tmp, hash, size) : null;
      const r = twin ? { id: twin, duplicate: true } : await this.keep(u, s, clean, m.taken, tmp, hash, size);
      if (twin) await fs.rm(tmp, { force: true });
      const row = this.db.one<Row>('SELECT * FROM photos WHERE id = ?', r.id)!;
      // Steht in der Datei kein Datum, oder wurde es bei Google geändert: deren Angabe nehmen. Kleine Abweichungen sind nur Zeitzonen.
      if (!r.duplicate && m.taken !== undefined && (!dated || Math.abs(row.taken - m.taken) > 86400000)) this.db.run('UPDATE photos SET taken = ? WHERE id = ?', m.taken, r.id);
      if (row.lat === null && m.lat !== undefined && m.lon !== undefined) this.db.run('UPDATE photos SET lat = ?, lon = ? WHERE id = ?', m.lat, m.lon, r.id);
      if (!row.caption && m.caption) this.db.run('UPDATE photos SET caption = ? WHERE id = ?', m.caption, r.id);
      return { id: r.id, hash: row.hash || '', duplicate: r.duplicate, better: Boolean(twin) };
    });
  }
  /** Dasselbe Foto in anderer Datei: gleicher Name, gleiche Sekunde, gleiche Kamera, und das vorhandene ist nicht kleiner */
  private async same(u: NidoUser, name: string, tmp: string, hash: string, size: number) {
    if (this.db.one('SELECT 1 FROM photos WHERE hash = ? AND owner = ?', hash, u.id)) return null;
    const x = await exifr.parse(tmp, ['DateTimeOriginal', 'Model']).catch(() => null), d = x?.DateTimeOriginal;
    if (!(d instanceof Date) || !x.Model) return null;
    const dim = await sharp(tmp, { failOn: 'none' }).metadata().catch(() => null), base = basename(name, extname(name)).toLowerCase(), px = (dim?.width || 0) * (dim?.height || 0);
    if (!px) return null;
    return this.db.all<Row>("SELECT * FROM photos WHERE owner = ? AND kind = 'photo' AND deleted IS NULL AND broken = 0 AND missing = 0 AND taken BETWEEN ? AND ?", u.id, d.getTime() - 1500, d.getTime() + 1500)
      .find((r) => basename(r.name, extname(r.name)).toLowerCase() === base && r.camera?.endsWith(String(x.Model)) && (r.width * r.height > px || (r.width * r.height === px && r.size >= size)))?.id ?? null;
  }
  private async keep(u: NidoUser, s: StorageSource, clean: string, takenAt: number | undefined, tmp: string, hash: string, size: number) {
    const ext = extname(clean).toLowerCase();
    const dup = this.db.one<Row>('SELECT * FROM photos WHERE hash = ? AND owner = ? ORDER BY broken, missing', hash, u.id);
    if (dup) {
      if (dup.broken || !this.there(dup)) {
        // Die Datei auf der Platte war beschädigt oder fehlt, hier kommt das heile Original
        const full = join(this.st.source(dup.source).path, ...dup.rel.split('/'));
        await fs.mkdir(dirname(full), { recursive: true }); await fs.rename(tmp, full);
        this.db.run('UPDATE photos SET broken = 0, missing = 0, size = ?, mtime = ? WHERE id = ?', size, Math.round((await fs.stat(full)).mtimeMs), dup.id);
        return { id: dup.id, duplicate: true };
      }
      await fs.rm(tmp, { force: true });
      return { id: dup.id, duplicate: true };
    }
    try {
      const x = VID.has(ext) ? null : await exifr.parse(tmp, ['DateTimeOriginal']).catch(() => null);
      const d = x?.DateTimeOriginal instanceof Date ? x.DateTimeOriginal : new Date(dateFromName(clean) ?? takenAt ?? Date.now());
      if (takenAt) await fs.utimes(tmp, new Date(), new Date(takenAt));
      const relDir = this.st.photoDir(u, d), dir = join(s.path, ...relDir.split('/'));
      await fs.mkdir(dir, { recursive: true });
      const dest = await freeName(dir, clean);
      await fs.rename(tmp, dest);
      const f = await fs.stat(dest), id = await this.index(s, `${relDir}/${basename(dest)}`, f.size, f.mtimeMs, undefined, hash);
      this.db.run('DELETE FROM photo_purged WHERE owner = ? AND hash = ?', u.id, hash);
      this.changed();
      return { id, duplicate: false, size };
    } catch (e) { await fs.rm(tmp, { force: true }); throw e; }
  }
  private timer: NodeJS.Timeout | null = null;
  /** Während eines Imports kommen Tausende Fotos. Dann seltener melden, sonst laden alle Apps ständig neu. */
  calm = false;
  private changed() { this.timer ??= setTimeout(() => { this.timer = null; this.hub.emit({ type: 'changed', what: 'photos' }); }, this.calm ? 10000 : 800); }

  favorite(u: NidoUser, ids: string[], on: boolean) {
    for (const id of ids) { this.row(u, id); if (on) this.db.run('INSERT OR IGNORE INTO favorites VALUES (?,?)', u.id, id); else this.db.run('DELETE FROM favorites WHERE user_id = ? AND photo_id = ?', u.id, id); }
    this.changed();
  }
  private mayDelete(u: NidoUser, r: Row) {
    if (r.owner === u.id) return;
    if (r.owner) throw forbidden('Das Foto gehört jemand anderem');
    if (!this.st.source(r.source).writable || u.role !== 'admin') throw forbidden('Diesen Ordner darf Nido nur lesen, das Original bleibt unverändert');
  }
  trash(u: NidoUser, ids: string[], on: boolean) {
    const rows = ids.map((id) => this.row(u, id)); rows.forEach((r) => this.mayDelete(u, r));
    for (const r of rows) this.db.run('UPDATE photos SET deleted = ? WHERE id = ?', on ? Date.now() : null, r.id);
    this.changed();
  }
  private async erase(r: Row) {
    const s = this.st.sources().find((x) => x.id === r.source);
    if (!s || !existsSync(s.path)) throw bad('Der Speicher ist gerade nicht erreichbar');
    for (const x of [r, ...this.db.all<PartRow>('SELECT * FROM photo_parts WHERE photo_id = ?', r.id)]) await fs.rm(join(s.path, ...x.rel.split('/')), { force: true });
    // Merken, dass es Absicht war. Sonst lüde das Handy, das das Foto noch hat, es gleich wieder hoch.
    if (r.owner && r.hash) this.db.run('INSERT OR REPLACE INTO photo_purged VALUES (?,?,?)', r.owner, r.hash, Date.now());
    await this.forget(r.id);
  }
  async purge(u: NidoUser, ids: string[]) {
    for (const id of ids) { const r = this.row(u, id); this.mayDelete(u, r); if (!r.deleted) throw bad('Endgültig löschen geht nur aus dem Papierkorb'); await this.erase(r); }
    this.changed();
  }
  async purgeOld(days = 30) { for (const r of this.db.all<Row>('SELECT * FROM photos WHERE deleted < ?', Date.now() - days * 86400000)) await this.erase(r).catch(() => {}); }

  // ---- Alben ----
  private album(u: NidoUser, id: string) {
    const a = this.db.one<AlbumRow>('SELECT * FROM albums WHERE id = ?', id);
    if (!a || (a.owner !== u.id && !(JSON.parse(a.shared) as string[]).includes(u.id))) throw notFound('Album nicht gefunden');
    return a;
  }
  albums(u: NidoUser): Album[] {
    return this.db.all<AlbumRow & { n: number; guests: number; auto: string | null; oname: string | null }>(`SELECT a.*, (SELECT name FROM users WHERE id = a.owner) oname,
      (SELECT count(*) FROM album_photos ap JOIN photos p ON p.id = ap.photo_id WHERE ap.album_id = a.id AND p.deleted IS NULL) n,
      (SELECT count(*) FROM album_photos ap JOIN photos p ON p.id = ap.photo_id WHERE ap.album_id = a.id AND p.deleted IS NULL AND p.owner NOT IN ('', a.owner)) guests,
      coalesce((SELECT p.id FROM album_photos ap JOIN photos p ON p.id = ap.photo_id WHERE ap.album_id = a.id AND p.deleted IS NULL AND p.thumb = 1 AND p.id = a.cover),
        (SELECT p.id FROM album_photos ap JOIN photos p ON p.id = ap.photo_id WHERE ap.album_id = a.id AND p.deleted IS NULL AND p.thumb = 1 ORDER BY p.taken DESC LIMIT 1)) auto
      FROM albums a WHERE a.owner = ? OR EXISTS (SELECT 1 FROM json_each(a.shared) WHERE value = ?) ORDER BY a.updated DESC`, u.id, u.id)
      .map((a) => ({ id: a.id, name: a.name, ownerId: a.owner, ownerName: a.oname || '', sharedWith: JSON.parse(a.shared), count: a.n, guests: a.guests, coverId: a.auto ?? undefined, updatedAt: a.updated }));
  }
  createAlbum(u: NidoUser, name: string) {
    const id = uid();
    this.db.run('INSERT INTO albums (id, name, owner, updated) VALUES (?,?,?,?)', id, name, u.id, Date.now());
    this.hub.emit({ type: 'changed', what: 'albums' });
    return { id };
  }
  updateAlbum(u: NidoUser, id: string, b: { name?: string; sharedWith?: string[]; add?: string[]; remove?: string[] }) {
    const a = this.album(u, id), mine = a.owner === u.id;
    if ((b.name || b.sharedWith) && !mine) throw forbidden('Das darf nur, wem das Album gehört');
    if (b.name) this.db.run('UPDATE albums SET name = ? WHERE id = ?', b.name, id);
    if (b.sharedWith) {
      const ok = new Set(this.hub.auth.users().filter((x) => x.role !== 'guest').map((x) => x.id));
      const now = b.sharedWith.filter((x) => ok.has(x) && x !== a.owner);
      this.db.run('UPDATE albums SET shared = ? WHERE id = ?', JSON.stringify(now), id);
      // Wer nicht mehr dabei ist, dessen Fotos sollen die anderen auch nicht mehr sehen
      for (const x of JSON.parse(a.shared) as string[]) if (!now.includes(x)) this.takeOut(id, x);
    }
    const v = this.visible(u);
    for (const pid of b.add || []) {
      // Nur was man selbst sehen darf, nicht was man nur über ein anderes Album sieht
      if (!this.db.one(`SELECT 1 FROM photos p WHERE p.id = ? AND ${v.sql}`, pid, ...v.p)) throw notFound('Foto nicht gefunden');
      this.db.run('INSERT OR IGNORE INTO album_photos VALUES (?,?)', id, pid);
    }
    for (const pid of b.remove || []) {
      const r = this.db.one<Row>('SELECT * FROM photos WHERE id = ?', pid);
      if (!mine && r?.owner !== u.id) throw forbidden('Du kannst nur deine eigenen Fotos herausnehmen');
      this.db.run('DELETE FROM album_photos WHERE album_id = ? AND photo_id = ?', id, pid);
    }
    this.db.run('UPDATE albums SET updated = ? WHERE id = ?', Date.now(), id);
    this.hub.emit({ type: 'changed', what: 'albums' });
  }
  // ---- Abgleich mit einer App ----
  /** Eigene Fotos, die seit `since` dazugekommen sind oder sich geändert haben, auch die im Papierkorb. `gone` gibt es nicht mehr. */
  changes(u: NidoUser, epoch: string, since: number, limit = 2000) {
    const reset = epoch !== this.epoch, from = reset ? 0 : since;
    const log = this.db.all<{ rev: number; photo_id: string }>('SELECT rev, photo_id FROM photo_log WHERE owner = ? AND rev > ? ORDER BY rev LIMIT ?', u.id, from, limit);
    if (!log.length) return { epoch: this.epoch, reset, rev: from, more: false, photos: [], gone: [] };
    const last = log[log.length - 1].rev;
    const rows = this.db.all<Row & { edited: string | null; editedRel: string | null; partGone: number }>(`SELECT p.*, fv.photo_id IS NOT NULL fav, (SELECT group_concat(kind) FROM photo_parts WHERE photo_id = p.id) parts, (SELECT hash FROM photo_parts WHERE photo_id = p.id AND kind = 'edited') edited, (SELECT rel FROM photo_parts WHERE photo_id = p.id AND kind = 'edited') editedRel, EXISTS (SELECT 1 FROM photo_parts WHERE photo_id = p.id AND hash = '') partGone
      FROM photo_log l JOIN photos p ON p.id = l.photo_id LEFT JOIN favorites fv ON fv.photo_id = p.id AND fv.user_id = ? WHERE l.owner = ? AND l.rev > ? AND l.rev <= ?`, u.id, u.id, from, last);
    const have = new Set(rows.map((r) => r.id));
    return {
      epoch: this.epoch, reset, rev: last, more: log.length === limit,
      // `missing`: Datei oder ein Teil davon fehlt hier, wer das Original hat, soll es neu schicken
      // `v` ändert sich, sobald die Vorschau eine andere ist
      photos: rows.map((r) => ({ ...this.toPhoto(r), hash: r.hash ?? undefined, missing: Boolean(r.missing || r.broken || r.partGone) || undefined, editedName: r.editedRel ? basename(r.editedRel) : undefined, v: versionOf(r) })),
      gone: log.filter((l) => !have.has(l.photo_id)).map((l) => l.photo_id)
    };
  }
  /**
   * Liest die Originale wirklich von der Platte und vergleicht sie mit ihrer Prüfsumme. Erst danach darf eine App das Original auf dem Handy löschen.
   * Zurück kommen nur Fotos, die heil und nicht im Papierkorb sind, samt der Teile, die ebenfalls heil daneben liegen.
   */
  async verify(u: NidoUser, hashes: string[]) {
    const safe: Array<{ hash: string; parts: string[] }> = [];
    // „kaputt“ nur, wenn es sicher ist. Ist die Platte gerade weg oder ein Lesefehler im Spiel, heißt es „weiß nicht“.
    const look = async (source: string, rel: string, hash: string): Promise<'heil' | 'kaputt' | 'weiß nicht'> => {
      const s = this.st.sources().find((x) => x.id === source), full = s && join(s.path, ...rel.split('/')); if (!full) return 'weiß nicht';
      try { const h = createHash('sha256'); for await (const c of createReadStream(full)) h.update(c as Buffer); return h.digest('hex') === hash ? 'heil' : 'kaputt'; }
      catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' && existsSync(dirname(full)) ? 'kaputt' : 'weiß nicht'; }
    };
    for (const hash of hashes) {
      const r = this.db.one<Row>('SELECT * FROM photos WHERE hash = ? AND owner = ? AND deleted IS NULL', hash, u.id);
      if (!r) continue;
      const main = await look(r.source, r.rel, hash);
      // Wer fragt, hat das Original noch. Ab jetzt gilt es als fehlend, dann schickt die App es neu und ersetzt die kaputte Datei.
      if (main === 'kaputt') this.db.run('UPDATE photos SET broken = 1 WHERE id = ?', r.id);
      if (main !== 'heil') continue;
      const parts: string[] = [];
      for (const p of this.db.all<PartRow>('SELECT * FROM photo_parts WHERE photo_id = ?', r.id)) {
        const x = await look(p.source, p.rel, p.hash);
        if (x === 'heil') parts.push(p.kind); else if (x === 'kaputt') this.db.run("UPDATE photo_parts SET hash = '' WHERE photo_id = ? AND kind = ?", r.id, p.kind);
      }
      safe.push({ hash, parts });
    }
    return safe;
  }
  /** Standbild und Länge eines Videos. Der Server selbst kann Videos nicht öffnen, die App schon. */
  async poster(u: NidoUser, id: string, duration: number | undefined, req: IncomingMessage) {
    const r = this.db.one<Row>("SELECT * FROM photos WHERE id = ? AND owner = ? AND kind = 'video'", id, u.id);
    if (!r) throw notFound('Video nicht gefunden');
    if (!(Number(req.headers['content-length']) <= 8e6)) throw bad('Das Standbild ist zu groß');
    const { tmp } = await this.st.receive(req, this.st.source(r.source));
    try {
      const d = await this.makeThumbs(tmp, '.jpg', id).catch(() => { throw bad('Das ist kein Bild'); });
      this.db.run('UPDATE photos SET thumb = 1, width = ?, height = ?, duration = COALESCE(?, duration) WHERE id = ?', r.width || d.width, r.height || d.height, duration ?? null, id);
      this.changed();
    } finally { await fs.rm(tmp, { force: true }); }
  }
  describe(u: NidoUser, id: string, caption: string) {
    if (!this.db.run('UPDATE photos SET caption = ? WHERE id = ? AND owner = ?', caption || null, id, u.id).changes) throw notFound('Foto nicht gefunden');
    this.changed();
  }
  /** Ändert sich nur, wenn eine Sicherung eingespielt wurde. Dann vergleicht eine App von vorn, statt Fehlendes zu löschen. */
  private get epoch() { let e = this.db.get('photos.epoch', ''); if (!e) { e = uid(); this.db.set('photos.epoch', e); } return e; }
  /** Eigene Alben und Favoriten. Nur eigene Fotos, denn nur die kennt die App an ihrer Prüfsumme. */
  syncState(u: NidoUser) {
    const mine = 'p.owner = ? AND p.hash IS NOT NULL', photos = new Map<string, string[]>();
    for (const r of this.db.all<{ album_id: string; hash: string }>(`SELECT DISTINCT ap.album_id, p.hash FROM album_photos ap JOIN albums a ON a.id = ap.album_id JOIN photos p ON p.id = ap.photo_id WHERE a.owner = ? AND ${mine}`, u.id, u.id)) {
      const l = photos.get(r.album_id); if (l) l.push(r.hash); else photos.set(r.album_id, [r.hash]);
    }
    return {
      epoch: this.epoch,
      favorites: this.db.all<{ hash: string }>(`SELECT DISTINCT p.hash FROM favorites f JOIN photos p ON p.id = f.photo_id WHERE f.user_id = ? AND ${mine}`, u.id, u.id).map((r) => r.hash),
      albums: this.db.all<AlbumRow & { chash: string | null }>('SELECT a.*, (SELECT hash FROM photos WHERE id = a.cover AND owner = a.owner) chash FROM albums a WHERE a.owner = ? ORDER BY a.rowid', u.id)
        .map((a) => ({ id: a.id, name: a.name, mode: a.mode, cover: a.chash ?? '', photos: photos.get(a.id) || [] }))
    };
  }
  /** Übernimmt Änderungen einer App. `missing` sind Fotos, die es hier nicht (mehr) gibt. */
  syncApply(u: NidoUser, c: SyncChange) {
    if (c.epoch !== this.epoch) throw new HttpError(409, 'Der Server hat eine Sicherung eingespielt');
    const missing = new Set<string>(), ids: Record<string, string> = {};
    const of = (h: string) => { const l = this.db.all<{ id: string }>('SELECT id FROM photos WHERE hash = ? AND owner = ?', h, u.id).map((r) => r.id); if (!l.length) missing.add(h); return l; };
    this.db.tx(() => {
      for (const h of c.favorites.add) for (const id of of(h).slice(0, 1)) this.db.run('INSERT OR IGNORE INTO favorites VALUES (?,?)', u.id, id);
      for (const h of c.favorites.remove) for (const id of of(h)) this.db.run('DELETE FROM favorites WHERE user_id = ? AND photo_id = ?', u.id, id);
      for (const a of c.albums) {
        let id = a.id;
        // Inzwischen woanders gelöscht: nicht wieder anlegen, das klärt der nächste Abgleich
        if (id && this.db.one<AlbumRow>('SELECT * FROM albums WHERE id = ?', id)?.owner !== u.id) continue;
        if (!id) { id = uid(); this.db.run('INSERT INTO albums (id, name, owner, updated) VALUES (?,?,?,?)', id, a.name || 'Album', u.id, Date.now()); }
        ids[a.key] = id;
        if (a.name) this.db.run('UPDATE albums SET name = ? WHERE id = ?', a.name, id);
        if (a.mode) this.db.run('UPDATE albums SET mode = ? WHERE id = ?', a.mode, id);
        if (a.cover !== undefined) this.db.run('UPDATE albums SET cover = ? WHERE id = ?', a.cover ? of(a.cover)[0] ?? null : null, id);
        for (const h of a.add) for (const p of of(h).slice(0, 1)) this.db.run('INSERT OR IGNORE INTO album_photos VALUES (?,?)', id, p);
        for (const h of a.remove) for (const p of of(h)) this.db.run('DELETE FROM album_photos WHERE album_id = ? AND photo_id = ?', id, p);
        this.db.run('UPDATE albums SET updated = ? WHERE id = ?', Date.now(), id);
      }
      for (const id of c.deleted) this.db.run('DELETE FROM albums WHERE id = ? AND owner = ?', id, u.id);
    });
    if (c.albums.length || c.deleted.length) this.hub.emit({ type: 'changed', what: 'albums' });
    if (c.favorites.add.length || c.favorites.remove.length) this.changed();
    return { albums: ids, missing: [...missing] };
  }
  private takeOut(album: string, user: string) { this.db.run('DELETE FROM album_photos WHERE album_id = ? AND photo_id IN (SELECT id FROM photos WHERE owner = ?)', album, user); }
  /** Ein geteiltes Album verlassen, samt der eigenen Fotos darin */
  leaveAlbum(u: NidoUser, id: string) {
    const a = this.album(u, id); if (a.owner === u.id) throw bad('Das ist dein eigenes Album');
    this.db.tx(() => { this.db.run('UPDATE albums SET shared = ?, updated = ? WHERE id = ?', JSON.stringify((JSON.parse(a.shared) as string[]).filter((x) => x !== u.id)), Date.now(), id); this.takeOut(id, u.id); });
    this.hub.emit({ type: 'changed', what: 'albums' });
  }
  /** Alles in einem Album, das man sehen darf, und von wem es ist */
  albumPhotos(u: NidoUser, id: string) {
    const a = this.album(u, id), users = this.hub.auth.users();
    const rows = this.db.all<Row & { edited: string | null; editedRel: string | null }>(`SELECT p.*, (SELECT group_concat(kind) FROM photo_parts WHERE photo_id = p.id) parts, (SELECT hash FROM photo_parts WHERE photo_id = p.id AND kind = 'edited') edited, (SELECT rel FROM photo_parts WHERE photo_id = p.id AND kind = 'edited') editedRel
      FROM album_photos ap JOIN photos p ON p.id = ap.photo_id WHERE ap.album_id = ? AND p.deleted IS NULL ORDER BY p.taken DESC, p.id`, id);
    return { name: a.name, ownerId: a.owner, people: users.filter((x) => x.id === a.owner || (JSON.parse(a.shared) as string[]).includes(x.id)).map((x) => ({ id: x.id, name: x.name })),
      photos: rows.map((r) => ({ ...this.toPhoto(r), favorite: false, editedName: r.editedRel ? basename(r.editedRel) : undefined, v: versionOf(r) })) };
  }
  /** Mit wem man teilen kann */
  albumPeople(u: NidoUser) { return this.hub.auth.users().filter((x) => x.id !== u.id && x.role !== 'guest').map((x) => ({ id: x.id, name: x.name, wall: x.role === 'wall' })); }
  /** Auf dem Handy ausgeblendet: Diese Fotos sollen andere nirgends mehr sehen, weder in Alben noch über Links */
  conceal(u: NidoUser, ids: string[]) {
    this.db.tx(() => { for (const id of ids) if (this.db.one('SELECT 1 FROM photos WHERE id = ? AND owner = ?', id, u.id)) { this.db.run('DELETE FROM album_photos WHERE photo_id = ?', id); this.db.run('DELETE FROM photo_link_items WHERE photo_id = ?', id); } });
    this.hub.emit({ type: 'changed', what: 'albums' });
  }
  deleteAlbum(u: NidoUser, id: string) {
    if (this.album(u, id).owner !== u.id) throw forbidden('Das darf nur, wem das Album gehört');
    this.db.run('DELETE FROM albums WHERE id = ?', id);
    this.hub.emit({ type: 'changed', what: 'albums' });
  }
}

/** Importierte Namen können Zeichen enthalten, die auf dem NAS nicht gehen. Dort lieber ersetzen als ablehnen. */
function safeName(n: string) {
  const ext = extname(n).slice(0, 10), base = basename(n, extname(n)).normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/^\.+|[. ]+$/g, '').slice(0, 150) || 'Foto';
  try { return cleanName(base + ext); } catch { return cleanName(`Foto ${base}${ext}`); }
}
/** Größtes JPEG aus einer RAW-Datei. Kameras legen dort eine fertige Vorschau ab. */
async function embeddedJpeg(full: string): Promise<Buffer> {
  const all = await fs.readFile(full);
  let best: { w: number; at: number } | null = null, tries = 0;
  for (let at = all.indexOf(JPEG); at >= 0 && tries < 40; at = all.indexOf(JPEG, at + 3)) {
    tries++;
    const m = await sharp(all.subarray(at), { failOn: 'none' }).metadata().catch(() => null);
    if (m?.format === 'jpeg' && m.width && (!best || m.width > best.w)) best = { w: m.width, at };
  }
  if (!best) throw new Error('keine Vorschau in der RAW-Datei');
  return all.subarray(best.at);
}
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

const MONTHS = ['januar', 'februar', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];
/** IMG_20241224_183012.jpg, 2024-12-24 18.30.12.jpg, PXL_20241224_… */
export function dateFromName(name: string): number | null {
  const m = /(?:^|\D)((?:19|20)\d\d)[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?:[-_. T]+([01]\d|2[0-3])[-_.:]?([0-5]\d)[-_.:]?([0-5]\d))?(?=\D|\d{3}\D|$)/.exec(name);
  if (!m) return null;
  const t = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 12), +(m[5] || 0), +(m[6] || 0)).getTime();
  return t <= Date.now() + 86400000 ? t : null;
}
