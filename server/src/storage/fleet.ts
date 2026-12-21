import { randomInt } from 'node:crypto';
import { statfsSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { FleetDevice, Hardware } from '@nido/shared';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import type { Hub } from '../home/hub.ts';
import { type Link, certOf } from '../network/link.ts';
import { type Found, browse, lanAddresses } from '../network/mdns.ts';
import { HttpError, Throttle, bad, errText, forbidden, notFound, secret, sha, uid } from '../core/util.ts';
import { demoFleet } from './hardware-demo.ts';
import { type Sys, readHardware, realSys } from './hardware.ts';
import type { Storage } from './storage.ts';

const LEVEL: Record<string, string> = { raid0: 'RAID 0', raid1: 'RAID 1', raid5: 'RAID 5', raid6: 'RAID 6', raid10: 'RAID 10', raidz1: 'RAID-Z1', raidz2: 'RAID-Z2', raidz3: 'RAID-Z3', mirror: 'Spiegel', shr1: 'SHR', shr2: 'SHR-2', linear: 'Verbund', single: 'Einzelne Platte' };
const HOT = 60, COOL = 55;

/**
 * Dieses Gerät: liest jede Minute Platten und Verbünde aus und meldet, wenn sich etwas ändert.
 * Wird ein RAID gerade wiederhergestellt, ruhen Fotosuche und Foto-Backup. Das schont die Platten und das RAID ist schneller fertig.
 */
export class Machine {
  private db: Db; private hub: Hub; private st: Storage; private sys: Sys; private extra: () => Array<{ name: string; path: string }>;
  private last: Hardware | null = null; private timer: NodeJS.Timeout | null = null;
  readonly id: string; name: () => string;
  constructor(db: Db, hub: Hub, st: Storage, name: () => string, extra: () => Array<{ name: string; path: string }> = () => [], sys: Sys = realSys()) {
    this.db = db; this.hub = hub; this.st = st; this.sys = sys; this.name = name; this.extra = extra;
    this.id = db.get('server.id', '') || (() => { const id = uid(); db.set('server.id', id); return id; })();
  }
  get bays() { return this.db.get('hardware.bays', 0); }
  /** Eigener Name oder, solange keiner vergeben ist, der Name im Heimnetz */
  get title() { return this.db.get('hardware.name', '') || this.name(); }
  set(p: { bays?: number; name?: string }) { if (p.bays !== undefined) this.db.set('hardware.bays', p.bays); if (p.name !== undefined) this.db.set('hardware.name', p.name); this.read(); this.hub.emit({ type: 'changed', what: 'hardware' }); }
  read(): Hardware {
    const folders = [...this.st.sources().map((s) => ({ name: s.name, path: s.path })), ...this.extra()];
    const h = readHardware(this.sys, { id: this.id, name: this.title, bays: this.bays, folders, statfs: (p) => { try { const f = statfsSync(p); return { size: f.blocks * f.bsize, free: f.bavail * f.bsize }; } catch { return null; } } });
    this.watch(h); this.last = h;
    return h;
  }
  now() { return this.last || this.read(); }
  start(every = 60000) { if (!this.timer && this.read().supported) { this.timer = setInterval(() => { try { this.read(); } catch (e) { console.warn('Platten auslesen:', errText(e)); } }, every); this.timer.unref(); } }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  /** Läuft auf einem Verbund mit Nido-Ordnern gerade eine Wiederherstellung? */
  busy() { return Boolean(this.last?.pools.some((p) => p.state === 'rebuilding' && p.folders.length)); }

  /** Meldet jede Änderung genau einmal, auch über einen Neustart hinweg */
  private watch(h: Hardware) {
    const seen = this.db.get<Record<string, string>>('hardware.seen', {}), next: Record<string, string> = {}, where = h.model || h.name;
    for (const p of h.pools) {
      if (p.tech === 'network' || p.tech === 'disk') continue;
      const was = seen[p.id], is = p.state === 'checking' ? 'ok' : p.state; next[p.id] = is;
      if (was === is || (!was && is === 'ok')) continue;
      const name = `${LEVEL[p.level] || p.level} „${p.name}“ auf ${where}`;
      if (is === 'degraded') this.hub.notify('alarm', `${name}: ${p.missing === 1 ? 'Eine Platte fehlt' : `${p.missing} Platten fehlen`}. Deine Daten sind noch da, aber ohne Reserve. Tausche die Platte bald.`);
      else if (is === 'failed') this.hub.notify('alarm', `${name} ist ausgefallen. Nido schreibt dort nichts mehr. Hol dir Hilfe, bevor du Platten tauschst.`);
      else if (is === 'rebuilding') this.hub.notify('info', `${name} wird wiederhergestellt. Fotosuche und Foto-Backup warten, bis es fertig ist.`);
      else if (is === 'ok' && was) this.hub.notify('info', `${name} ist wieder vollständig.`);
    }
    for (const d of h.disks) {
      if (d.temp === undefined) continue;
      const key = `temp:${d.id}`, hot = d.temp >= HOT || (seen[key] === 'hot' && d.temp > COOL); next[key] = hot ? 'hot' : 'ok';
      if (hot && seen[key] !== 'hot') this.hub.notify('warn', `Die Platte in ${d.slot} von ${where} ist ${d.temp} °C warm. Sorge für mehr Luft um das Gerät.`);
    }
    const changed = JSON.stringify(seen) !== JSON.stringify(next);
    if (changed) { this.db.set('hardware.seen', next); this.hub.emit({ type: 'changed', what: 'hardware' }); }
  }
}

interface Peer { id: string; name: string; url: string; cert: string; key: string; seenAt: number; last?: Hardware }
interface Viewer { hash: string; id: string; name: string; at: number }

/**
 * Alle Nido-Geräte im Zuhause und was in ihnen steckt.
 * Gefunden werden sie im Heimnetz (mDNS). In die Platten schauen darf nur, wer gekoppelt ist: mit einem Code vom anderen Gerät, wie beim Verknüpfen.
 * Das verknüpfte Nido Speicher ist ohne Code dabei.
 */
export class Fleet {
  private cfg: Config; private db: Db; private hub: Hub; private link: Link; private me: Machine;
  private found = new Map<string, Found>(); private stopBrowse: (() => void) | null = null;
  private code: { value: string; until: number } | null = null; private throttle = new Throttle();
  constructor(cfg: Config, db: Db, hub: Hub, link: Link, me: Machine) { this.cfg = cfg; this.db = db; this.hub = hub; this.link = link; this.me = me; }
  private get peers() { return this.db.get<Peer[]>('fleet.peers', []); }
  private get viewers() { return this.db.get<Viewer[]>('fleet.viewers', []); }

  start() { if (this.cfg.mdns && !this.stopBrowse) this.stopBrowse = browse((f) => { if (f.id !== this.me.id) { const isNew = !this.found.has(f.id); this.found.set(f.id, f); if (isNew) this.hub.emit({ type: 'changed', what: 'hardware' }); } }); }
  stop() { this.stopBrowse?.(); this.stopBrowse = null; }

  async list(demo = false): Promise<{ devices: FleetDevice[]; viewers: Array<{ id: string; name: string; at: number }> }> {
    const now = Date.now(), out = new Map<string, FleetDevice>(), lan = lanAddresses()[0];
    out.set(this.me.id, { id: this.me.id, name: this.me.title, address: lan ? `http://${lan}:${this.cfg.port}` : '', via: 'self', online: true, seenAt: now, hardware: this.me.read() });
    const linked = this.link.state()?.role === 'home' ? this.link.hardware().then((r) => {
      if (!r) return;
      const h = r.data as Hardware; out.set(h.id, { id: h.id, name: r.name, address: r.address, via: 'link', online: true, seenAt: now, hardware: h });
    }, (e) => { const s = this.link.state()!; out.set('link', { id: 'link', name: s.name, address: s.address || '', via: 'link', online: false, seenAt: 0, error: errText(e) }); }) : null;
    const peers = this.peers, asked = peers.map(async (p) => {
      try {
        const h = await call(p, 'GET', '/api/hardware') as Hardware;
        p.seenAt = now; p.last = h; p.name = h.name || p.name;
        out.set(p.id, { id: p.id, name: p.name, address: p.url, via: 'paired', online: true, seenAt: now, hardware: h });
      } catch (e) { out.set(p.id, { id: p.id, name: p.name, address: p.url, via: 'paired', online: false, seenAt: p.seenAt, ...(p.last ? { hardware: p.last } : {}), error: errText(e) }); }
    });
    await Promise.all([linked, ...asked]);
    if (peers.length) this.db.set('fleet.peers', peers);
    for (const f of this.found.values()) if (!out.has(f.id) && now - f.at < 5 * 60000) out.set(f.id, { id: f.id, name: f.home && f.name === 'Nido Server' ? `Nido (${f.home})` : f.name, address: f.address, via: 'found', online: true, seenAt: f.at });
    const devices = [...out.values(), ...(demo ? demoFleet() : [])];
    return { devices, viewers: this.viewers.map(({ id, name, at }) => ({ id, name, at })) };
  }

  // ---- Koppeln, Seite des Geräts, in das man schauen will ----
  startCode() {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    this.code = { value: Array.from({ length: 8 }, () => abc[randomInt(abc.length)]).join(''), until: Date.now() + 10 * 60000 };
    return { code: this.code.value, until: this.code.until };
  }
  claim(code: string, id: string, name: string, ip: string) {
    this.throttle.check(`fleet:${ip}`);
    const ok = this.code && this.code.until > Date.now() && sha(code.toUpperCase().replace(/[^A-Z0-9]/g, '')) === sha(this.code.value);
    if (!ok) { this.throttle.fail(`fleet:${ip}`); throw forbidden('Der Code ist falsch oder abgelaufen'); }
    this.code = null;
    const key = secret();
    this.db.set('fleet.viewers', [...this.viewers.filter((v) => v.id !== id), { hash: sha(key), id, name, at: Date.now() }]);
    this.hub.audit(name, 'Speicher', 'darf jetzt Platten und RAID sehen');
    return { key, id: this.me.id, name: this.me.title };
  }
  /** Fragt ein gekoppeltes Gerät? Es darf nur Platten und RAID sehen, keine Dateien. */
  trusted(req: IncomingMessage) { const k = /^Peer (.+)$/.exec(req.headers.authorization || '')?.[1]; return Boolean(k && this.viewers.some((v) => v.hash === sha(k))); }
  forget(id: string) { this.db.set('fleet.viewers', this.viewers.filter((v) => v.id !== id)); }

  // ---- Koppeln, Seite des Geräts, das schauen will ----
  async pair(address: string, code: string) {
    let u: URL;
    try { u = new URL(/^https?:\/\//.test(address) ? address : `http://${address}`); } catch { throw bad('Diese Adresse stimmt nicht'); }
    if (!u.port && u.protocol === 'http:') u.port = '8080';
    let info: { setupDone?: boolean; httpsPort?: number };
    try { info = await call({ url: u.origin, cert: '', key: '' }, 'GET', '/api/info') as typeof info; } catch { throw bad('Unter dieser Adresse antwortet kein Nido'); }
    if (!info.setupDone) throw bad('Richte das andere Nido zuerst ein');
    const local = ['localhost', '127.0.0.1'].includes(u.hostname);
    const t = u.protocol === 'https:' ? { url: u.origin, cert: await certOf(u.hostname, Number(u.port || 443)) } : info.httpsPort ? { url: `https://${u.hostname}:${info.httpsPort}`, cert: await certOf(u.hostname, info.httpsPort) } : { url: u.origin, cert: '' };
    if (!t.cert && !local) throw bad('Das andere Nido bietet keine verschlüsselte Verbindung an');
    const r = await call({ ...t, key: '' }, 'POST', '/api/fleet/claim', { code, id: this.me.id, name: this.me.title }) as { key: string; id: string; name: string };
    if (r.id === this.me.id) throw bad('Das ist dieses Gerät');
    this.db.set('fleet.peers', [...this.peers.filter((p) => p.id !== r.id), { id: r.id, name: r.name, url: t.url, cert: t.cert, key: r.key, seenAt: Date.now() }]);
    this.found.delete(r.id); this.hub.emit({ type: 'changed', what: 'hardware' });
    return { id: r.id, name: r.name };
  }
  /** Gekoppelte Geräte, in die dieses Nido schauen darf */
  paired() { return this.peers.map(({ id, name, url }) => ({ id, name, url })); }
  /** Anfrage an ein gekoppeltes Gerät, etwa an Nido AI auf dem Mac mini. Lange Wartezeit, weil ein Modell rechnet. */
  ask(id: string, method: string, path: string, body?: unknown, timeout = 6000) {
    const p = this.peers.find((x) => x.id === id);
    if (!p) throw notFound('Dieses Gerät ist nicht gekoppelt');
    return call(p, method, path, body, timeout);
  }
  unpair(id: string) { this.db.set('fleet.peers', this.peers.filter((p) => p.id !== id)); this.hub.emit({ type: 'changed', what: 'hardware' }); }
}

/** Eine Anfrage an ein anderes Nido, mit festgenageltem Zertifikat */
function call(t: { url: string; cert: string; key: string }, method: string, path: string, body?: unknown, timeout = 6000) {
  return new Promise<unknown>((ok, fail) => {
    const u = new URL(t.url), data = body === undefined ? '' : JSON.stringify(body);
    const o = { host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port, method, path, headers: { 'X-Nido': '1', ...(t.key ? { Authorization: `Peer ${t.key}` } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } };
    const q = u.protocol === 'https:' ? httpsRequest({ ...o, ...(t.cert ? { ca: t.cert, checkServerIdentity: () => undefined } : {}) }) : httpRequest(o);
    q.setTimeout(timeout, () => q.destroy(new Error('Keine Antwort')));
    q.on('error', (e) => fail(new HttpError(502, /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|Keine Antwort|ETIMEDOUT/.test(errText(e)) ? 'Nicht erreichbar' : errText(e))));
    q.on('response', async (r) => {
      try {
        const parts: Buffer[] = []; for await (const c of r) parts.push(c as Buffer);
        const j = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
        const code = r.statusCode || 0, claim = path.endsWith('/claim');
        // Beim Koppeln zählt die Antwort des anderen Geräts (falscher Code, zu viele Versuche). Danach heißt 401: der Schlüssel gilt nicht mehr.
        if (code >= 400) fail(claim ? new HttpError(code === 429 || code === 403 ? code : 502, j.error || 'Das Koppeln hat nicht geklappt') : new HttpError(502, code === 401 ? 'Die Kopplung gilt nicht mehr. Kopple das Gerät neu.' : j.error || `Antwort ${code}`)); else ok(j);
      } catch (e) { fail(e); }
    });
    q.end(data);
  });
}
