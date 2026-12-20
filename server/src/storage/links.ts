import { createHash, randomInt } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import type { NidoUser, PhotoLink } from '@nido/shared';
import { hashSecret, verify } from '../core/auth.ts';
import type { Auth } from '../core/auth.ts';
import type { Db } from '../core/db.ts';
import { HttpError, Throttle, bad, forbidden, notFound, secret, sha, uid } from '../core/util.ts';
import type { Photos } from './photos.ts';

interface LinkRow { id: string; token: string; user_id: string; album_id: string | null; name: string; pass: string | null; download: number; look: number; upload: number; max_bytes: number; used: number; tv: string | null; expires: number; created: number; views: number }
/** Was Gäste schicken dürfen, und woran man erkennt, dass die Datei wirklich so etwas ist */
const starts = (b: Buffer, at: number, t: string) => b.subarray(at, at + t.length).toString('latin1') === t;
const boxed = (b: Buffer) => ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].some((t) => starts(b, 4, t));
const KINDS: Array<[RegExp, (b: Buffer) => boolean]> = [
  [/^\.jpe?g$/, (b) => starts(b, 0, '\xff\xd8\xff')], [/^\.png$/, (b) => starts(b, 0, '\x89PNG')], [/^\.gif$/, (b) => starts(b, 0, 'GIF8')], [/^\.webp$/, (b) => starts(b, 0, 'RIFF') && starts(b, 8, 'WEBP')],
  [/^\.(heic|heif|avif)$/, (b) => starts(b, 4, 'ftyp')], [/^\.(mp4|mov|m4v)$/, boxed], [/^\.webm$/, (b) => starts(b, 0, '\x1aE\xdf\xa3')]
];
/** Höchstens so viele Dateien nimmt ein Link an, damit niemand die Mediathek mit winzigen Dateien flutet */
const MAX_FILES = 3000;
interface Shown { n: number; by: string | null; id: string; kind: string; width: number; height: number; taken: number; thumb: number }

/**
 * Links auf Fotos und Alben für Leute ohne Konto.
 * Ein Link zeigt nie mehr, als die Person sehen darf, die ihn erstellt hat. Das prüft Nido bei jedem Aufruf neu:
 * Gelöschte Fotos verschwinden sofort, und in geteilten Alben bleiben die Fotos der anderen außen vor.
 */
export class PhotoLinks {
  private db: Db; private auth: Auth; private photos: Photos; private throttle = new Throttle(); private wrong = new Map<string, number[]>();
  constructor(db: Db, auth: Auth, photos: Photos) { this.db = db; this.auth = auth; this.photos = photos; }

  async create(u: NidoUser, b: { name: string; album?: string; ids?: string[]; password?: string; hours: number; download: boolean; look?: boolean; upload?: boolean; limit?: number }) {
    const look = b.look ?? true, upload = b.upload ?? false;
    if (upload && !b.album) throw bad('Hochladen geht nur in ein Album');
    if (!look && !upload) throw bad('Ein Link muss etwas zeigen oder etwas annehmen');
    if (Boolean(b.album) === Boolean(b.ids?.length)) throw bad('Wähle ein Album oder einzelne Fotos');
    if (b.album && !this.db.one('SELECT 1 FROM albums WHERE id = ? AND owner = ?', b.album, u.id)) throw forbidden('Einen Link bekommt nur, wem das Album gehört');
    const v = this.photos.visible(u);
    for (const p of b.ids || []) if (!this.db.one(`SELECT 1 FROM photos p WHERE p.id = ? AND p.deleted IS NULL AND ${v.sql}`, p, ...v.p)) throw notFound('Foto nicht gefunden');
    const id = uid(), pass = b.password ? await hashSecret(b.password) : null;
    this.db.tx(() => {
      this.db.run('INSERT INTO photo_links (id, token, user_id, album_id, name, pass, download, look, upload, max_bytes, expires, created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', id, secret(18), u.id, b.album ?? null, b.name, pass, b.download && look ? 1 : 0, look ? 1 : 0, upload ? 1 : 0, Math.floor(b.limit ?? 5e9), b.hours ? Date.now() + b.hours * 3600000 : 0, Date.now());
      for (const p of b.ids || []) this.db.run('INSERT INTO photo_link_items VALUES (?,?)', id, p);
    });
    return this.list(u).find((l) => l.id === id)!;
  }
  list(u: NidoUser): Array<Omit<PhotoLink, 'url' | 'local'> & { token: string }> {
    return this.db.all<LinkRow>('SELECT * FROM photo_links WHERE user_id = ? AND (expires = 0 OR expires > ?) ORDER BY created DESC', u.id, Date.now())
      .map((r) => ({ id: r.id, token: r.token, name: r.name, albumId: r.album_id ?? undefined, count: this.shown(r, u).length, password: r.pass !== null, download: Boolean(r.download), look: Boolean(r.look), upload: Boolean(r.upload), limit: r.max_bytes, used: r.used, uploads: this.uploads(r.id), expires: r.expires, created: r.created, views: r.views }));
  }
  private uploads(id: string) { return this.db.one<{ n: number }>('SELECT count(*) n FROM photo_link_uploads x JOIN photos p ON p.id = x.photo_id WHERE x.link_id = ? AND p.deleted IS NULL', id)!.n; }
  remove(u: NidoUser, id: string) { if (!this.db.run('DELETE FROM photo_links WHERE id = ? AND user_id = ?', id, u.id).changes) throw notFound('Den Link gibt es nicht mehr'); }
  clean() {
    this.db.run('DELETE FROM photo_links WHERE (expires > 0 AND expires < ?) OR user_id NOT IN (SELECT id FROM users)', Date.now());
    for (const t of ['photo_link_items', 'photo_link_uploads']) this.db.run(`DELETE FROM ${t} WHERE photo_id NOT IN (SELECT id FROM photos)`);
  }

