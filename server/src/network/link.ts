import { randomInt } from 'node:crypto';
import { type ClientRequest, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse, Agent, request as httpRequest } from 'node:http';
import { Agent as TlsAgent, request as httpsRequest } from 'node:https';
import { connect as tlsConnect } from 'node:tls';
import { WebSocket } from 'ws';
import type { HomeInfo, LinkState, NidoUser, Role, ServerEvent } from '@nido/shared';
import type { Auth } from '../core/auth.ts';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import type { Hub } from '../home/hub.ts';
import { HttpError, Throttle, bad, errText, forbidden, secret, sha, str } from '../core/util.ts';

/** Was zu Nido Speicher gehört. Läuft der woanders, reicht Nido Home genau diese Adressen weiter. */
export const STORAGE_PATH = /^\/api\/(photos|albums|files|shares|media|storage)(\/|$)|^\/([sl]\/|tv(\/|$))/;
/** Was nur Nido Home kann */
export const HOME_PATH = /^\/api\/(discover|devices|rooms|scenes|automations|plugins|store|connect|wall)(\/|$)/;

/** Auf Nido Home: das verbundene Nido Speicher. `cert` ist sein Zertifikat, ein anderes wird nicht akzeptiert. */
interface Target { url: string; cert: string; key: string; name: string }
/** Auf Nido Speicher: das verbundene Nido Home. Vom Schlüssel liegt hier nur die Prüfsumme. */
interface Source { hash: string; name: string; at: number }
interface Reply { status: number; data: Record<string, unknown> }

const SKIP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'set-cookie', 'date', 'x-content-type-options', 'referrer-policy', 'access-control-allow-origin', 'vary']);
const PASS = ['content-type', 'content-length', 'range', 'if-range', 'if-none-match', 'if-modified-since', 'accept'];
const ROLES: Role[] = ['admin', 'member', 'guest', 'wall'];

/** Verbindet Nido Home und Nido Speicher. Beide laufen auch allein. */
export class Link {
  private cfg: Config; private db: Db; private auth: Auth; private hub: Hub;
  private throttle = new Throttle();
  private code: { value: string; until: number } | null = null;
  private agent: Agent | TlsAgent | null = null;
  private ws: WebSocket | null = null; private timer: NodeJS.Timeout | null = null; private alive: NodeJS.Timeout | null = null;
  private online = false; private wait = 1000; private stopped = false; private lastSeen = 0;

  constructor(cfg: Config, db: Db, hub: Hub) {
    this.cfg = cfg; this.db = db; this.hub = hub; this.auth = hub.auth;
    hub.subscribe((ev) => { if (ev.type === 'changed' && ev.what === 'users' && this.target) void this.sync().catch(() => {}); });
  }
  private get target() { return this.cfg.storage ? null : this.db.get<Target | null>('link.target', null); }
  private get source() { return this.cfg.storage ? this.db.get<Source | null>('link.source', null) : null; }
  get joined() { return Boolean(this.target); }

  state(): LinkState | null {
    const t = this.target, s = this.source;
    if (t) return { role: 'home', name: t.name, address: t.url, online: this.online };
    if (s) return { role: 'storage', name: s.name, online: Date.now() - this.lastSeen < 90000 };
    return null;
  }

