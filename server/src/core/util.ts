import { randomBytes, randomUUID, createHash } from 'node:crypto';

export class HttpError extends Error {
  status: number; needsPin: boolean;
  constructor(status: number, message: string, needsPin = false) { super(message); this.status = status; this.needsPin = needsPin; }
}
export const bad = (m: string) => new HttpError(400, m);
export const notFound = (m = 'Nicht gefunden') => new HttpError(404, m);
export const forbidden = (m = 'Dafür fehlen dir die Rechte') => new HttpError(403, m);

export const uid = () => randomUUID();
export const secret = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Obj = Record<string, unknown>;
export function obj(v: unknown): Obj { if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('Ungültige Anfrage'); return v as Obj; }
export function str(v: unknown, name: string, max = 200, min = 1): string {
  if (typeof v !== 'string') throw bad(`${name} fehlt`);
  const s = v.trim();
  if (s.length < min) throw bad(min > 1 ? `${name} braucht mindestens ${min} Zeichen` : `${name} fehlt`);
  if (s.length > max) throw bad(`${name} ist zu lang`);
  return s;
}
export const optStr = (v: unknown, name: string, max = 200) => (v === undefined || v === null || v === '' ? undefined : str(v, name, max));
export function num(v: unknown, name: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(`${name} ist keine Zahl`);
  if (v < min || v > max) throw bad(`${name} muss zwischen ${min} und ${max} liegen`);
  return v;
}
export function strList(v: unknown, name: string): string[] {
  if (!Array.isArray(v) || v.length > 500 || v.some((x) => typeof x !== 'string' || x.length > 200)) throw bad(`${name} ist ungültig`);
  return [...new Set(v as string[])];
}
export function oneOf<T extends string>(v: unknown, list: readonly T[], name: string): T {
  if (!list.includes(v as T)) throw bad(`${name} ist ungültig`);
  return v as T;
}

/** IP ohne IPv4-in-IPv6-Vorsatz */
export const cleanIp = (ip = '') => ip.replace(/^::ffff:/, '');
export const WG_PREFIX = '10.86.0.';
/** Adressen von Tailscale, 100.64.0.0/10 und das feste IPv6-Netz */
export const isTailnetIp = (ip: string) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) || /^fd7a:115c:a1e0:/i.test(ip);
/** Im eigenen Netz? Der VPN-Tunnel zählt ausdrücklich als „unterwegs“. */
export function isLocalIp(raw?: string): boolean {
  const ip = cleanIp(raw);
  if (ip.startsWith(WG_PREFIX) || isTailnetIp(ip)) return false;
  if (ip === '::1' || ip.startsWith('127.')) return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) return true;
  const m = /^172\.(\d+)\./.exec(ip);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  return /^f[cd][0-9a-f]{2}:/i.test(ip) || /^fe[89ab][0-9a-f]:/i.test(ip);
}

/** Bremst Passwort- und PIN-Raten: nach 5 Fehlversuchen wächst die Wartezeit */
export class Throttle {
  private m = new Map<string, { n: number; until: number }>();
  check(key: string) {
    const e = this.m.get(key);
    if (e && e.until > Date.now()) throw new HttpError(429, `Zu viele Versuche. Bitte ${Math.ceil((e.until - Date.now()) / 1000)} Sekunden warten.`);
  }
  fail(key: string) {
    const e = this.m.get(key) || { n: 0, until: 0 };
    e.n++;
    if (e.n >= 5) e.until = Date.now() + Math.min(3600000, 15000 * 2 ** (e.n - 5));
    this.m.set(key, e);
    if (this.m.size > 5000) this.m.delete(this.m.keys().next().value!);
  }
  ok(key: string) { this.m.delete(key); }
}
