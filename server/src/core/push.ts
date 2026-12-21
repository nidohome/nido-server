import { createECDH, createHmac, createCipheriv, createPrivateKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Notification, PushDevice } from '@nido/shared';
import type { Db } from './db.ts';
import { bad, notFound, uid } from './util.ts';

/**
 * Push-Mitteilungen nach dem Web-Push-Standard, direkt vom eigenen Server an den Push-Dienst des Browsers
 * (Apple, Google, Mozilla, Microsoft). Kein Vermittler von Nido, kein Konto. Der Inhalt ist Ende-zu-Ende verschlüsselt (RFC 8291),
 * der Push-Dienst sieht nur, dass etwas kommt. Der Server weist sich mit einem eigenen Schlüssel aus (VAPID, RFC 8292).
 */
const HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /^android\.googleapis\.com$/];
const b64u = (b: Buffer) => b.toString('base64url');
const hmac = (key: Buffer, data: Buffer) => createHmac('sha256', key).update(data).digest();
interface Sub extends PushDevice { endpoint: string; p256dh: string; auth: string; lang?: string }

/** Verschlüsselt eine Nachricht für ein Gerät (aes128gcm, RFC 8188 und 8291) */
export function encrypt(plain: Buffer, p256dh: Buffer, auth: Buffer) {
  const me = createECDH('prime256v1'); me.generateKeys();
  const mine = me.getPublicKey(), shared = me.computeSecret(p256dh), salt = randomBytes(16);
  const ikm = hmac(hmac(auth, shared), Buffer.concat([Buffer.from('WebPush: info\0'), p256dh, mine, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16), nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const c = createCipheriv('aes-128-gcm', cek, nonce), body = Buffer.concat([c.update(Buffer.concat([plain, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21); salt.copy(head); head.writeUInt32BE(4096, 16); head[20] = mine.length;
  return Buffer.concat([head, mine, body]);
}

export class Push {
  private db: Db; private key: KeyObject; readonly publicKey: string;
  /** Text in die Sprache des Geräts bringen, ohne Übersetzer bleibt er deutsch */
  tr: (lang: string | undefined, text: string) => string = (_l, text) => text;
  constructor(db: Db, dataDir: string) {
    this.db = db;
    // Eigener Schlüssel je Server, als Datei neben der Datenbank
    const f = join(dataDir, 'push-key.json');
    if (!existsSync(f)) { const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' }); writeFileSync(f, JSON.stringify(privateKey.export({ format: 'jwk' })), { mode: 0o600 }); }
    const jwk = JSON.parse(readFileSync(f, 'utf8'));
    this.key = createPrivateKey({ key: jwk, format: 'jwk' });
    this.publicKey = b64u(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]));
  }
  private get subs() { return this.db.get<Sub[]>('push.subs', []); }
  private set subs(l: Sub[]) { this.db.set('push.subs', l); }
  devices(userId: string): PushDevice[] { return this.subs.filter((s) => s.userId === userId).map(({ id, userId: u, name, at, levels }) => ({ id, userId: u, name, at, levels })); }

  add(userId: string, raw: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }, name: string, levels: Notification['level'][], lang = 'de') {
    let u: URL;
    try { u = new URL(String(raw.endpoint)); } catch { throw bad('Ungültige Push-Adresse'); }
    // Nur echte Push-Dienste. Sonst ließe sich der Server benutzen, um beliebige Adressen anzufragen.
    const extra = (process.env.NIDO_PUSH_HOSTS || '').split(',').filter(Boolean);
    if (!(u.protocol === 'https:' && HOSTS.some((h) => h.test(u.hostname))) && !extra.includes(u.host)) throw bad('Dieser Push-Dienst ist unbekannt');
    const p256dh = Buffer.from(String(raw.keys?.p256dh || ''), 'base64url'), auth = Buffer.from(String(raw.keys?.auth || ''), 'base64url');
    if (p256dh.length !== 65 || auth.length !== 16) throw bad('Die Schlüssel des Geräts fehlen');
    const old = this.subs.find((s) => s.endpoint === u.href), id = old?.id || uid();
    this.subs = [...this.subs.filter((s) => s.endpoint !== u.href), { id, userId, name, at: Date.now(), levels, lang, endpoint: u.href, p256dh: b64u(p256dh), auth: b64u(auth) }];
    return id;
  }
  update(userId: string, id: string, levels: Notification['level'][]) { const s = this.subs.find((x) => x.id === id && x.userId === userId); if (!s) throw notFound('Dieses Gerät bekommt keine Mitteilungen'); this.subs = this.subs.map((x) => (x.id === id ? { ...x, levels } : x)); }
  remove(userId: string, id: string) { this.subs = this.subs.filter((s) => !(s.id === id && s.userId === userId)); }
  forgetUser(userId: string) { this.subs = this.subs.filter((s) => s.userId !== userId); }

  /** Ausweis für den Push-Dienst, gilt 12 Stunden */
  private vapid(endpoint: string) {
    const enc = (o: object) => b64u(Buffer.from(JSON.stringify(o)));
    const data = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:server@nido.local' })}`;
    return `vapid t=${data}.${b64u(sign('sha256', Buffer.from(data), { key: this.key, dsaEncoding: 'ieee-p1363' }))}, k=${this.publicKey}`;
  }
  async sendTo(s: Sub, msg: object, urgent = false) {
    const body = encrypt(Buffer.from(JSON.stringify(msg)), Buffer.from(s.p256dh, 'base64url'), Buffer.from(s.auth, 'base64url'));
    const r = await fetch(s.endpoint, { method: 'POST', body, headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: urgent ? 'high' : 'normal', Authorization: this.vapid(s.endpoint) }, signal: AbortSignal.timeout(10000) });
    // Abgemeldet oder App gelöscht: Gerät vergessen
    if (r.status === 404 || r.status === 410) this.subs = this.subs.filter((x) => x.id !== s.id);
    return r.status;
  }
  /** Eine Meldung an alle Geräte, die diese Stufe hören wollen */
  async notify(n: Notification, who?: (userId: string) => boolean) {
    const msg = (s: Sub) => ({ title: this.tr(s.lang, n.level === 'alarm' ? 'Nido: Achtung' : 'Nido'), body: this.tr(s.lang, n.text), level: n.level, at: n.at, tag: `n${n.id}` });
    await Promise.allSettled(this.subs.filter((s) => s.levels.includes(n.level) && (!who || who(s.userId))).map((s) => this.sendTo(s, msg(s), n.level === 'alarm')));
  }
  async test(userId: string, id: string) {
    const s = this.subs.find((x) => x.id === id && x.userId === userId);
    if (!s) throw notFound('Dieses Gerät bekommt keine Mitteilungen');
    const code = await this.sendTo(s, { title: 'Nido', body: this.tr(s.lang, 'So sehen Mitteilungen von Nido aus.'), level: 'info', at: Date.now(), tag: 'test' }).catch(() => 0);
    if (code < 200 || code >= 300) throw bad(code === 0 ? 'Der Push-Dienst ist nicht erreichbar' : `Der Push-Dienst lehnt ab (${code})`);
  }
}

/** Service Worker: zeigt Mitteilungen an, auch wenn Nido gerade nicht offen ist */
export const SERVICE_WORKER = `self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch {}
  e.waitUntil(self.registration.showNotification(d.title || 'Nido', { body: d.body || '', tag: d.tag, renotify: true, requireInteraction: d.level === 'alarm', icon: '/api/push/icon.svg', badge: '/api/push/icon.svg', data: { url: d.url || '/' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((l) => { for (const c of l) if ('focus' in c) return c.focus(); return self.clients.openWindow(e.notification.data.url); }));
});
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
`;
export const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" rx="22" fill="#16131a"/><path d="M24 46 48 24l24 22" fill="none" stroke="#ffb367" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="48" cy="56" r="6" fill="#ffb367"/><path d="M30 62a18 18 0 0 0 36 0" fill="none" stroke="#f6f3ee" stroke-width="7" stroke-linecap="round"/></svg>';
