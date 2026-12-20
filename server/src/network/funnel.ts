import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FunnelState } from '@nido/shared';
import type { Db } from '../core/db.ts';
import { bad, errText } from '../core/util.ts';
import { send } from '../api/http.ts';
import type { Tailnet } from './tailnet.ts';

type Guest = IncomingMessage & { nidoGuest?: string };
/** Mehr gibt es hier nicht. Keine Anmeldung, keine Verwaltung, keine Dateien */
const OPEN = /^\/l\/(-\/(guest|live)\.(js|css)|[\w-]{16,64}(\/(info|open|upload|live(\/(info|qr\.svg))?|p\/[\w-]{1,64}\/(thumb|preview|file)))?)$/;
/** Andere Ports erlaubt Tailscale für öffentliche Zugänge nicht */
const PORTS = [443, 8443, 10000];
/** Adresse, von der ein Gast kommt. Nur am Gäste-Eingang, dort setzt sie das Tailscale auf diesem Gerät. */
export const guestIp = (q: IncomingMessage) => (q as Guest).nidoGuest;

/**
 * Foto-Links von überall, über Tailscale Funnel. Freiwillig und ohne Portfreigabe.
 * Tailscale leitet nur verschlüsselt weiter, entschlüsselt wird erst auf diesem Gerät. Dahinter liegt ein eigener Eingang, der ausschließlich die Gästeseite kennt.
 * Der Zugang hängt an einem laufenden Programm: Endet Nido, ist er weg und zeigt nicht auf etwas anderes, das später an diesem Port läuft.
 */
export class Funnel {
  private db: Db; private tail: Tailnet; private http: Server | null = null; private child: ChildProcess | null = null; private timer: NodeJS.Timeout | null = null;
  private now: { state: FunnelState['state']; url: string; authUrl: string; error: string } = { state: 'off', url: '', authUrl: '', error: '' }; private handle: (q: IncomingMessage, s: ServerResponse) => void = () => {}; private closing = false; private run = 0;
  constructor(db: Db, tail: Tailnet) { this.db = db; this.tail = tail; }
  get on() { return this.db.get('funnel.on', false); }
  /** Öffentliche Adresse, leer solange der Zugang nicht steht */
  get url() { return this.now.state === 'online' ? this.now.url : ''; }
  async status(): Promise<FunnelState> { return { ...this.now, name: (await this.tail.status(false)).name || (await this.tail.dnsName()) }; }

  init(handle: (q: IncomingMessage, s: ServerResponse) => void) { this.handle = handle; if (this.on) void this.start(); }
  async set(on: boolean) {
    if (on && !(await this.tail.address())) throw bad('Dafür muss zuerst Tailscale verbunden sein');
    this.db.set('funnel.on', on);
    if (on) void this.start(); else await this.stop();
  }

  private async listen() {
    if (this.http) return (this.http.address() as AddressInfo).port;
    const s = createServer((q: Guest, r) => {
      let path = ''; try { path = new URL(q.url || '/', 'http://nido').pathname; } catch { /* bleibt leer */ }
      if (!OPEN.test(path) || !(q.method === 'GET' || q.method === 'HEAD' || (q.method === 'POST' && path.endsWith('/open')) || (q.method === 'PUT' && path.endsWith('/upload')))) { r.setHeader('Connection', 'close'); send(r, 404, { error: 'Nicht gefunden' }); return; }
      q.nidoGuest = String(q.headers['x-forwarded-for'] || '').split(',').pop()!.trim().slice(0, 60) || 'unbekannt';
      // Gäste haben kein Konto. Was nach einer Anmeldung aussieht, kommt gar nicht erst weiter.
      for (const h of ['cookie', 'authorization', 'origin']) delete q.headers[h];
      this.handle(q, r);
    });
    // Große Videos dürfen lange dauern. Wer verbunden bleibt, ohne etwas zu schicken, fliegt nach zwei Minuten raus.
    s.headersTimeout = 15000; s.requestTimeout = 0; s.setTimeout(120000); s.maxConnections = 300;
    await new Promise<void>((ok, no) => { s.once('error', no); s.listen(0, '127.0.0.1', ok); });
    this.http = s; return (s.address() as AddressInfo).port;
  }

