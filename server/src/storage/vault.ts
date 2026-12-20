import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, scrypt } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import { bad } from '../core/util.ts';

/**
 * Verschlüsselung fürs Backup. Jede Datei steht für sich und trägt ihren Namen verschlüsselt in sich. Aufbau:
 *   8 Byte Kennung, 32 Byte Zufall, 4 Byte Länge der Angaben, Angaben (JSON: Pfad, Größe, Datum), danach der Inhalt in Stücken von 1 MB.
 * Der Schlüssel einer Datei entsteht per HKDF aus Hauptschlüssel und Zufall. Verschlüsselt wird mit AES-256-GCM, gezählt je Stück.
 * Das letzte Stück ist eigens gekennzeichnet, sonst bliebe eine abgeschnittene Datei unbemerkt.
 * Dieselben Regeln stehen in `open.html`, der Seite zum Öffnen ohne Nido. Wer hier etwas ändert, braucht eine neue Kennung.
 */
export const MAGIC = Buffer.from('NIDOBK01'), CHUNK = 1048576, TAG = 16;
const HEAD = MAGIC.length + 32 + 4, META = 1, PART = 2, LAST = 3;
export interface Meta { path: string; size: number; mtime: number }
interface Wrapped { salt: string; box: string }
/** Steht offen auf der Backup-Platte. Ohne Passwort oder Ersatzcode ist es wertlos. */
export interface VaultInfo { v: 1; id: string; n: number; password: Wrapped; code: Wrapped }

const N = 2 ** 17, ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const stretch = (secret: string, salt: Buffer, n: number) => new Promise<Buffer>((ok, fail) => scrypt(secret, salt, 32, { N: n, r: 8, p: 1, maxmem: 160 * n * 8 }, (e, k) => (e ? fail(e) : ok(k))));
const cleanPassword = (s: string) => s.normalize('NFKC').trim();
const cleanCode = (s: string) => s.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');
const nonce = (kind: number, i = 0) => { const b = Buffer.alloc(12); b[0] = kind; b.writeUInt32BE(i, 8); return b; };
function lock(key: Buffer, iv: Buffer, data: Uint8Array) { const c = createCipheriv('aes-256-gcm', key, iv); return Buffer.concat([c.update(data), c.final(), c.getAuthTag()]); }
function unlock(key: Buffer, iv: Buffer, box: Buffer) {
  if (box.length < TAG) throw new Error('Die verschlüsselte Datei ist unvollständig');
  const d = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG }); d.setAuthTag(box.subarray(-TAG));
  try { return Buffer.concat([d.update(box.subarray(0, -TAG)), d.final()]); } catch { throw new Error('Die verschlüsselte Datei ist beschädigt'); }
}
const derive = (master: Buffer, salt: Buffer, use: string) => Buffer.from(hkdfSync('sha256', master, salt, use, 32));
/** Feste Schritte, damit die Länge nur vom Pfad abhängt und ihn nicht genau verrät */
const metaSize = (path: string) => Math.ceil((Buffer.byteLength(JSON.stringify(path)) + 100) / 512) * 512;

async function wrap(master: Buffer, secret: string): Promise<Wrapped> { const salt = randomBytes(32); return { salt: salt.toString('base64'), box: lock(await stretch(secret, salt, N), nonce(META), master).toString('base64') }; }
function newCode() { const b = randomBytes(25); return Array.from(b, (x, i) => (i && i % 5 === 0 ? '-' : '') + ABC[x % 32]).join(''); }

export class Vault {
  readonly id: string; private master: Buffer; private nameKey: Buffer;
  constructor(id: string, master: Buffer) { this.id = id; this.master = master; this.nameKey = derive(master, Buffer.alloc(0), 'nido-backup-name'); }
  static fresh() { return new Vault(randomBytes(12).toString('hex'), randomBytes(32)); }
  /** Neues Passwort und neuer Ersatzcode für denselben Hauptschlüssel. Die Dateien bleiben, wie sie sind. */
  async protect(password: string): Promise<{ info: VaultInfo; code: string }> {
    const code = newCode(), info: VaultInfo = { v: 1, id: this.id, n: N, password: await wrap(this.master, cleanPassword(password)), code: await wrap(this.master, cleanCode(code)) };
    return { info, code };
  }
  static async open(info: VaultInfo, secret: string) {
    // Die Angaben kommen von der Platte, also nichts Ausuferndes rechnen
    if (info.v !== 1 || info.n !== N) throw bad('Dieses Backup stammt von einer neueren Version von Nido');
    for (const [w, s] of [[info.password, cleanPassword(secret)], [info.code, cleanCode(secret)]] as const) if (s) {
      const key = await stretch(s, Buffer.from(w.salt, 'base64'), info.n);
      try { return new Vault(info.id, unlock(key, nonce(META), Buffer.from(w.box, 'base64'))); } catch {}
    }
    throw bad('Das Passwort oder der Ersatzcode stimmt nicht');
  }
  toJSON() { return { id: this.id, key: this.master.toString('base64') }; }
  static from(o: { id: string; key: string }) { const k = Buffer.from(o.key, 'base64'); if (k.length !== 32) throw new Error('Schlüssel ist beschädigt'); return new Vault(o.id, k); }

