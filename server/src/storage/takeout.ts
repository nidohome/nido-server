import { createReadStream, existsSync, promises as fs } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { basename, dirname, extname, join } from 'node:path';
import type { Readable } from 'node:stream';
import yauzl from 'yauzl';
import type { NidoUser, PhotoImport } from '@nido/shared';
import type { Auth } from '../core/auth.ts';
import type { Db } from '../core/db.ts';
import type { Hub } from '../home/hub.ts';
import { type Photos, isImage, isVideo } from './photos.ts';
import type { Storage } from './storage.ts';
import { HttpError, bad, errText, forbidden, notFound } from '../core/util.ts';

const DIR = '.nido-import';
/** Was Google zu einem Foto in der JSON-Datei daneben ablegt */
interface Meta { taken?: number; lat?: number; lon?: number; caption?: string; favorite: boolean; trashed: boolean }
interface Entry { dir: string; name: string; size: number; open: () => Promise<Readable> }
/** Ein Foto mit allem, was dazugehört */
export interface Item { main: Entry; live?: Entry; edited?: Entry; meta?: Meta; album?: string }
interface Job { userId: string; paths: string[]; uploaded: boolean; skipSame: boolean; at: number; count: PhotoImport['count']; errors: string[] }
interface Last { userId: string; at: number; text: string; count: PhotoImport['count']; errors: string[]; open: boolean }
const ZERO = { added: 0, known: 0, better: 0, trashed: 0, unknown: 0, albums: 0, failed: 0 };
class Stopped extends Error {}

/**
 * Umzug aus Google Fotos mit einem Export von takeout.google.com.
 * Nimmt ZIP-Dateien oder einen entpackten Ordner. Originale bleiben unverändert, dazu kommen Alben, Favoriten, Datum, Ort und Beschreibung.
 */
export class Takeout {
  private db: Db; private hub: Hub; private auth: Auth; private st: Storage; private photos: Photos;
  private running: Promise<void> | null = null; private halt = false; private closing = false; private total = 0; private reading = false;
  constructor(db: Db, hub: Hub, st: Storage, photos: Photos) { this.db = db; this.hub = hub; this.auth = hub.auth; this.st = st; this.photos = photos; }
  private get job() { return this.db.get<Job | null>('import', null); }

  async status(u: NidoUser): Promise<PhotoImport> {
    const j = this.job, mine = j?.userId === u.id, last = this.db.get<Last | null>(`import.last:${u.id}`, null);
    return {
      files: await this.files(u), busy: Boolean(this.running) && !mine,
      job: this.running && mine && j ? { done: j.at, total: this.total, reading: this.reading } : null,
      paused: mine && !this.running, at: last?.at || 0, text: last?.text || '', count: (mine && j?.count) || last?.count || ZERO, errors: (mine && j?.errors) || last?.errors || []
    };
  }

