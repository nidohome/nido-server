import type { NidoUser, PhotoLink } from '@nido/shared';
import { hashSecret, verify } from '../core/auth.ts';
import type { Auth } from '../core/auth.ts';
import type { Db } from '../core/db.ts';
import { HttpError, Throttle, bad, forbidden, notFound, secret, sha, uid } from '../core/util.ts';
import type { Photos } from './photos.ts';

interface LinkRow { id: string; token: string; user_id: string; album_id: string | null; name: string; pass: string | null; download: number; expires: number; created: number; views: number }
interface Shown { id: string; kind: string; width: number; height: number; taken: number; thumb: number }

/**
 * Links auf Fotos und Alben für Leute ohne Konto.
 * Ein Link zeigt nie mehr, als die Person sehen darf, die ihn erstellt hat. Das prüft Nido bei jedem Aufruf neu:
 * Gelöschte Fotos verschwinden sofort, und in geteilten Alben bleiben die Fotos der anderen außen vor.
 */
export class PhotoLinks {
  private db: Db; private auth: Auth; private photos: Photos; private throttle = new Throttle(); private wrong = new Map<string, number[]>();
  constructor(db: Db, auth: Auth, photos: Photos) { this.db = db; this.auth = auth; this.photos = photos; }

  async create(u: NidoUser, b: { name: string; album?: string; ids?: string[]; password?: string; hours: number; download: boolean }) {
    if (Boolean(b.album) === Boolean(b.ids?.length)) throw bad('Wähle ein Album oder einzelne Fotos');
    if (b.album && !this.db.one('SELECT 1 FROM albums WHERE id = ? AND owner = ?', b.album, u.id)) throw forbidden('Einen Link bekommt nur, wem das Album gehört');
    const v = this.photos.visible(u);
    for (const p of b.ids || []) if (!this.db.one(`SELECT 1 FROM photos p WHERE p.id = ? AND p.deleted IS NULL AND ${v.sql}`, p, ...v.p)) throw notFound('Foto nicht gefunden');
    const id = uid(), pass = b.password ? await hashSecret(b.password) : null;
    this.db.tx(() => {
      this.db.run('INSERT INTO photo_links (id, token, user_id, album_id, name, pass, download, expires, created) VALUES (?,?,?,?,?,?,?,?,?)', id, secret(18), u.id, b.album ?? null, b.name, pass, b.download ? 1 : 0, b.hours ? Date.now() + b.hours * 3600000 : 0, Date.now());
      for (const p of b.ids || []) this.db.run('INSERT INTO photo_link_items VALUES (?,?)', id, p);
    });
    return this.list(u).find((l) => l.id === id)!;
  }
  list(u: NidoUser): Array<Omit<PhotoLink, 'url' | 'local'> & { token: string }> {
    return this.db.all<LinkRow>('SELECT * FROM photo_links WHERE user_id = ? AND (expires = 0 OR expires > ?) ORDER BY created DESC', u.id, Date.now())
      .map((r) => ({ id: r.id, token: r.token, name: r.name, albumId: r.album_id ?? undefined, count: this.shown(r, u).length, password: r.pass !== null, download: Boolean(r.download), expires: r.expires, created: r.created, views: r.views }));
  }
  remove(u: NidoUser, id: string) { if (!this.db.run('DELETE FROM photo_links WHERE id = ? AND user_id = ?', id, u.id).changes) throw notFound('Den Link gibt es nicht mehr'); }
  clean() {
    this.db.run('DELETE FROM photo_links WHERE (expires > 0 AND expires < ?) OR user_id NOT IN (SELECT id FROM users)', Date.now());
    this.db.run('DELETE FROM photo_link_items WHERE photo_id NOT IN (SELECT id FROM photos)');
  }

  // ---- Für Gäste ----
  private find(token: string) {
    const r = this.db.one<LinkRow>('SELECT * FROM photo_links WHERE token = ? AND (expires = 0 OR expires > ?)', token, Date.now()), u = r && this.auth.users().find((x) => x.id === r.user_id);
    if (!r || !u) throw notFound('Diesen Link gibt es nicht mehr');
    return { r, u };
  }
  /** Beweis, dass jemand das Passwort kannte. Gilt nur für diesen Link und nur, solange er besteht. */
  private key(r: LinkRow) { return r.pass ? sha(`${r.token}:${r.pass}`) : ''; }
  private enter(token: string, key: string) {
    const x = this.find(token);
    if (key !== this.key(x.r)) throw new HttpError(403, 'Bitte gib das Passwort ein');
    return x;
  }
  private shown(r: LinkRow, u: NidoUser, only?: string) {
    const v = this.photos.visible(u);
    return this.db.all<Shown>(`SELECT p.id, p.kind, p.width, p.height, p.taken, p.thumb FROM photos p JOIN ${r.album_id ? 'album_photos x ON x.photo_id = p.id AND x.album_id = ?' : 'photo_link_items x ON x.photo_id = p.id AND x.link_id = ?'}
      WHERE p.deleted IS NULL AND ${v.sql}${only ? ' AND p.id = ?' : ''} ORDER BY p.taken, p.id`, r.album_id || r.id, ...v.p, ...(only ? [only] : []));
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
    return { locked: false, name: r.name, from: u.name, download: Boolean(r.download), expires: r.expires, photos: this.shown(r, u).map((p) => ({ id: p.id, video: p.kind === 'video', w: p.width, h: p.height, at: p.taken, thumb: Boolean(p.thumb) })) };
  }
  image(token: string, key: string, id: string, big: boolean) { const u = this.photo(token, key, id).u; return this.photos.thumb(u, id, big); }
  /** Das Original, oder die bearbeitete Fassung, wenn es eine gibt. Ohne Download nur Videos, weil sie sich sonst nicht abspielen ließen. */
  file(token: string, key: string, id: string, download: boolean) {
    const { r, u, p } = this.photo(token, key, id);
    if (!r.download && (download || p.kind !== 'video')) throw forbidden('Herunterladen ist bei diesem Link ausgeschaltet');
    const f = this.photos.file(u, id);
    if (!f.row.hash || !this.db.one("SELECT 1 FROM photo_parts WHERE photo_id = ? AND kind = 'edited'", id)) return f;
    return this.photos.part(u, id, 'edited');
  }
  private photo(token: string, key: string, id: string) {
    const x = this.enter(token, key), p = this.shown(x.r, x.u, id)[0];
    if (!p) throw notFound('Dieses Foto gehört nicht mehr zum Link');
    return { ...x, p };
  }
}
