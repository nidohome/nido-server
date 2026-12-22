import { randomBytes, scrypt, timingSafeEqual, randomInt } from 'node:crypto';
import { promisify } from 'node:util';
import type { NidoSession, NidoUser, Role } from '@nido/shared';
import type { Db } from './db.ts';
import { HttpError, Throttle, bad, forbidden, notFound, secret, sha, uid } from './util.ts';

const kdf = promisify(scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
export async function hashSecret(p: string) { const s = randomBytes(16); return `${s.toString('hex')}:${(await kdf(p, s, 32)).toString('hex')}`; }
export async function verify(p: string, stored: string | null) {
  const [s, h] = (stored || `${'00'.repeat(16)}:${'00'.repeat(32)}`).split(':');
  const ok = timingSafeEqual(await kdf(p, Buffer.from(s, 'hex'), 32), Buffer.from(h, 'hex'));
  return ok && stored !== null;
}

interface UserRow { id: string; name: string; role: Role; color: string; rooms: string; expires: number | null; pass: string | null; pin: string | null; home: number; created: number }
interface SessRow { id: string; user_id: string; device: string; kind: NidoSession['kind']; created: number; seen: number }
export interface Who { user: NidoUser; sessionId: string; remote: boolean; ip: string }

const COLORS = ['#ffb367', '#6fe6cc', '#b9a4ff', '#6cc8ff', '#ff7f5c', '#ffd25e', '#f472b6'];

export class Auth {
  db: Db;
  private throttle = new Throttle();
  private pairs = new Map<string, { userId: string; until: number; wall: boolean }>();
  private mediaKeys = new Map<string, { sessionId: string; until: number }>();
  onRevoke: (sessionIds: string[]) => void = () => {};
  constructor(db: Db) { this.db = db; }

  private toUser(r: UserRow): NidoUser {
    return { id: r.id, name: r.name, role: r.role, color: r.color, roomIds: JSON.parse(r.rooms), expiresAt: r.expires ?? undefined, hasPin: r.pin !== null, home: r.home === 1, createdAt: r.created };
  }
  users() { return this.db.all<UserRow>('SELECT * FROM users ORDER BY created').map((r) => this.toUser(r)); }
  user(id: string) { const r = this.db.one<UserRow>('SELECT * FROM users WHERE id = ?', id); return r && this.toUser(r); }
  get setupDone() { return Boolean(this.db.one('SELECT 1 FROM users LIMIT 1')); }

  async createUser(b: { name: string; role: Role; password?: string; pin?: string; roomIds?: string[]; expiresAt?: number }) {
    if (this.db.one('SELECT 1 FROM users WHERE name = ?', b.name)) throw bad('Diesen Namen gibt es schon');
    if (b.role !== 'wall' && !b.password) throw bad('Ein Passwort fehlt');
    const [pass, pin] = await Promise.all([b.password ? hashSecret(b.password) : null, b.pin ? hashSecret(checkPin(b.pin)) : null]);
    const id = uid(), n = this.db.one<{ n: number }>('SELECT count(*) n FROM users')!.n;
    this.db.run('INSERT INTO users (id, name, role, color, rooms, expires, pass, pin, home, created) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id, b.name, b.role, COLORS[n % COLORS.length], JSON.stringify(b.roomIds || []), b.expiresAt ?? null, pass, pin, b.role === 'wall' ? 0 : 1, Date.now());
    return this.user(id)!;
  }

  async updateUser(id: string, b: { name?: string; role?: Role; password?: string; pin?: string | null; roomIds?: string[]; expiresAt?: number | null; home?: boolean }) {
    const u = this.user(id);
    if (!u) throw notFound('Benutzer nicht gefunden');
    if (b.role && b.role !== 'admin' && u.role === 'admin') this.needOtherAdmin(id);
    if (b.name && this.db.one('SELECT 1 FROM users WHERE name = ? AND id <> ?', b.name, id)) throw bad('Diesen Namen gibt es schon');
    const set = (col: string, v: string | number | null) => this.db.run(`UPDATE users SET ${col} = ? WHERE id = ?`, v, id);
    if (b.name) set('name', b.name);
    if (b.role) set('role', b.role);
    if (b.roomIds) set('rooms', JSON.stringify(b.roomIds));
    if (b.expiresAt !== undefined) set('expires', b.expiresAt);
    if (b.home !== undefined) set('home', b.home ? 1 : 0);
    if (b.password) set('pass', await hashSecret(b.password));
    if (b.pin !== undefined) set('pin', b.pin ? await hashSecret(checkPin(b.pin)) : null);
    return this.user(id)!;
  }
  /**
   * Benutzer vom verknüpften Nido Home übernehmen, ohne Passwort und PIN. Gibt es hier schon jemanden mit dem gleichen Namen,
   * ist das dieselbe Person: Sie behält ihre Fotos und Dateien und bekommt die Kennung von Nido Home.
   */
  adopt(list: Array<Pick<NidoUser, 'id' | 'name' | 'role' | 'color'>>) {
    const gone = this.db.get<string[]>('link.users', []).filter((id) => !list.some((u) => u.id === id));
    this.db.tx(() => {
      this.db.sql.exec('PRAGMA defer_foreign_keys = ON');
      for (const u of list) {
        const same = this.db.one<UserRow>('SELECT * FROM users WHERE name = ?', u.name);
        if (same && same.id !== u.id) { if (this.user(u.id)) this.db.run('UPDATE users SET name = ? WHERE id = ?', `${same.name} (${same.id.slice(0, 4)})`, same.id); else this.rename(same.id, u.id); }
        // Den letzten Admin hier nie entmachten, sonst käme niemand mehr in die Verwaltung
        const last = u.role !== 'admin' && this.user(u.id)?.role === 'admin' && !this.db.one("SELECT 1 FROM users WHERE role = 'admin' AND id <> ?", u.id);
        this.db.run(`INSERT INTO users (id, name, role, color, created) VALUES (?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, color = excluded.color${last ? '' : ', role = excluded.role'}`, u.id, u.name, u.role, u.color, Date.now());
      }
      this.db.set('link.users', list.map((u) => u.id));
    });
    for (const id of gone) if (this.user(id)) try { this.deleteUser(id); } catch { /* letzter Admin bleibt */ }
  }
  private rename(from: string, to: string) {
    this.db.run('UPDATE users SET id = ? WHERE id = ?', to, from);
    for (const [t, c] of [['sessions', 'user_id'], ['photos', 'owner'], ['photo_purged', 'owner'], ['favorites', 'user_id'], ['albums', 'owner'], ['file_trash', 'user_id'], ['shares', 'user_id'], ['photo_links', 'user_id'], ['progress', 'user_id'], ['vaults', 'user_id']]) this.db.run(`UPDATE ${t} SET ${c} = ? WHERE ${c} = ?`, to, from);
    this.db.run('UPDATE albums SET shared = replace(shared, ?, ?)', JSON.stringify(from), JSON.stringify(to));
    this.db.run("UPDATE objects SET data = replace(data, ?, ?) WHERE kind = 'storage'", JSON.stringify(from), JSON.stringify(to));
    this.db.run('UPDATE kv SET key = ? WHERE key = ?', `folder:${to}`, `folder:${from}`);
  }
  private needOtherAdmin(id: string) {
    if (!this.db.one("SELECT 1 FROM users WHERE role = 'admin' AND id <> ?", id)) throw bad('Es muss mindestens ein Admin übrig bleiben');
  }
  deleteUser(id: string) {
    const u = this.user(id);
    if (!u) throw notFound('Benutzer nicht gefunden');
    if (u.role === 'admin') this.needOtherAdmin(id);
    const s = this.db.all<{ id: string }>('SELECT id FROM sessions WHERE user_id = ?', id).map((x) => x.id);
    this.db.run('DELETE FROM users WHERE id = ?', id);
    this.revoked(s);
  }

  // ---- Anmelden ----
  async login(name: string, password: string, ip: string) {
    const keys = [`ip:${ip}`, `user:${name.toLowerCase()}:${ip}`];
    keys.forEach((k) => this.throttle.check(k));
    const r = this.db.one<UserRow>('SELECT * FROM users WHERE name = ?', name);
    if (!(await verify(password, r?.pass ?? null)) || !r) { keys.forEach((k) => this.throttle.fail(k)); throw new HttpError(401, 'Name oder Passwort stimmt nicht'); }
    keys.forEach((k) => this.throttle.ok(k));
    const u = this.toUser(r);
    this.checkExpiry(u);
    return u;
  }
  async checkPassword(userId: string, password: string) {
    this.throttle.check(`pw:${userId}`);
    const r = this.db.one<UserRow>('SELECT * FROM users WHERE id = ?', userId);
    if (!(await verify(password, r?.pass ?? null))) { this.throttle.fail(`pw:${userId}`); throw forbidden('Das Passwort stimmt nicht'); }
    this.throttle.ok(`pw:${userId}`);
  }
  async checkPin(userId: string, pin: string | undefined) {
    const r = this.db.one<UserRow>('SELECT * FROM users WHERE id = ?', userId);
    if (!r?.pin) throw forbidden('Lege zuerst in deinem Profil eine PIN fest, dann kannst du Türen öffnen');
    if (!pin) throw new HttpError(403, 'PIN nötig', true);
    this.throttle.check(`pin:${userId}`);
    if (!(await verify(pin, r.pin))) { this.throttle.fail(`pin:${userId}`); throw new HttpError(403, 'Falsche PIN', true); }
    this.throttle.ok(`pin:${userId}`);
  }
  /** Für gemeinsam genutzte Wand-Geräte: die PIN irgendeiner Person mit passender Rolle */
  async checkAnyPin(roles: Role[], pin: string | undefined, key: string): Promise<NidoUser> {
    if (!pin) throw new HttpError(403, 'PIN nötig', true);
    this.throttle.check(`any:${key}`);
    for (const r of this.db.all<UserRow>('SELECT * FROM users WHERE pin IS NOT NULL')) {
      if (roles.includes(r.role) && (await verify(pin, r.pin))) { this.throttle.ok(`any:${key}`); return this.toUser(r); }
    }
    this.throttle.fail(`any:${key}`);
    throw new HttpError(403, 'Falsche PIN', true);
  }
  private checkExpiry(u: NidoUser) { if (u.expiresAt && u.expiresAt < Date.now()) throw new HttpError(401, 'Dieser Gastzugang ist abgelaufen'); }

  openSession(userId: string, device: string, kind: NidoSession['kind']) {
    const token = secret(), id = uid(), now = Date.now();
    this.db.run('INSERT INTO sessions (id, hash, user_id, device, kind, created, seen) VALUES (?,?,?,?,?,?,?)', id, sha(token), userId, device, kind, now, now);
    return { token, id };
  }
  byToken(token: string): { user: NidoUser; sessionId: string } | null {
    const s = this.db.one<SessRow>('SELECT * FROM sessions WHERE hash = ?', sha(token));
    if (!s) return null;
    const user = this.user(s.user_id);
    if (!user || (user.expiresAt && user.expiresAt < Date.now())) return null;
    if (Date.now() - s.seen > 60000) this.db.run('UPDATE sessions SET seen = ? WHERE id = ?', Date.now(), s.id);
    return { user, sessionId: s.id };
  }
  bySessionId(id: string): NidoUser | null {
    const s = this.db.one<SessRow>('SELECT * FROM sessions WHERE id = ?', id), user = s && this.user(s.user_id);
    return user && !(user.expiresAt && user.expiresAt < Date.now()) ? user : null;
  }
  sessionOwner(id: string) { return this.db.one<{ user_id: string }>('SELECT user_id FROM sessions WHERE id = ?', id)?.user_id; }
  sessions(current: string, userId?: string): NidoSession[] {
    const rows = this.db.all<SessRow & { uname: string }>(
      `SELECT s.*, u.name uname FROM sessions s JOIN users u ON u.id = s.user_id ${userId ? 'WHERE s.user_id = ?' : ''} ORDER BY s.seen DESC`, ...(userId ? [userId] : []));
    return rows.map((s) => ({ id: s.id, userId: s.user_id, userName: s.uname, deviceName: s.device, kind: s.kind, createdAt: s.created, lastSeen: s.seen, current: s.id === current }));
  }
  closeSession(id: string) {
    if (!this.db.run('DELETE FROM sessions WHERE id = ?', id).changes) throw notFound('Gerät nicht gefunden');
    this.revoked([id]);
  }
  closeOthers(userId: string, keep: string) {
    const ids = this.db.all<{ id: string }>('SELECT id FROM sessions WHERE user_id = ? AND id <> ?', userId, keep).map((x) => x.id);
    this.db.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', userId, keep);
    this.revoked(ids);
  }
  private revoked(ids: string[]) {
    for (const [k, v] of this.mediaKeys) if (ids.includes(v.sessionId)) this.mediaKeys.delete(k);
    this.onRevoke(ids);
  }

  // ---- Koppeln per QR-Code ----
  startPairing(userId: string, wall: boolean) {
    for (const [k, v] of this.pairs) if (v.until < Date.now()) this.pairs.delete(k);
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const code = Array.from({ length: 10 }, () => abc[randomInt(abc.length)]).join('');
    const until = Date.now() + 5 * 60000;
    this.pairs.set(code, { userId, until, wall });
    return { code, until };
  }
  claim(code: string, ip: string) {
    this.throttle.check(`pair:${ip}`);
    const p = this.pairs.get(code.toUpperCase().replace(/[^A-Z0-9]/g, ''));
    if (!p || p.until < Date.now()) { this.throttle.fail(`pair:${ip}`); throw forbidden('Der Code ist falsch oder abgelaufen'); }
    this.pairs.delete(code.toUpperCase().replace(/[^A-Z0-9]/g, ''));
    const user = this.user(p.userId);
    if (!user) throw notFound('Benutzer nicht gefunden');
    this.checkExpiry(user);
    return { user, wall: p.wall };
  }

  // ---- Medien-Schlüssel: nur lesen, nur Bilder/Videos, 6 Stunden ----
  mediaKey(sessionId: string) {
    for (const [k, v] of this.mediaKeys) if (v.until < Date.now()) this.mediaKeys.delete(k);
    const key = secret(18), until = Date.now() + 6 * 3600000;
    this.mediaKeys.set(key, { sessionId, until });
    return { key, until };
  }
  byMediaKey(key: string) {
    const m = this.mediaKeys.get(key);
    if (!m || m.until < Date.now()) return null;
    const s = this.db.one<SessRow>('SELECT * FROM sessions WHERE id = ?', m.sessionId);
    const user = s && this.user(s.user_id);
    if (!user || (user.expiresAt && user.expiresAt < Date.now())) return null;
    return { user, sessionId: m.sessionId };
  }
}

function checkPin(pin: string) {
  if (!/^\d{4,10}$/.test(pin)) throw bad('Die PIN braucht 4 bis 10 Ziffern');
  const same = /^(\d)\1+$/.test(pin), seq = '01234567890'.includes(pin) || '09876543210'.includes(pin);
  if (same || seq) throw bad('Diese PIN ist zu leicht zu erraten');
  return pin;
}
