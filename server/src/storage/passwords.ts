import { timingSafeEqual } from 'node:crypto';
import type { Db } from '../core/db.ts';
import { HttpError, Throttle, bad, forbidden, notFound, num, obj, sha, str } from '../core/util.ts';

/**
 * Tresor für Nido Passwords. Ver- und entschlüsselt wird nur auf den Geräten: Hier liegen unlesbare Pakete, der Tresorschlüssel
 * nur eingepackt (einmal mit dem Hauptpasswort, einmal mit dem Rettungscode). Der Server kann nichts davon öffnen und nichts zurücksetzen.
 */
export interface VaultInfo { v: 1; id: string; kdf: { name: 'PBKDF2-SHA256'; rounds: number; salt: string }; password: string; recovery: string; changed: number }
export interface VaultItem { id: string; rev: number; data: string | null }
interface Row { id: string; info: string; proof: string; rev: number }

const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/;
/** So groß darf ein Eintrag höchstens sein, verschlüsselt und als Base64 */
const MAX = 200_000, MAX_ITEMS = 20_000;
const id = (v: unknown) => { if (typeof v !== 'string' || !UUID.test(v)) throw bad('Kennung ist ungültig'); return v; };
const b64 = (v: unknown, name: string, min: number, max: number) => { if (typeof v !== 'string' || v.length < min || v.length > max || !/^[A-Za-z0-9+/]+={0,2}$/.test(v)) throw bad(`${name} ist ungültig`); return v; };

function info(v: unknown): VaultInfo {
  const o = obj(v), k = obj(o.kdf);
  if (o.v !== 1 || k.name !== 'PBKDF2-SHA256') throw bad('Diese Version des Tresors kennt der Server nicht. Aktualisiere Nido.');
  // Eingepackter Schlüssel: 12 Nonce + 32 Schlüssel + 16 Prüfwert
  return { v: 1, id: id(o.id), kdf: { name: 'PBKDF2-SHA256', rounds: num(k.rounds, 'Runden', 600_000, 20_000_000), salt: b64(k.salt, 'Salz', 24, 88) },
    password: b64(o.password, 'Schlüssel', 80, 80), recovery: b64(o.recovery, 'Rettungsschlüssel', 80, 80), changed: num(o.changed, 'Zeitpunkt', 0, 1e14) };
}

export class Passwords {
  private db: Db; private throttle = new Throttle();
  constructor(db: Db) {
    this.db = db;
    db.sql.exec(`
      CREATE TABLE IF NOT EXISTS vaults (user_id TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, info TEXT NOT NULL, proof TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS vault_items (vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE, id TEXT NOT NULL, rev INTEGER NOT NULL, data TEXT, PRIMARY KEY (vault_id, id));
      CREATE INDEX IF NOT EXISTS vault_items_rev ON vault_items (vault_id, rev);
      CREATE TRIGGER IF NOT EXISTS vault_user_gone AFTER DELETE ON users BEGIN DELETE FROM vaults WHERE user_id = old.id; END;
    `);
  }

  private row(user: string) { return this.db.one<Row>('SELECT id, info, proof, rev FROM vaults WHERE user_id = ?', user); }
  /** Ein Gerät, das noch den alten Tresor kennt, darf nichts in einen neuen mischen */
  private need(user: string, vault: unknown) {
    const r = this.row(user);
    if (!r) throw notFound('Es gibt noch keinen Tresor');
    if (r.id !== vault) throw new HttpError(409, 'Dieser Tresor wurde ersetzt');
    return r;
  }

  get(user: string) { const r = this.row(user); return { vault: r ? (JSON.parse(r.info) as VaultInfo) : null, rev: r?.rev ?? 0 }; }

  create(user: string, b: Record<string, unknown>) {
    const i = info(b.info), proof = b64(b.proof, 'Nachweis', 44, 44);
    if (this.row(user)) throw new HttpError(409, 'Es gibt schon einen Tresor');
    this.db.run('INSERT INTO vaults (user_id, id, info, proof) VALUES (?,?,?,?)', user, i.id, JSON.stringify(i), sha(proof));
    return this.get(user);
  }

  /** Hauptpasswort oder Rettungscode ändern. Das darf nur, wer den Tresor wirklich offen hat: Der Nachweis ist aus dem Tresorschlüssel abgeleitet. */
  change(user: string, b: Record<string, unknown>) {
    const i = info(b.info), r = this.need(user, i.id), key = `vault:${user}`;
    this.throttle.check(key);
    if (!timingSafeEqual(Buffer.from(sha(b64(b.proof, 'Nachweis', 44, 44))), Buffer.from(r.proof))) { this.throttle.fail(key); throw forbidden('Der Tresor ist nicht entsperrt'); }
    this.throttle.ok(key);
    this.db.run('UPDATE vaults SET info = ? WHERE id = ?', JSON.stringify(i), r.id);
    return this.get(user);
  }

  remove(user: string) { this.db.run('DELETE FROM vaults WHERE user_id = ?', user); }

  /** Alles, was sich seit diesem Stand geändert hat. Gelöschtes kommt ohne Inhalt. */
  items(user: string, vault: string, since: number) {
    const r = this.need(user, vault);
    return { rev: r.rev, items: this.db.all<VaultItem>('SELECT id, rev, data FROM vault_items WHERE vault_id = ? AND rev > ? ORDER BY rev', r.id, since) };
  }

  /** `base` ist der Stand, den das Gerät beim Ändern kannte. Hat inzwischen ein anderes Gerät geschrieben, wird nichts überschrieben. */
  save(user: string, b: Record<string, unknown>) {
    if (!Array.isArray(b.items) || b.items.length > 500) throw bad('Einträge ist ungültig');
    const list = b.items.map((x) => { const o = obj(x); return { id: id(o.id), base: num(o.base, 'Stand', 0, 1e15), data: o.data === null ? null : b64(o.data, 'Eintrag', 40, MAX) }; });
    const saved: Array<{ id: string; rev: number }> = [], conflicts: VaultItem[] = [];
    let rev = 0;
    this.db.tx(() => {
      const r = this.need(user, str(b.vault, 'Tresor', 36)); rev = r.rev;
      let count = this.db.one<{ n: number }>('SELECT count(*) n FROM vault_items WHERE vault_id = ? AND data IS NOT NULL', r.id)!.n;
      for (const x of list) {
        const now = this.db.one<VaultItem>('SELECT id, rev, data FROM vault_items WHERE vault_id = ? AND id = ?', r.id, x.id);
        if ((now?.rev ?? 0) !== x.base) {
          // Schon genau so gespeichert: Die Antwort ging beim letzten Mal unterwegs verloren
          if (now && now.data === x.data) saved.push({ id: x.id, rev: now.rev }); else conflicts.push(now ?? { id: x.id, rev: 0, data: null });
          continue;
        }
        if (x.data !== null && !now?.data && ++count > MAX_ITEMS) throw bad('Der Tresor ist voll');
        this.db.run('INSERT INTO vault_items (vault_id, id, rev, data) VALUES (?,?,?,?) ON CONFLICT (vault_id, id) DO UPDATE SET rev = excluded.rev, data = excluded.data', r.id, x.id, ++rev, x.data);
        saved.push({ id: x.id, rev });
      }
      this.db.run('UPDATE vaults SET rev = ? WHERE id = ?', rev, r.id);
    });
    return { rev, saved, conflicts };
  }
}