  // ---- Für Gäste ----
  private find(token: string) {
    const r = this.db.one<LinkRow>('SELECT * FROM photo_links WHERE token = ? AND (expires = 0 OR expires > ?)', token, Date.now()), u = r && this.auth.users().find((x) => x.id === r.user_id);
    if (!r || !u) throw notFound('Diesen Link gibt es nicht mehr');
    return { r, u };
  }
  /** Beweis, dass jemand das Passwort kannte. Kurz, damit der QR-Code am Fernseher grob bleibt und sich von weitem scannen lässt. Gilt nur für diesen Link und nur, solange er besteht. */
  private key(r: LinkRow) { return r.pass ? createHash('sha256').update(`${r.token}:${r.pass}`).digest('base64url').slice(0, 22) : ''; }
  private enter(token: string, key: string) {
    const x = this.find(token);
    if (key !== this.key(x.r)) throw new HttpError(403, 'Bitte gib das Passwort ein');
    return x;
  }
  private shown(r: LinkRow, u: NidoUser, only?: string) {
    const v = this.photos.visible(u);
    return this.db.all<Shown>(`SELECT x.rowid n, g.by, p.id, p.kind, p.width, p.height, p.taken, p.thumb FROM photos p JOIN ${r.album_id ? 'album_photos x ON x.photo_id = p.id AND x.album_id = ?' : 'photo_link_items x ON x.photo_id = p.id AND x.link_id = ?'}
      LEFT JOIN photo_link_uploads g ON g.photo_id = p.id AND g.link_id = ?
      WHERE p.deleted IS NULL AND ${v.sql}${only ? ' AND p.id = ?' : ''} ORDER BY p.taken, p.id`, r.album_id || r.id, r.id, ...v.p, ...(only ? [only] : []));
  }
  async open(token: string, password: string, ip: string) {
    // Ein Anschluss hat bei IPv6 sehr viele Adressen, sie zählen zusammen
    const { r } = this.find(token), k = `${r.id}:${ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip}`, hour = (this.wrong.get(r.id) || []).filter((t) => t > Date.now() - 3600000);
    this.throttle.check(k);
    // Auch wer von vielen Anschlüssen aus rät, kommt nicht weit
    if (hour.length >= 30) throw new HttpError(429, 'Zu viele falsche Versuche bei diesem Link. Versuche es in einer Stunde noch einmal.');
    if (!r.pass || !(await verify(password, r.pass))) { this.throttle.fail(k); this.wrong.set(r.id, [...hour, Date.now()]); throw forbidden('Das Passwort stimmt nicht'); }
    this.throttle.ok(k);
    return { key: this.key(r) };
  }
  view(token: string, key: string) {
    const { r, u } = this.find(token);
    // Ohne Passwort verrät der Link nicht einmal, wie er heißt und von wem er ist
    if (key !== this.key(r)) return { locked: true };
    this.db.run('UPDATE photo_links SET views = views + 1 WHERE id = ?', r.id);
    return { locked: false, name: r.name, from: u.name, download: Boolean(r.download), look: Boolean(r.look), upload: Boolean(r.upload), expires: r.expires, photos: (r.look ? this.shown(r, u) : []).map((p) => ({ id: p.id, video: p.kind === 'video', w: p.width, h: p.height, at: p.taken, thumb: Boolean(p.thumb) })) };
  }
  image(token: string, key: string, id: string, big: boolean, tv = '') { const u = this.photo(token, key, id, tv).u; return this.photos.thumb(u, id, big); }
  /** Das Original, oder die bearbeitete Fassung, wenn es eine gibt. Ohne Download nur Videos, weil sie sich sonst nicht abspielen ließen. */
  file(token: string, key: string, id: string, download: boolean, tv = '') {
    const { r, u, p } = this.photo(token, key, id, tv);
    if (!r.download && (download || p.kind !== 'video')) throw forbidden('Herunterladen ist bei diesem Link ausgeschaltet');
    const f = this.photos.file(u, id);
    if (!f.row.hash || !this.db.one("SELECT 1 FROM photo_parts WHERE photo_id = ? AND kind = 'edited'", id)) return f;
    return this.photos.part(u, id, 'edited');
  }
  /** Nimmt ein Foto oder Video von einem Gast an. Es gehört danach der Person, die den Link erstellt hat. */
  async receive(token: string, key: string, m: { name: string; by: string; takenAt?: number }, req: IncomingMessage) {
    const { r, u } = this.enter(token, key); if (!r.upload || !r.album_id) throw forbidden('Bei diesem Link ist Hochladen ausgeschaltet');
    const ext = extname(m.name).toLowerCase(), kind = KINDS.find(([re]) => re.test(ext)); if (!kind || m.name.length > 250) throw new HttpError(415, 'Hier gehen nur Fotos und Videos');
    const size = Number(req.headers['content-length']); if (!Number.isSafeInteger(size) || size < 16 || req.headers['transfer-encoding']) throw bad('Die Datei ist leer oder unvollständig');
    if (this.uploads(r.id) >= MAX_FILES) throw new HttpError(507, 'Über diesen Link wurde schon sehr viel hochgeladen');
    // Platz vorher belegen: Sonst kämen viele gleichzeitige Uploads zusammen über die Grenze
    if (!this.db.run('UPDATE photo_links SET used = used + ? WHERE id = ? AND used + ? <= max_bytes', size, r.id, size).changes) throw new HttpError(507, 'Der Platz für diesen Link ist voll');
    let kept = false;
    try {
      const x = await this.photos.take(u, m.name, Readable.from(checked(req, kind[1])), { taken: m.takenAt && m.takenAt > 0 && m.takenAt < Date.now() + 86400000 ? Math.floor(m.takenAt) : undefined, skipSame: false, size });
      const known = x.duplicate && !this.db.one('SELECT 1 FROM photo_link_uploads WHERE link_id = ? AND photo_id = ?', r.id, x.id);
      kept = !x.duplicate;
      // Liegt dieselbe Datei schon in der Mediathek, kommt sie nicht von allein ins Album: Sie könnte dort absichtlich fehlen, zum Beispiel ausgeblendet sein.
      if (known) return { ok: true };
      // Inzwischen gelöscht oder abgelaufen? Dann bleibt das Foto, aber ohne Album
      if (!this.db.one('SELECT 1 FROM photo_links WHERE id = ?', r.id)) return { ok: true };
      const by = m.by.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 40);
      if (kept && by) this.db.run('UPDATE photos SET caption = ? WHERE id = ? AND caption IS NULL', `Von ${by}`, x.id);
      this.db.run('INSERT OR IGNORE INTO photo_link_uploads (link_id, photo_id, by) VALUES (?,?,?)', r.id, x.id, by || null);
      this.photos.updateAlbum(u, r.album_id, { add: [x.id] });
      return { ok: true };
    } finally { if (!kept) this.db.run('UPDATE photo_links SET used = max(0, used - ?) WHERE id = ?', size, r.id); }
  }
  // ---- Live auf dem Fernseher ----
  /** Adresse der Diashow. Ihr Schlüssel steht hinter dem #, so landet er in keinem Protokoll. Sie braucht kein Passwort und zeigt Fotos auch bei „Nur hochladen“. */
  livePath(u: NidoUser, id: string) {
    const r = this.db.one<LinkRow>('SELECT * FROM photo_links WHERE id = ? AND user_id = ? AND (expires = 0 OR expires > ?)', id, u.id, Date.now()); if (!r) throw notFound('Den Link gibt es nicht mehr');
    const tv = r.tv || secret(18); if (!r.tv) this.db.run('UPDATE photo_links SET tv = ? WHERE id = ?', tv, id);
    return { path: `/l/${r.token}/live#${tv}`, join: this.join(r) };
  }
  /** Was im QR-Code steht. Wer ihn am Fernseher scannt, ist dabei und muss kein Passwort abtippen. */
  private join(r: LinkRow) { const k = this.key(r); return `/l/${r.token}${k ? `#k=${k}` : ''}`; }
  private screen(token: string, tv: string) { const x = this.find(token); if (!x.r.tv || sha(tv) !== sha(x.r.tv)) throw new HttpError(403, 'Diese Diashow gibt es nicht'); return x; }
  live(token: string, tv: string, version: string, local: boolean) {
    const { r, u } = this.screen(token, tv), l = this.shown(r, u), v = sha(JSON.stringify([l.map((p) => [p.id, p.thumb]), r.name, r.upload, local])).slice(0, 16);
    if (v === version) return { same: true };
    return { v, name: r.name, upload: Boolean(r.upload), local, photos: l.sort((a, b) => a.n - b.n).map((p) => ({ id: p.id, video: p.kind === 'video', thumb: Boolean(p.thumb), by: p.by || undefined })) };
  }
  liveJoin(token: string, tv: string) { return this.join(this.screen(token, tv).r); }
  /** Fernseher, die gerade auf ihren Code warten. Nur im Arbeitsspeicher, nach einer Viertelstunde vergessen. */
  private screens = new Map<string, { code: string; until: number; path?: string }>();
  newScreen() {
    for (const [k, x] of this.screens) if (x.until < Date.now()) this.screens.delete(k);
    if (this.screens.size >= 200) throw new HttpError(429, 'Gerade warten zu viele Geräte auf einen Code');
    const used = new Set([...this.screens.values()].map((x) => x.code)); let code = ''; do code = String(randomInt(0, 1000000)).padStart(6, '0'); while (used.has(code));
    const id = secret(18); this.screens.set(id, { code, until: Date.now() + 15 * 60000 }); return { id, code };
  }
  screenPath(id: string) { const x = this.screens.get(id); if (!x || x.until < Date.now()) throw notFound('Der Code ist abgelaufen'); if (x.path) this.screens.delete(id); return { path: x.path }; }
  showOn(u: NidoUser, id: string, code: string) {
    const c = code.replace(/\D/g, ''), x = [...this.screens.values()].find((s) => s.code === c && s.until > Date.now() && !s.path);
    if (!x) throw notFound('Diesen Code gibt es nicht. Er gilt 15 Minuten, der Fernseher zeigt danach einen neuen.');
    x.path = this.livePath(u, id).path;
  }
  private photo(token: string, key: string, id: string, tv = '') {
    const x = tv ? this.screen(token, tv) : this.enter(token, key), p = x.r.look || tv ? this.shown(x.r, x.u, id)[0] : undefined;
    if (!p) throw notFound('Dieses Foto gehört nicht mehr zum Link');
    return { ...x, p };
  }
}

/** Reicht die Datei durch und bricht ab, wenn ihr Anfang nicht zur Endung passt */
async function* checked(req: IncomingMessage, ok: (b: Buffer) => boolean) {
  let head: Buffer | null = Buffer.alloc(0);
  for await (const c of req as AsyncIterable<Buffer>) {
    if (!head) { yield c; continue; }
    head = Buffer.concat([head, c]); if (head.length < 16) continue;
    if (!ok(head)) throw new HttpError(415, 'Diese Datei ist kein Foto oder Video');
    yield head; head = null;
  }
  if (head) throw bad('Die Datei ist leer oder unvollständig');
}