  private async start() {
    const id = ++this.run, stale = () => id !== this.run || this.closing || !this.on;
    if (this.timer) clearTimeout(this.timer); this.timer = null;
    this.now = { state: 'starting', url: '', authUrl: '', error: '' };
    const again = (error: string) => { if (stale()) return; this.now = { state: 'error', url: '', authUrl: '', error }; this.timer = setTimeout(() => void this.start(), 20000); this.timer.unref(); };
    try {
      const t = (await this.tail.address()) ? this.tail.tool() : null; if (stale()) return;
      if (!t) { again('Tailscale ist gerade nicht verbunden. Sobald es wieder da ist, gehen die Links von selbst.'); return; }
      this.sweep();
      const port = await this.listen(), used = await this.busy(); if (stale()) return;
      const https = PORTS.find((p) => !used.has(p)); if (!https) { again('Alle Ports, die Tailscale dafür erlaubt, sind auf diesem Gerät schon vergeben.'); return; }
      const c = spawn(t.bin, [...t.args, 'funnel', `--https=${https}`, `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'], env: t.env }); this.child = c;
      if (c.pid) this.db.set('funnel.pid', c.pid);
      let out = '';
      const read = (b: Buffer) => {
        out = (out + b.toString()).slice(-4000); if (stale()) return;
        const url = /https:\/\/([a-z0-9-]+\.)+ts\.net(:\d+)?/i.exec(out)?.[0], ask = /https:\/\/login\.tailscale\.com\/[\w./?=&%-]+/.exec(out)?.[0];
        if (url && /available on the internet/i.test(out)) this.now = { state: 'online', url, authUrl: '', error: '' };
        else if (ask) this.now = { state: 'approve', url: '', authUrl: ask, error: '' };
      };
      c.stdout.on('data', read); c.stderr.on('data', read);
      c.on('error', (e) => { out += errText(e); });
      c.on('close', () => {
        if (this.child === c) { this.child = null; this.db.set('funnel.pid', 0); } if (stale()) return;
        const line = out.trim().split('\n').pop() || ''; console.warn('Tailscale Funnel:', line);
        again(/denied|operator|permission/i.test(out) ? 'Nido darf Tailscale auf diesem Gerät nicht steuern. Auf Linux hilft einmal: sudo tailscale set --operator=$USER' : /failed to connect|not running/i.test(out) ? 'Nido erreicht das Tailscale auf diesem Gerät nicht.' : `Tailscale meldet: ${line.slice(0, 200) || 'unerwartet beendet'}`);
      });
    } catch (e) { again(errText(e)); }
  }
  /** Ports, auf denen jemand selbst schon etwas über Tailscale anbietet. Die fasst Nido nicht an, sonst würde Privates öffentlich. */
  private async busy() {
    const used = new Set<number>(), look = (c: { TCP?: object; Web?: object; Foreground?: Record<string, object> }) => { for (const k of Object.keys(c.TCP || {})) used.add(Number(k)); for (const k of Object.keys(c.Web || {})) used.add(Number(k.split(':').pop())); for (const f of Object.values(c.Foreground || {})) look(f); };
    look(JSON.parse((await this.tail.ask('serve', 'status', '--json')) || '{}')); return used;
  }
  /** Ist Nido beim letzten Mal abgestürzt, läuft der alte Zugang vielleicht noch */
  private sweep() {
    const pid = this.db.get('funnel.pid', 0); if (!pid || this.child || process.platform === 'win32') return;
    try { if (/ funnel --https=\d+ http:\/\/127\.0\.0\.1:/.test(execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }))) process.kill(pid); } catch { /* läuft nicht mehr */ }
    this.db.set('funnel.pid', 0);
  }
  private async stop() {
    this.run++; if (this.timer) clearTimeout(this.timer); this.timer = null; this.now = { state: 'off', url: '', authUrl: '', error: '' };
    const c = this.child, h = this.http; this.child = null; this.http = null;
    h?.close(); h?.closeAllConnections();
    if (c && c.exitCode === null && c.signalCode === null) await new Promise<void>((ok) => { const t = setTimeout(() => { c.kill('SIGKILL'); ok(); }, 4000); c.on('close', () => { clearTimeout(t); ok(); }); c.kill('SIGINT'); });
    this.db.set('funnel.pid', 0);
  }
  async close() { this.closing = true; await this.stop(); }
}