  // ---- ZIP-Dateien entgegennehmen ----
  private async box(u: NidoUser) { const d = join(this.st.primary().path, DIR, u.id); await fs.mkdir(d, { recursive: true }); return d; }
  private async files(u: NidoUser) {
    const s = this.st.sources().find((x) => x.primary), d = s && join(s.path, DIR, u.id);
    if (!d) return [];
    const l = (await fs.readdir(d).catch(() => [] as string[])).filter((n) => n.endsWith('.zip')).sort();
    return Promise.all(l.map(async (name) => ({ name, size: (await fs.stat(join(d, name)).catch(() => null))?.size || 0 })));
  }
  private zipName(n: string) { if (!/^[^\\/:*?"<>|\x00-\x1f]{1,150}\.zip$/i.test(n) || n.startsWith('.')) throw bad('Nido braucht die ZIP-Dateien aus dem Google-Export. Beim Bestellen „.zip“ wählen, nicht „.tgz“.'); return n.replace(/\.zip$/i, '.zip'); }
  async receive(u: NidoUser, name: string, req: IncomingMessage) {
    const n = this.zipName(name);
    if (this.running && this.job?.userId === u.id) throw bad('Gerade läuft der Import. Warte, bis er fertig ist.');
    const { tmp, size } = await this.st.receive(req, this.st.primary());
    try { (await openZip(tmp)).close(); } catch { await fs.rm(tmp, { force: true }); throw bad(`„${n}“ ist keine heile ZIP-Datei. Lade sie noch einmal von Google herunter.`); }
    await fs.rename(tmp, join(await this.box(u), n));
    return { name: n, size };
  }
  async drop(u: NidoUser, name: string) {
    if (this.running && this.job?.userId === u.id) throw bad('Gerade läuft der Import');
    const f = join(await this.box(u), this.zipName(name)); if (!existsSync(f)) throw notFound();
    await fs.rm(f);
  }

  // ---- Importieren ----
  /** `path`: Ordner oder ZIP auf dem Server statt hochgeladener Dateien, nur für Admins */
  async start(u: NidoUser, path: string | undefined, skipSame: boolean) {
    if (this.running) throw bad('Gerade läuft schon ein Import');
    const old = this.job;
    if (path && u.role !== 'admin') throw forbidden('Ordner auf dem Server darf nur ein Admin wählen');
    const paths = path ? await zipsOrFolder(path) : (await this.files(u)).map((f) => f.name);
    if (!paths.length) throw bad('Lade zuerst die ZIP-Dateien aus dem Google-Export hoch');
    const full = path ? paths : await Promise.all(paths.map(async (n) => join(await this.box(u), n)));
    const same = old?.userId === u.id && old.paths.join('\n') === full.join('\n');
    this.db.set('import', same ? { ...old, skipSame } : { userId: u.id, paths: full, uploaded: !path, skipSame, at: 0, count: ZERO, errors: [] } satisfies Job);
    // Was an den Dateien nicht stimmt, soll gleich zu sehen sein
    const r = await this.read(full).catch((e) => { this.db.set('import', null); throw e; });
    if (this.running) { r.close(); throw bad('Gerade läuft schon ein Import'); }
    this.launch(r);
  }
  /** Nach einem Neustart des Servers dort weitermachen */
  async resume() {
    const j = this.job;
    if (!j || this.running || !this.auth.user(j.userId) || this.db.get('import.stopped', false)) return;
    try { this.launch(await this.read(j.paths)); } catch (e) { this.finish(j, errText(e), true); }
  }
  stop(u: NidoUser) { if (this.job?.userId === u.id) this.halt = true; }
  async close() { this.closing = true; this.halt = true; await this.running?.catch(() => {}); }

  /** Das Zuordnen liest bei großen Exporten Zehntausende kleine Dateien, darum schon im Hintergrund */
  private launch(r: Source) {
    this.halt = false; this.total = 0; this.reading = true; this.db.set('import.stopped', false);
    this.running = (async () => {
      const { items, unknown } = await arrange(r.entries); this.reading = false; this.total = items.length;
      await this.work(items, unknown);
    })().catch((e) => { console.warn('Import:', errText(e)); const j = this.job; if (j && !this.closing) { this.db.set('import.stopped', true); this.finish(j, errText(e), true); } })
      .finally(() => { r.close(); this.running = null; this.reading = false; this.photos.calm = false; this.hub.emit({ type: 'changed', what: 'photos' }); this.hub.emit({ type: 'changed', what: 'albums' }); });
  }
  private finish(j: Job, text: string, open: boolean) {
    this.db.set(`import.last:${j.userId}`, { userId: j.userId, at: Date.now(), text, count: j.count, errors: j.errors, open } satisfies Last);
  }
  private async work(items: Item[], unknown: string[]) {
    const j = { ...this.job!, count: { ...this.job!.count }, errors: [...this.job!.errors] }, u = this.auth.user(j.userId);
    if (!u) return;
    this.photos.calm = true; j.count.unknown = unknown.length;
    if (!j.at) j.errors.push(...unknown.slice(0, 20).map((n) => `${n}: Format kennt Nido nicht, nicht übernommen`));
    const albums = new Map<string, string>(); let saved = Date.now();
    try {
      for (; j.at < items.length; j.at++) {
        if (this.halt) throw new Stopped();
        const it = items[j.at];
        try { await this.take(u, it, j, albums); }
        catch (e) {
          // Platte voll oder weg: stehen bleiben, statt alles Weitere als Fehler zu zählen
          if (e instanceof Stopped || (e instanceof HttpError && [503, 507].includes(e.status)) || (e as NodeJS.ErrnoException).code === 'ENOSPC') throw e;
          j.count.failed++; if (j.errors.length < 50) j.errors.push(`${it.main.name}: ${errText(e)}`);
        }
        if (Date.now() - saved > 1000) { saved = Date.now(); this.db.set('import', { ...j, at: j.at + 1 }); }
      }
      this.db.set('import', null);
      const c = j.count, n = c.added.toLocaleString('de-DE');
      this.finish(j, `${n} ${c.added === 1 ? 'Foto oder Video' : 'Fotos und Videos'} übernommen`, false);
      // Nur eigene Zwischenkopien wegräumen, und nur wenn alles geklappt hat. Einen Ordner auf dem Server fasst Nido nie an.
      if (j.uploaded && !c.failed && !c.unknown) for (const p of j.paths) await fs.rm(p, { force: true });
      const no = c.failed + c.unknown; this.hub.notify(no ? 'warn' : 'info', `Google Fotos: ${n} übernommen${no ? `, ${no} nicht` : ''}`);
    } catch (e) {
      this.db.set('import', j);
      if (this.closing) return;
      this.db.set('import.stopped', true);
      this.finish(j, e instanceof Stopped ? 'Angehalten' : errText(e), true);
      if (!(e instanceof Stopped)) this.hub.notify('warn', `Google-Fotos-Import angehalten: ${errText(e)}`);
    }
  }
  private async take(u: NidoUser, it: Item, j: Job, albums: Map<string, string>) {
    const c = j.count, m = it.meta;
    if (m?.trashed) { c.trashed++; return; }
    const r = await this.photos.take(u, it.main.name, await it.main.open(), { taken: m?.taken, lat: m?.lat, lon: m?.lon, caption: m?.caption, skipSame: j.skipSame });
    if (r.better) c.better++; else if (r.duplicate) c.known++; else c.added++;
    // Hat das vorhandene Foto schon ein Video oder eine Bearbeitung, zum Beispiel vom iPhone, bleibt die
    const has = new Set(r.duplicate ? this.db.all<{ kind: string }>('SELECT kind FROM photo_parts WHERE photo_id = ?', r.id).map((x) => x.kind) : []);
    if (r.hash) {
      if (it.live && !has.has('live')) await this.photos.takePart(u, 'live', r.hash, `live${videoExt(it.live.name)}`, await it.live.open());
      if (it.edited && !has.has('edited')) await this.photos.takePart(u, 'edited', r.hash, it.edited.name, await it.edited.open());
    }
    if (m?.favorite) this.db.run('INSERT OR IGNORE INTO favorites VALUES (?,?)', u.id, r.id);
    if (it.album) {
      let id = albums.get(it.album);
      if (!id) {
        // Gibt es das Album schon (zweiter Anlauf, weitere Dateien), kommen die Fotos dort hinein
        id = this.db.one<{ id: string }>('SELECT id FROM albums WHERE owner = ? AND name = ?', u.id, it.album)?.id;
        if (!id) { id = this.photos.createAlbum(u, it.album).id; c.albums++; }
        albums.set(it.album, id);
      }
      this.db.run('INSERT OR IGNORE INTO album_photos VALUES (?,?)', id, r.id);
    }
  }

  // ---- Export lesen ----
  private async read(paths: string[]): Promise<Source> {
    const zips: yauzl.ZipFile[] = [], close = () => zips.forEach((z) => z.close()), entries: Entry[] = [];
    try {
      for (const p of paths) {
        const s = await fs.stat(p).catch(() => null);
        if (!s) throw bad(`„${basename(p)}“ ist nicht mehr da`);
        if (s.isDirectory()) { await walk(p, '', entries); continue; }
        const z = await openZip(p).catch(() => { throw bad(`„${basename(p)}“ ist keine heile ZIP-Datei. Lade sie noch einmal von Google herunter.`); });
        zips.push(z); entries.push(...(await listZip(z)));
      }
      if (!fromGoogle(entries).length) throw bad('Darin ist nichts aus Google Fotos. Bestelle den Export auf takeout.google.com und wähle dort nur „Google Fotos“ aus.');
      return { entries, close };
    } catch (e) { close(); throw e; }
  }
}
interface Source { entries: Entry[]; close: () => void }

async function zipsOrFolder(path: string): Promise<string[]> {
  const s = await fs.stat(path).catch(() => null);
  if (!s) throw bad('Diesen Ordner kann Nido nicht öffnen');
  if (!s.isDirectory()) return [path];
  const zips = (await fs.readdir(path)).filter((n) => /\.zip$/i.test(n) && !n.startsWith('.')).sort().map((n) => join(path, n));
  return zips.length ? zips : [path];
}
async function walk(root: string, rel: string, out: Entry[]) {
  for (const i of await fs.readdir(join(root, rel), { withFileTypes: true })) {
    if (i.name.startsWith('.') || i.isSymbolicLink()) continue;
    const r = rel ? `${rel}/${i.name}` : i.name, full = join(root, r);
    if (i.isDirectory()) await walk(root, r, out);
    else if (i.isFile()) out.push({ dir: rel || basename(root), name: i.name, size: (await fs.stat(full)).size, open: async () => createReadStream(full) });
  }
}
const openZip = (f: string) => new Promise<yauzl.ZipFile>((ok, no) => yauzl.open(f, { lazyEntries: true, autoClose: false }, (e, z) => (e || !z ? no(e) : ok(z))));
const listZip = (z: yauzl.ZipFile) => new Promise<Entry[]>((ok, no) => {
  const out: Entry[] = [];
  z.on('error', no); z.on('end', () => ok(out));
  z.on('entry', (e: yauzl.Entry) => {
    if (!e.fileName.endsWith('/')) out.push({ dir: dirname(e.fileName), name: basename(e.fileName), size: e.uncompressedSize, open: () => new Promise((good, fail) => z.openReadStream(e, (x, s) => (x || !s ? fail(x) : good(s)))) });
    z.readEntry();
  });
  z.readEntry();
});

/** Googles eigene Jahresordner, keine Alben */
const YEAR = /^(photos|fotos) (from|von|aus|de|del|di|uit|van) (19|20)\d\d$/i;
const videoExt = (n: string) => (isVideo(n) ? extname(n).toLowerCase() : '.mp4');
/** Bewegungsfotos vom Pixel heißen „PXL_….MP“ oder „….MP~2“ */
const isMotion = (n: string) => /\.(mp|mv)(~\d+)?$/i.test(n);
const NFC = (s: string) => s.normalize('NFC');

/**
 * Ordnet Fotos, Begleitdateien und Alben zu. Die JSON zum Foto heißt je nach Alter des Exports anders und ist bei langen Namen abgeschnitten:
 * „A.jpg.json“, „A.jpg.supplemental-metadata.json“, „A.jpg.suppl.json“, und zu „A(1).jpg“ gehört „A.jpg(1).json“ oder „A.jpg.supplemental-metadata(1).json“.
 */
export async function arrange(all: Entry[]): Promise<{ items: Item[]; unknown: string[] }> {
  const dirs = new Map<string, Entry[]>(), unknown: string[] = [];
  for (const e of fromGoogle(all)) {
    if (!isImage(e.name) && !isVideo(e.name) && !isMotion(e.name) && !/\.(json|html?|csv|txt)$/i.test(e.name)) { unknown.push(e.name); continue; }
    const k = NFC(e.dir), l = dirs.get(k); if (l) l.push(e); else dirs.set(k, [e]); }
  const out: Item[] = [];
  // Jahresordner zuerst: Dort liegt jedes Foto mit seinen Angaben, in Alben manchmal ohne
  for (const [dir, list] of [...dirs].sort(([a], [b]) => Number(YEAR.test(basename(b))) - Number(YEAR.test(basename(a))) || a.localeCompare(b))) {
    const side = new Map<string, Entry>(); let album = '';
    for (const e of list) {
      if (!/\.json$/i.test(e.name)) continue;
      if (/^(metadata|metadaten|métadonnées|metadatos|metadati|metagegevens)(\(\d+\))?\.json$/i.test(NFC(e.name))) { if (!YEAR.test(NFC(basename(dir)))) { const t = (await json(e))?.title; if (typeof t === 'string') album = NFC(t).trim().slice(0, 80); } continue; }
      const m = /^(.*?)(?:\((\d+)\))?$/s.exec(NFC(e.name).slice(0, -5))!;
      side.set(`${m[1]}|${m[2] || ''}`, e);
    }
    const sideOf = (name: string) => {
      const exact = find(side, name, ''), m = /^(.*)\((\d+)\)(\.[^.]+)?$/s.exec(name);
      return (m && find(side, m[1] + (m[3] || ''), m[2])) || exact;
    };
    const media = list.filter((e) => isImage(e.name) || isVideo(e.name) || isMotion(e.name)), key = (n: string) => NFC(n).replace(isMotion(n) ? /\.(mp|mv)(~\d+)?$/i : /\.[^.]+$/, '').toLowerCase();
    const plain = (k: string) => k.replace(/-(edited|bearbeitet|modifié|editado|modificato|bewerkt)(?=(\(\d+\))?$)/, ''), byKey = new Map<string, Entry[]>();
    for (const e of media) { const k = key(e.name), l = byKey.get(k); if (l) l.push(e); else byKey.set(k, [e]); }
    const used = new Set<Entry>(), made: Array<Item & { k: string }> = [];
    for (const [k, l] of byKey) {
      if (plain(k) !== k && byKey.has(plain(k))) continue;
      const pics = l.filter((e) => isImage(e.name)), films = l.filter((e) => !isImage(e.name));
      for (const p of pics) { used.add(p); made.push({ k, main: p }); }
      for (const f of films) {
        // Gleicher Name, keine eigenen Angaben: das Video eines Live Photos
        const pic = made.find((x) => x.k === k && !x.live && isImage(x.main.name));
        used.add(f);
        if (pic && (isMotion(f.name) || !sideOf(NFC(f.name)))) pic.live = f; else if (isVideo(f.name)) made.push({ k, main: f });
      }
    }
    for (const e of media) {
      if (used.has(e)) continue;
      const base = plain(key(e.name)), of = made.find((x) => x.k === base && !x.edited && isImage(x.main.name) === isImage(e.name));
      if (of) of.edited = e; else made.push({ k: key(e.name), main: e });
    }
    for (const { k: _k, ...x } of made) {
      const s = sideOf(NFC(x.main.name)), raw = s && (await json(s));
      out.push({ ...x, meta: raw ? metaOf(raw) : undefined, album: album || undefined });
    }
  }
  return { items: out, unknown };
}
function fromGoogle(all: Entry[]) {
  const google = all.filter((e) => e.dir.split('/').some((d) => /^google (photos|fotos|foto)$/i.test(NFC(d))));
  if (google.length) return google;
  // Wer direkt den Ordner „Google Fotos“ oder ein einzelnes Album auswählt: Dann verraten ihn die JSON-Dateien
  return all.some((e) => /\.(jpe?g|heic|png|mp4|mov|gif|webp)(\.s[a-z-]*)?(\(\d+\))?\.json$/i.test(e.name)) ? all : [];
}
function find(side: Map<string, Entry>, name: string, n: string) {
  const long = `${name}.supplemental-metadata`;
  for (let i = long.length; i >= name.length; i--) { const e = side.get(`${long.slice(0, i)}|${n}`); if (e) return e; }
  // Google kürzt lange Namen, dann fehlt der JSON sogar das Ende des Fotonamens
  for (let i = name.length - 1; i >= 40; i--) { const e = side.get(`${name.slice(0, i)}|${n}`); if (e) return e; }
}
async function json(e: Entry): Promise<Record<string, any> | null> {
  if (e.size > 2e6) return null;
  try { const p: Buffer[] = []; for await (const c of await e.open()) p.push(c as Buffer); const v = JSON.parse(Buffer.concat(p).toString('utf8')); return v && typeof v === 'object' ? v : null; } catch { return null; }
}
function metaOf(j: Record<string, any>): Meta {
  const t = Number(j.photoTakenTime?.timestamp), geo = [j.geoData, j.geoDataExif].find((g) => g && Number.isFinite(g.latitude) && Number.isFinite(g.longitude) && Math.abs(g.latitude) <= 90 && Math.abs(g.longitude) <= 180 && (g.latitude || g.longitude));
  return { taken: j.photoTakenTime && Number.isFinite(t) && Math.abs(t) < 1e11 ? t * 1000 : undefined, lat: geo?.latitude, lon: geo?.longitude, caption: typeof j.description === 'string' && j.description.trim() ? NFC(j.description).trim().slice(0, 2000) : undefined, favorite: j.favorited === true, trashed: j.trashed === true };
}
