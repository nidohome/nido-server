import { randomBytes } from 'node:crypto';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { type TLSSocket, type Server as TlsServer, createServer as createTls } from 'node:tls';
import forge from 'node-forge';
import type { DirectState } from '@nido/shared';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import { bad, errText, isLocalIp } from '../core/util.ts';
import { findRouter } from './connect.ts';
import { lanAddresses } from './mdns.ts';
import { send } from '../api/http.ts';

interface Saved { on: boolean; host: string; external: number; mapped: boolean; publicIp: string; kind: DirectState['kind']; seen: number }
type Marked = TLSSocket & { nidoDirect?: string };
/** Mehr gibt es über diesen Eingang nicht: keine Anmeldung, keine Verwaltung, keine Geräte, keine Türen */
const OPEN = /^\/api\/(photos|albums|reach)(\/|$)/, CLOSED = /^\/api\/photos\/import(\/|$)/;
const norm = (fp: string) => fp.replaceAll(':', '').toLowerCase();

/**
 * Nido Connect: direkter Zugang für die Nido-Apps von unterwegs. Ein eigener Port, getrennt von Verwaltung und Web-Apps.
 * Schon beim Verbindungsaufbau muss ein Gerät seinen Schlüssel beweisen. Den bekommt es nur zu Hause, und er gilt nur zusammen mit seiner Anmeldung.
 * Ohne Schlüssel schließt der Server die Verbindung, bevor er eine einzige Anfrage liest.
 */
export class Direct {
  private cfg: Config; private db: Db; private tls: TlsServer | null = null; private open = new Set<TLSSocket>(); private busy = new Map<string, number>();
  private pair: { key: Buffer; cert: Buffer } | null = null; private handle: (q: IncomingMessage, s: ServerResponse) => void = () => {}; error = '';
  constructor(cfg: Config, db: Db) { this.cfg = cfg; this.db = db; }
  private get s(): Saved { return { on: false, host: '', external: this.cfg.directPort, mapped: false, publicIp: '', kind: 'unknown', seen: 0, ...this.db.get<Partial<Saved>>('direct', {}) }; }
  private save(p: Partial<Saved>) { this.db.set('direct', { ...this.s, ...p }); }
  get on() { return this.s.on && Boolean(this.tls); }
  private get v6() { return Object.values(networkInterfaces()).flat().filter((a) => a?.family === 'IPv6' && !a.internal && /^[23]/.test(a.address)).map((a) => a!.address)[0] || ''; }

  status(): DirectState {
    const s = this.s, n = this.db.one<{ n: number }>('SELECT count(*) n FROM direct_keys')!.n;
    return { on: s.on, port: this.cfg.directPort, external: s.external, host: s.host, publicIp: s.publicIp, kind: s.kind, mapped: s.mapped, ipv6: Boolean(this.v6), devices: n, seen: s.seen, lan: lanAddresses()[0] || '', error: this.error };
  }
  /** Adressen für Apps, die beste zuerst */
  addresses() {
    if (!this.on) return [];
    const s = this.s, v6 = this.v6;
    return [...(s.host ? [`https://${s.host}:${s.external}`] : []), ...(s.publicIp ? [`https://${s.publicIp}:${s.external}`] : []), ...(v6 ? [`https://[${v6}]:${this.cfg.directPort}`] : [])];
  }

  async init(pair: { key: Buffer; cert: Buffer }, handle: (q: IncomingMessage, s: ServerResponse) => void) { this.pair = pair; this.handle = handle; if (this.s.on) await this.listen().catch((e) => { this.error = errText(e); }); }
  async configure(p: { on?: boolean; host?: string; external?: number }) {
    if (p.host && !/^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(p.host)) throw bad('Bitte nur den Namen eintragen, zum Beispiel abc123.myfritz.net');
    if (p.on === false && this.s.mapped) await this.closePort().catch(() => {});
    this.save(p);
    if (p.on === false) await this.shut();
    if (p.on) { if (!this.pair) throw bad('Dafür braucht der Server HTTPS'); await this.listen(); await this.look().catch(() => {}); }
  }

