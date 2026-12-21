import { existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import type { Role } from '@nido/shared';
import type { Auth, Who } from '../core/auth.ts';
import type { Config } from '../core/config.ts';
import { guestIp } from '../network/funnel.ts';
import { HOME_PATH, type Link, STORAGE_PATH } from '../network/link.ts';
import { MIME, sendStatic } from '../storage/storage.ts';
import { HttpError, bad, cleanIp, errText, forbidden, isLocalIp } from '../core/util.ts';

export interface Ctx {
  req: IncomingMessage; res: ServerResponse; url: URL; params: string[]; who: Who; ip: string; secure: boolean;
  q(name: string): string;
  json(max?: number): Promise<Record<string, unknown>>;
}
type Handler = (c: Ctx) => unknown | Promise<unknown>;
/** open = ohne Anmeldung, any = jede Rolle, member = Mitglieder und Admins, admin = nur Admins */
type Level = 'open' | 'any' | 'member' | 'admin';
interface Route { method: string; re: RegExp; level: Level; media: boolean; run: Handler }

const APP_ORIGIN = /^(capacitor|ionic):\/\/localhost$|^https?:\/\/localhost(:\d+)?$|^https?:\/\/127\.0\.0\.1(:\d+)?$/;
/** Feste Liste der eigenen Apps. Die Windows-App läuft von der Festplatte und meldet sich mit „null“. */
const isApp = (req: IncomingMessage, origin: string) => APP_ORIGIN.test(origin) || ((origin === 'null' || origin === 'file://') && /\bElectron\//.test(req.headers['user-agent'] || ''));
export const cookieName = (secure: boolean) => (secure ? 'nido_tls' : 'nido');

export function cookieOf(req: IncomingMessage, name: string) {
  for (const p of (req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (p.slice(0, i).trim() === name) return p.slice(i + 1).trim(); }
  return '';
}
/** Hinter einem Vermittler (Proxy) lässt sich „zu Hause“ nicht sicher erkennen, also gilt das als unterwegs */
/** Über Nido Connect verbunden: Kennung der Anmeldung, zu der der Schlüssel gehört. Gilt immer als „unterwegs“, auch wenn der Router seine eigene Adresse einsetzt. */
export const directId = (req: IncomingMessage) => (req.socket as { nidoDirect?: string }).nidoDirect;
export const isRemote = (req: IncomingMessage) => Boolean(directId(req) || guestIp(req) || req.headers['x-forwarded-for'] || req.headers.forwarded) || !isLocalIp(req.socket.remoteAddress);
export const isSecure = (req: IncomingMessage) => Boolean((req.socket as { encrypted?: boolean }).encrypted);

/** Bilder und Videos, die auch mit dem kurzlebigen Medien-Schlüssel laden */
const MEDIA_PATH = /^\/api\/(files\/content|photos\/[^/]+\/[^/]+|media\/[^/]+\/stream)$/;
/** Links für Leute ohne Konto: einzelne Dateien und Fotos */
const GUEST_PATH = /^\/([sl]\/|tv(\/|$))/;
const rank: Record<Role, number> = { admin: 3, member: 2, guest: 1, wall: 1 };
const needs: Record<Level, number> = { open: 0, any: 1, member: 2, admin: 3 };

export class Router {
  private routes: Route[] = [];
  private auth: Auth;
  private apps: Array<{ prefix: string; dir: string }>;
  private cfg: Config; private link: Link;
  /** Fehler in der Sprache der Anfrage */
  translate: (req: IncomingMessage, text: string) => string = (_req, text) => text;
  constructor(auth: Auth, cfg: Config, link: Link, apps: Array<{ prefix: string; dir: string }>) { this.auth = auth; this.cfg = cfg; this.link = link; this.apps = apps; }

  add(level: Level, spec: string, run: Handler, media = false) {
    const [method, path] = spec.split(' ');
    this.routes.push({ method, level, run, media, re: new RegExp(`^${path.replace(/:\w+/g, '([^/]+)')}$`) });
  }

  async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || '/', 'http://nido'), secure = isSecure(req), origin = req.headers.origin;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const foreign = origin !== undefined && origin.replace(/^https?:\/\//, '') !== req.headers.host;
    try {
      if (foreign && isApp(req, origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Nido, X-Nido-Lang'); res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE'); res.setHeader('Access-Control-Max-Age', '600');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        // Chrome fragt das, bevor eine App-Seite ins Heimnetz darf
        if (req.headers['access-control-request-private-network']) res.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
      if (req.method === 'OPTIONS') { res.writeHead(foreign && isApp(req, origin) ? 204 : 403).end(); return; }
      if (!url.pathname.startsWith('/api/') && !GUEST_PATH.test(url.pathname)) { await this.serveApp(req, res, url.pathname); return; }
      if (foreign && !isApp(req, origin)) throw forbidden('Anfragen von fremden Webseiten sind gesperrt');
      await this.api(req, res, url, secure);
    } catch (e) {
      const known = e instanceof HttpError;
      if (!known) console.error(`${req.method} ${url.pathname}:`, e);
      if (res.headersSent) { res.destroy(); return; }
      // Nicht gelesene Uploads abbrechen, statt sie bis zum Ende anzunehmen
      if (!req.complete) res.setHeader('Connection', 'close');
      send(res, known ? e.status : 500, { error: this.translate(req, known ? errText(e) : 'Da ist im Server etwas schiefgelaufen'), needsPin: known && e.needsPin ? true : undefined });
    }
  }

  private async api(req: IncomingMessage, res: ServerResponse, url: URL, secure: boolean) {
    const method = req.method === 'HEAD' ? 'GET' : req.method || 'GET', trusted = this.link.trusted(req);
    if (!this.cfg.home && HOME_PATH.test(url.pathname)) throw new HttpError(404, 'Geräte gibt es nur in Nido Home');
    if (!this.cfg.storage && STORAGE_PATH.test(url.pathname)) {
      if (method !== 'GET' && req.headers['x-nido'] !== '1') throw forbidden('Anfrage ohne Nido-Kennung');
      if (GUEST_PATH.test(url.pathname)) { await this.link.forward(req, res, url, null, isRemote(req)); return; }
      const s = this.session(req, url, secure, method === 'GET' && MEDIA_PATH.test(url.pathname));
      if (!s) throw new HttpError(401, 'Bitte anmelden');
      await this.link.forward(req, res, url, s.user, isRemote(req)); return;
    }
    let found = false;
    for (const r of this.routes) {
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      found = true;
      if (r.method !== method) continue;
      // Nido Home darf im Namen seiner Leute fragen, aber nur nach Fotos, Dateien und Medien
      const via = trusted && STORAGE_PATH.test(url.pathname) ? this.link.actor(req) : null, s = via || this.session(req, url, secure, r.media);
      // Ein fremdes Formular kann keinen eigenen Kopf setzen: schützt Cookie-Anfragen vor CSRF
      if (method !== 'GET' && req.headers['x-nido'] !== '1') throw forbidden('Anfrage ohne Nido-Kennung');
      if (r.level !== 'open' && !s) throw new HttpError(401, 'Bitte anmelden');
      if (s && rank[s.user.role] < needs[r.level]) throw forbidden();
      const ip = guestIp(req) || cleanIp(req.socket.remoteAddress);
      const c: Ctx = {
        req, res, url, secure, ip, params: m.slice(1).map((x) => { try { return decodeURIComponent(x); } catch { throw bad('Ungültige Adresse'); } }),
        who: { user: s?.user as Who['user'], sessionId: s?.sessionId || '', remote: via ? via.remote : isRemote(req), ip },
        q: (n) => url.searchParams.get(n) || '',
        json: (max = 1e6) => readJson(req, max)
      };
      const out = await r.run(c);
      if (!res.headersSent && !res.writableEnded) send(res, 200, out ?? { ok: true });
      return;
    }
    throw new HttpError(found ? 405 : 404, found ? 'Methode nicht erlaubt' : 'Diese Adresse gibt es nicht');
  }

  private session(req: IncomingMessage, url: URL, secure: boolean, media: boolean) {
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1], cookie = cookieOf(req, cookieName(secure)), mk = media ? url.searchParams.get('mk') : null;
    const own = directId(req);
    // Schlüssel und Anmeldung müssen vom selben Gerät stammen, keins von beiden reicht allein
    if (own !== undefined) { const x = bearer ? this.auth.byToken(bearer) : null; return x?.sessionId === own ? x : null; }
    return bearer ? this.auth.byToken(bearer) : mk ? this.auth.byMediaKey(mk) : cookie ? this.auth.byToken(cookie) : null;
  }

  private async serveApp(req: IncomingMessage, res: ServerResponse, path: string) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Methode nicht erlaubt');
    let p: string;
    try { p = decodeURIComponent(path); } catch { throw bad('Ungültige Adresse'); }
    if (p === '/') {
      // Frisch installiert: direkt in die Einrichtung
      if (!this.auth.setupDone) { res.writeHead(302, { Location: '/admin/' }).end(); return; }
      if (!this.apps.some((a) => a.prefix === '/')) { res.writeHead(302, { Location: this.apps.some((a) => a.prefix === '/photos/') ? '/photos/' : '/admin/' }).end(); return; }
    }
    // Noch kein Nido Speicher verknüpft: dorthin, wo man das macht
    if (!this.cfg.storage && !this.link.joined && /^\/(photos|files|media)(\/|$)/.test(p)) { res.writeHead(302, { Location: '/admin/#link' }).end(); return; }
    const app = this.apps.find((a) => p.startsWith(a.prefix) || `${p}/` === a.prefix);
    if (!app) throw new HttpError(404, 'Nicht gefunden');
    if (`${p}/` === app.prefix) { res.writeHead(302, { Location: app.prefix }).end(); return; }
    const rel = normalize(p.slice(app.prefix.length)), full = join(app.dir, rel);
    if (full !== app.dir && !full.startsWith(app.dir + sep) && full !== app.dir + sep) throw new HttpError(404, 'Nicht gefunden');
    const ext = extname(full).toLowerCase(), index = join(app.dir, 'index.html');
    if (!existsSync(index)) { res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Diese App ist noch nicht gebaut. Einmal „npm run build“ ausführen.'); return; }
    const isFile = Boolean(MIME[ext]) && existsSync(full);
    if (ext && !isFile) throw new HttpError(404, 'Nicht gefunden');
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    await sendStatic(req, res, isFile ? full : index, isFile && /[-.][\w-]{8,}\.\w+$/.test(rel) && rel.startsWith('assets'));
  }
}
// Die Wand-Ansicht lädt Wetter, Kamera- und Geräte-Adressen selbst, daher connect/img offen; Skripte nur vom eigenen Server.
const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http: https:; media-src 'self' blob: http: https:; font-src 'self' data:; connect-src 'self' ws: wss: http: https:; frame-src 'self' https:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'";

export function send(res: ServerResponse, code: number, body: unknown) {
  const s = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(s) });
  res.end(s);
}
async function readJson(req: IncomingMessage, max: number) {
  if (!/^application\/json/.test(req.headers['content-type'] || '')) throw bad('JSON erwartet');
  const parts: Buffer[] = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > max) throw new HttpError(413, 'Das ist zu groß'); parts.push(c as Buffer); }
  let v: unknown;
  try { v = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw bad('Ungültiges JSON'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('Ungültige Anfrage');
  return v as Record<string, unknown>;
}