  /** Unter diesem Namen liegt eine Datei im Backup. Ohne Schlüssel lässt sich nicht einmal prüfen, ob ein bestimmter Name vorkommt. */
  name(path: string) { const h = createHmac('sha256', this.nameKey).update(path).digest('hex').slice(0, 40); return `${h.slice(0, 2)}/${h}.nido`; }
  sealedSize(path: string, size: number) { return HEAD + metaSize(path) + TAG + size + Math.max(1, Math.ceil(size / CHUNK)) * TAG; }

  /** Verschlüsselt eine Datei und gibt die Prüfsumme des Inhalts zurück */
  async seal(from: string, to: string, meta: Meta, check: () => void = () => {}) {
    const salt = randomBytes(32), key = derive(this.master, salt, 'nido-backup-file'), hash = createHash('sha256');
    const json = Buffer.from(JSON.stringify({ path: meta.path, size: meta.size, mtime: Math.round(meta.mtime) })), plain = Buffer.alloc(metaSize(meta.path), 32); json.copy(plain);
    const box = lock(key, nonce(META), plain), len = Buffer.alloc(4); len.writeUInt32BE(box.length);
    const out = await fs.open(to, 'w');
    try {
      await out.writeFile(Buffer.concat([MAGIC, salt, len, box]));
      let held: Buffer | null = null, i = 0;
      for await (const c of blocks(from)) { check(); hash.update(c); if (held) await out.writeFile(lock(key, nonce(PART, i++), held)); held = c; }
      await out.writeFile(lock(key, nonce(LAST, i), held ?? Buffer.alloc(0)));
      await out.sync();
    } catch (e) { await out.close(); await fs.rm(to, { force: true }).catch(() => {}); throw e; }
    await out.close();
    return hash.digest('hex');
  }
  private async head(f: fs.FileHandle) {
    const h = await read(f, HEAD, 0);
    if (h.length < HEAD || !h.subarray(0, 8).equals(MAGIC)) throw new Error('Das ist keine verschlüsselte Datei von Nido');
    const len = h.readUInt32BE(40); if (len > 65536) throw new Error('Die verschlüsselte Datei ist beschädigt');
    const key = derive(this.master, h.subarray(8, 40), 'nido-backup-file');
    return { key, at: HEAD + len, meta: JSON.parse(unlock(key, nonce(META), await read(f, len, HEAD)).toString()) as Meta };
  }
  async meta(file: string) { const f = await fs.open(file); try { return (await this.head(f)).meta; } finally { await f.close(); } }
  /** Inhalt Stück für Stück. Jedes Stück ist schon geprüft, vollständig ist die Datei aber erst, wenn nichts mehr kommt. */
  async *content(file: string) {
    const f = await fs.open(file);
    try {
      const { key, at } = await this.head(f), end = (await f.stat()).size, step = CHUNK + TAG;
      for (let i = 0, pos = at; ; i++, pos += step) { const last = pos + step >= end; yield unlock(key, nonce(last ? LAST : PART, i), await read(f, Math.min(step, Math.max(0, end - pos)), pos)); if (last) return; }
    } finally { await f.close(); }
  }
  async hash(file: string) { const h = createHash('sha256'); for await (const c of this.content(file)) h.update(c); return h.digest('hex'); }
}

async function read(f: fs.FileHandle, size: number, pos: number) {
  const b = Buffer.alloc(size); let n = 0;
  while (n < size) { const { bytesRead } = await f.read(b, n, size - n, pos + n); if (!bytesRead) break; n += bytesRead; }
  return b.subarray(0, n);
}
async function* blocks(file: string) {
  let parts: Buffer[] = [], n = 0;
  for await (const c of createReadStream(file, { highWaterMark: CHUNK }) as AsyncIterable<Buffer>) {
    parts.push(c); n += c.length;
    if (n < CHUNK) continue;
    const all = Buffer.concat(parts); let p = 0; for (; n - p >= CHUNK; p += CHUNK) yield all.subarray(p, p + CHUNK);
    parts = p < n ? [all.subarray(p)] : []; n -= p;
  }
  if (n) yield Buffer.concat(parts);
}