  // ---- Seite Nido Speicher ----
  startCode() {
    if (!this.cfg.storage) throw bad('Den Code erzeugst du in Nido Speicher');
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    this.code = { value: Array.from({ length: 10 }, () => abc[randomInt(abc.length)]).join(''), until: Date.now() + 10 * 60000 };
    return { code: this.code.value, until: this.code.until };
  }
  claim(code: string, name: string, ip: string) {
    this.throttle.check(`link:${ip}`);
    const ok = this.code && this.code.until > Date.now() && sha(code.toUpperCase().replace(/[^A-Z0-9]/g, '')) === sha(this.code.value);
    if (!ok) { this.throttle.fail(`link:${ip}`); throw forbidden('Der Code ist falsch oder abgelaufen'); }
    this.code = null;
    const key = secret();
    this.db.set('link.source', { hash: sha(key), name, at: Date.now() } satisfies Source);
    this.hub.audit('Nido Home', 'Verknüpfung', `Mit „${name}“ verbunden`);
    this.changed();
    return { key, name: this.hub.settings().homeName };
  }
  /** Anfrage vom verbundenen Nido Home? Nur das kennt den Schlüssel. */
  trusted(req: IncomingMessage) {
    const k = /^Link (.+)$/.exec(req.headers.authorization || '')?.[1], s = this.source;
    if (!k || !s || sha(k) !== s.hash) return false;
    this.lastSeen = Date.now();
    return true;
  }
  /** Für wen Nido Home gerade fragt. Die Anmeldung hat dort schon stattgefunden. */
  actor(req: IncomingMessage): { user: NidoUser; sessionId: string; remote: boolean } | null {
    const user = this.auth.user(String(req.headers['x-nido-user'] || '')), role = String(req.headers['x-nido-role'] || '') as Role;
    if (!user || !ROLES.includes(role)) return null;
    return { user: { ...user, role }, sessionId: 'link', remote: req.headers['x-nido-remote'] === '1' };
  }
  receiveUsers(list: unknown) {
    if (!Array.isArray(list) || list.length > 500) throw bad('Ungültige Anfrage');
    this.auth.adopt(list.map((u) => ({ id: str(u?.id, 'Kennung', 60), name: str(u?.name, 'Name', 40), role: ROLES.includes(u?.role) ? (u.role as Role) : 'guest', color: str(u?.color, 'Farbe', 20) })));
    this.hub.emit({ type: 'changed', what: 'users' });
  }
  drop() { if (this.source) { this.db.set('link.source', null); this.hub.audit('Nido Home', 'Verknüpfung', 'getrennt'); this.changed(); } }
  /** Live-Meldungen an Nido Home: neue Fotos, Fortschritt, Warnungen */
  feed(ws: WebSocket) {
    const off = this.hub.subscribe((ev) => {
      if (ev.type === 'photo-progress' || ev.type === 'notification' || (ev.type === 'changed' && ['photos', 'albums', 'storage'].includes(ev.what))) ws.send(JSON.stringify(ev));
    });
    const beat = setInterval(() => { if (!this.source) { ws.close(4001); return; } this.lastSeen = Date.now(); ws.ping(); }, 25000);
    ws.on('error', () => {}); ws.on('close', () => { off(); clearInterval(beat); this.lastSeen = 0; });
  }