  private async listen() {
    if (this.tls || !this.pair) return;
    const http = createServer((q, r) => this.serve(q, r)); http.requestTimeout = 0; http.headersTimeout = 20000; http.maxRequestsPerSocket = 10000;
    const tls = createTls({ ...this.pair, requestCert: true, rejectUnauthorized: false, minVersion: 'TLSv1.3', handshakeTimeout: 8000 }, (sock: Marked) => {
      // Wer hier ankommt, hat beim Handschlag bewiesen, dass er den Schlüssel zu seinem Zertifikat besitzt. Ob wir es kennen, steht in der Datenbank.
      const fp = sock.getPeerCertificate()?.fingerprint256, id = fp && this.db.one<{ session_id: string }>('SELECT session_id FROM direct_keys WHERE fp = ?', norm(fp))?.session_id;
      if (!id) { sock.destroy(); return; }
      sock.nidoDirect = id;
      if (!isLocalIp(sock.remoteAddress) && Date.now() - this.s.seen > 60000) this.save({ seen: Date.now() });
      http.emit('connection', sock);
    });
    // Wer nur Verbindungen öffnet, ohne sich auszuweisen, darf den Server nicht ausbremsen
    tls.maxConnections = 300;
    tls.on('connection', (raw) => {
      const ip = raw.remoteAddress || '', n = (this.busy.get(ip) || 0) + 1;
      if (n > 40) { raw.destroy(); return; }
      this.busy.set(ip, n); raw.on('error', () => {}); raw.on('close', () => { const m = (this.busy.get(ip) || 1) - 1; if (m) this.busy.set(ip, m); else this.busy.delete(ip); });
    });
    tls.on('secureConnection', (x) => { this.open.add(x); x.on('error', () => {}); x.on('close', () => this.open.delete(x)); }); tls.on('tlsClientError', () => {});
    await new Promise<void>((ok, no) => { tls.once('error', (e: NodeJS.ErrnoException) => no(bad(e.code === 'EADDRINUSE' ? `Port ${this.cfg.directPort} ist auf diesem Gerät schon belegt` : errText(e)))); tls.listen(this.cfg.directPort, () => ok()); });
    tls.on('error', () => {}); this.cfg.directPort = (tls.address() as { port: number }).port; this.tls = tls; this.error = '';
  }
  private serve(q: IncomingMessage, r: ServerResponse) {
    const path = new URL(q.url || '/', 'http://nido').pathname, id = (q.socket as Marked).nidoDirect;
    // Gesperrte Geräte verlieren den Zugang sofort, auch in einer offenen Verbindung
    if (!id || !this.db.one('SELECT 1 FROM direct_keys WHERE session_id = ?', id)) { q.socket.destroy(); return; }
    if (!OPEN.test(path) || CLOSED.test(path) || path.includes('%')) { send(r, 404, { error: 'Das geht nur zu Hause' }); return; }
    this.handle(q, r);
  }
  private async shut() { const t = this.tls; this.tls = null; for (const x of this.open) x.destroy(); if (t) await new Promise<void>((ok) => t.close(() => ok())); }
  close() { return this.shut(); }

  // ---- Schlüssel für ein Gerät ----
  has(sessionId: string) { return Boolean(this.db.one('SELECT 1 FROM direct_keys WHERE session_id = ?', sessionId)); }
  /** Der geheime Teil verlässt den Server genau einmal und wird hier nicht gespeichert */
  async issue(sessionId: string) {
    const { generate } = (await import('selfsigned')).default, p = generate([{ name: 'commonName', value: 'Nido Connect' }], { days: 3650, keySize: 2048, algorithm: 'sha256', extensions: [{ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true }, { name: 'extKeyUsage', clientAuth: true }] });
    const cert = forge.pki.certificateFromPem(p.cert), password = randomBytes(18).toString('base64url');
    const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), fp = forge.md.sha256.create().update(der).digest().toHex();
    const p12 = forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(forge.pki.privateKeyFromPem(p.private), [cert], password, { algorithm: '3des' })).getBytes();
    this.db.run('INSERT INTO direct_keys (session_id, fp, created) VALUES (?,?,?) ON CONFLICT (session_id) DO UPDATE SET fp = excluded.fp, created = excluded.created', sessionId, fp, Date.now());
    return { p12: Buffer.from(p12, 'binary').toString('base64'), password };
  }

  // ---- Router ----
  /** Fragt nur den eigenen Router nach der Adresse des Anschlusses, keinen fremden Dienst */
  async look() {
    if (!this.tls || !this.cfg.mdns) return;
    const r = await findRouter().catch(() => null), ip = r ? await r.externalIp().catch(() => '') : '';
    // Inzwischen ausgeschaltet oder beendet
    if (!this.tls) return;
    const own = /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && ip !== '0.0.0.0' && !isLocalIp(ip) && !/^(100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])|192\.0\.0)\./.test(ip);
    this.save({ publicIp: own ? ip : '', kind: !r ? 'unknown' : own ? 'ok' : 'cgnat' });
    // Manche Router vergessen Freigaben nach einem Neustart
    if (r && own && this.s.mapped) await r.map(this.s.external, lanAddresses()[0], 'TCP', this.cfg.directPort).catch(() => this.save({ mapped: false }));
  }
  async openPort() {
    if (!this.on) throw bad('Schalte Nido Connect zuerst ein');
    const r = await findRouter().catch(() => null); if (!r) throw bad('Dein Router erlaubt keine automatische Freigabe. Richte sie von Hand ein.');
    const ip = lanAddresses().find((a) => a.split('.').slice(0, 3).join('.') === r.ip.split('.').slice(0, 3).join('.')) || lanAddresses()[0];
    await r.map(this.s.external, ip, 'TCP', this.cfg.directPort).catch(() => { throw bad('Der Router hat die Freigabe abgelehnt. Richte sie von Hand ein.'); });
    this.save({ mapped: true }); await this.look();
  }
  private async closePort() { const r = await findRouter(); await r.unmap(this.s.external, 'TCP'); this.save({ mapped: false }); }
}