  // ---- Seite Nido Home ----
  async join(address: string, code: string) {
    if (this.cfg.storage) throw bad('Dieser Server hat Fotos, Dateien und Medien schon selbst');
    let u: URL;
    try { u = new URL(/^https?:\/\//.test(address) ? address : `http://${address}`); } catch { throw bad('Diese Adresse stimmt nicht'); }
    if (!u.port && u.protocol === 'http:') u.port = '8080';
    let info: HomeInfo;
    try { info = (await this.ask({ url: u.origin, cert: '', key: '', name: '' }, 'GET', '/api/info')).data as unknown as HomeInfo; } catch { throw bad('Unter dieser Adresse antwortet kein Nido Speicher'); }
    if (!Array.isArray(info.modules) || !info.modules.includes('storage')) throw bad('Dort läuft kein Nido Speicher');
    if (!info.setupDone) throw bad('Richte Nido Speicher zuerst ein');
    // Verschlüsselt, und ab jetzt nur noch mit genau diesem Zertifikat
    const local = ['localhost', '127.0.0.1'].includes(u.hostname);
    const t: Target = u.protocol === 'https:' ? { url: u.origin, cert: await certOf(u.hostname, Number(u.port || 443)), key: '', name: '' }
      : info.httpsPort ? { url: `https://${u.hostname}:${info.httpsPort}`, cert: await certOf(u.hostname, info.httpsPort), key: '', name: '' }
        : { url: u.origin, cert: '', key: '', name: '' };
    if (!t.cert && !local) throw bad('Nido Speicher bietet keine verschlüsselte Verbindung an');
    const r = await this.ask(t, 'POST', '/api/link/claim', { code, name: this.hub.settings().homeName });
    if (r.status !== 200) throw new HttpError(r.status === 429 ? 429 : 400, String(r.data.error || 'Das Verbinden hat nicht geklappt'));
    this.close(); this.stopped = false;
    this.db.set('link.target', { ...t, key: String(r.data.key), name: String(r.data.name) } satisfies Target);
    await this.sync();
    this.start(); this.changed();
  }
  async leave() {
    const t = this.target;
    if (t) { await this.ask(t, 'POST', '/api/link/drop').catch(() => {}); this.db.set('link.target', null); this.close(); }
    this.drop();
    this.changed();
  }
  private async sync() {
    const t = this.target;
    if (t) await this.ask(t, 'POST', '/api/link/users', { users: this.auth.users().map(({ id, name, role, color }) => ({ id, name, role, color })) });
  }
  start() {
    const t = this.target;
    if (!t || this.stopped || this.ws) return;
    const ws = new WebSocket(`${t.url.replace(/^http/, 'ws')}/ws`, { headers: { Authorization: `Link ${t.key}` }, ...pin(t), handshakeTimeout: 8000 });
    this.ws = ws;
    const beat = () => { if (this.alive) clearTimeout(this.alive); this.alive = setTimeout(() => ws.terminate(), 70000); };
    ws.on('open', () => { this.wait = 1000; beat(); this.setOnline(true); void this.sync().catch(() => {}); });
    ws.on('ping', beat);
    ws.on('message', (raw) => {
      let ev: ServerEvent; try { ev = JSON.parse(String(raw)) as ServerEvent; } catch { return; }
      if (ev.type === 'notification') this.hub.notify(ev.data.level, ev.data.text);
      else if (ev.type === 'changed' || ev.type === 'photo-progress') this.hub.emit(ev);
    });
    ws.on('error', () => {});
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null; if (this.alive) clearTimeout(this.alive);
      this.setOnline(false);
      if (!this.stopped) { this.timer = setTimeout(() => this.start(), this.wait); this.wait = Math.min(this.wait * 2, 30000); }
    });
  }
  close() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer); if (this.alive) clearTimeout(this.alive);
    const ws = this.ws; this.ws = null; ws?.terminate();
    this.agent?.destroy(); this.agent = null; this.online = false;
  }
  private setOnline(v: boolean) { if (this.online !== v) { this.online = v; this.changed(); } }
  private changed() { this.hub.emit({ type: 'changed', what: 'settings' }); }

  private open(t: Target, method: string, path: string, headers: OutgoingHttpHeaders): ClientRequest {
    const u = new URL(t.url), o = { host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port, method, path, headers: { ...headers, 'X-Nido': '1', ...(t.key ? { Authorization: `Link ${t.key}` } : {}) } };
    if (!t.key) return u.protocol === 'https:' ? httpsRequest({ ...o, ...pin(t) }) : httpRequest(o);
    this.agent ??= u.protocol === 'https:' ? new TlsAgent({ keepAlive: true, ...pin(t) }) : new Agent({ keepAlive: true });
    return u.protocol === 'https:' ? httpsRequest({ ...o, agent: this.agent as TlsAgent }) : httpRequest({ ...o, agent: this.agent });
  }
  /** Platten und RAID des verknüpften Nido Speicher. null = nichts verknüpft. */
  async hardware(): Promise<{ name: string; address: string; data: unknown } | null> {
    const t = this.target;
    if (!t) return null;
    const r = await this.ask(t, 'GET', '/api/hardware');
    if (r.status !== 200) throw new Error(String(r.data.error || `Antwort ${r.status}`));
    return { name: t.name, address: t.url, data: r.data };
  }
  private ask(t: Target, method: string, path: string, body?: unknown) {
    return new Promise<Reply>((ok, fail) => {
      const data = body === undefined ? '' : JSON.stringify(body);
      const q = this.open(t, method, path, data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {});
      q.setTimeout(8000, () => q.destroy(new Error('Zeit abgelaufen')));
      q.on('error', fail);
      q.on('response', async (r) => {
        try { const parts: Buffer[] = []; for await (const c of r) parts.push(c as Buffer); ok({ status: r.statusCode || 0, data: JSON.parse(Buffer.concat(parts).toString('utf8')) as Record<string, unknown> }); } catch (e) { fail(e); }
      });
      q.end(data);
    });
  }
  /** Reicht eine Anfrage an Nido Speicher weiter und die Antwort zurück, auch große Videos und Uploads */
  forward(req: IncomingMessage, res: ServerResponse, url: URL, user: NidoUser | null, remote: boolean) {
    const t = this.target;
    if (!t) throw new HttpError(404, 'Fotos, Dateien und Medien sind noch nicht verknüpft');
    const q = new URLSearchParams(url.search); q.delete('mk');
    const headers: OutgoingHttpHeaders = {};
    for (const h of PASS) if (req.headers[h] !== undefined) headers[h] = req.headers[h];
    if (user) { headers['X-Nido-User'] = user.id; headers['X-Nido-Role'] = user.role; if (remote) headers['X-Nido-Remote'] = '1'; }
    return new Promise<void>((done, fail) => {
      const out = this.open(t, req.method || 'GET', url.pathname + (q.size ? `?${q}` : ''), headers);
      const gone = () => fail(new HttpError(502, `„${t.name}“ ist gerade nicht erreichbar`));
      out.setTimeout(120000, () => out.destroy(new Error('Zeit abgelaufen')));
      out.on('error', () => { if (res.headersSent) { res.destroy(); done(); } else gone(); });
      out.on('response', (r) => {
        for (const [k, v] of Object.entries(r.headers)) if (v !== undefined && !SKIP.has(k)) res.setHeader(k, v);
        // 401 hieße für die App „abgemeldet“. Hier ist aber nur die Verknüpfung kaputt.
        if (r.statusCode === 401) { r.resume(); for (const k of res.getHeaderNames()) if (k.startsWith('content-')) res.removeHeader(k); fail(new HttpError(502, 'Die Verknüpfung gilt nicht mehr. Verbinde Nido Speicher in der Verwaltung neu.')); return; }
        res.writeHead(r.statusCode || 502);
        r.on('error', () => res.destroy()); r.pipe(res); r.on('end', done);
      });
      res.on('close', () => { if (!res.writableFinished) out.destroy(); done(); });
      req.pipe(out);
    });
  }
}

/** Nur genau dieses Zertifikat zählt. Der Name darin ist egal, weil sich Adressen im Heimnetz ändern. */
export const pin = (t: { cert: string }) => (t.cert ? { ca: t.cert, checkServerIdentity: () => undefined } : {});
export function certOf(host: string, port: number) {
  return new Promise<string>((ok, fail) => {
    const s = tlsConnect({ host, port, rejectUnauthorized: false }, () => {
      const raw = s.getPeerCertificate()?.raw; s.end();
      if (raw) ok(`-----BEGIN CERTIFICATE-----\n${raw.toString('base64').replace(/(.{64})/g, '$1\n').trimEnd()}\n-----END CERTIFICATE-----\n`); else fail(bad('Nido Speicher hat kein Zertifikat'));
    });
    s.setTimeout(8000, () => s.destroy(new Error('Zeit abgelaufen')));
    s.on('error', (e) => fail(bad(`Keine verschlüsselte Verbindung möglich: ${errText(e)}`)));
  });
}
