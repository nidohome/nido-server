import { createSocket } from 'node:dgram';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { ClientMessage, ServerEvent, Snapshot } from '@nido/shared';
import { startNido } from '../src/main.ts';

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(fn: () => unknown | Promise<unknown>, ms = 8000, what = 'Bedingung') {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await wait(50); }
  throw new Error(`Zeit abgelaufen: ${what}`);
}
/** Simulierte WiZ-Lampe, spricht das echte UDP-Protokoll */
export async function fakeWiz(mac = 'a8bb50aabbcc', port = 0) {
  const s = createSocket('udp4'), lamp = { state: false, dimming: 50, temp: 2700 } as Record<string, unknown>, log: string[] = [];
  s.on('message', (m, from) => {
    const q = JSON.parse(m.toString()); let result: object = {};
    if (q.method === 'getPilot') result = { mac, rssi: -55, ...lamp };
    if (q.method === 'getSystemConfig') result = { mac, moduleName: 'ESP01_SHRGB1C_31' };
    if (q.method === 'setPilot') { if ('r' in q.params) delete lamp.temp; if ('temp' in q.params) { delete lamp.r; delete lamp.g; delete lamp.b; } Object.assign(lamp, q.params); log.push(JSON.stringify(q.params)); result = { success: true }; }
    s.send(JSON.stringify({ method: q.method, env: 'pro', result }), from.port, from.address);
  });
  await new Promise<void>((ok) => s.bind(port, '127.0.0.1', ok));
  return { lamp, log, port: s.address().port, close: () => s.close() };
}
/** Nachgebautes WireGuard: Unter Linux ruft Nido die Programme wirklich auf, hier sollen sie nichts am Netz ändern */
export function fakeWireguard() {
  const bin = mkdtempSync(join(tmpdir(), 'wg-')), path = process.env.PATH;
  for (const n of ['wg', 'wg-quick']) writeFileSync(join(bin, n), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  process.env.PATH = `${bin}${delimiter}${path}`;
  return () => { process.env.PATH = path; rmSync(bin, { recursive: true, force: true }); };
}
export async function server(dir = mkdtempSync(join(tmpdir(), 'nido-')), over: Parameters<typeof startNido>[0] = {}) {
  const n = await startNido({ dataDir: dir, port: 0, httpsPort: 0, mdns: false, ...over }), base = `http://127.0.0.1:${n.cfg.port}`;
  return { ...n, dir, base, clean: async () => { await n.stop(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } };
}
/** Verhält sich wie eine installierte App: Bearer-Schlüssel statt Cookie */
export class App {
  base: string; token = ''; ws?: WebSocket; snap?: Snapshot; events: ServerEvent[] = []; private n = 0;
  constructor(base: string) { this.base = base; }
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const raw = body instanceof Uint8Array;
    const r = await fetch(this.base + path, { method, body: body === undefined ? undefined : raw ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body), headers: { 'X-Nido': '1', ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}), ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}), ...headers } });
    const text = await r.text(); let data: any = text; try { data = JSON.parse(text); } catch {}
    return { status: r.status, data, headers: r.headers };
  }
  async ok(method: string, path: string, body?: unknown) { const r = await this.req(method, path, body); if (r.status !== 200) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(r.data)}`); return r.data; }
  async login(name: string, password: string) { this.token = (await this.ok('POST', '/api/login', { name, password, wantToken: true })).token; return this; }
  async connect() {
    const ws = new WebSocket(this.base.replace('http', 'ws') + '/ws'); this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: this.token }));
    ws.onmessage = (e) => {
      const ev = JSON.parse(String(e.data)) as ServerEvent; this.events.push(ev);
      if (ev.type === 'snapshot') this.snap = ev.data;
      if (ev.type === 'device' && this.snap) this.snap.devices = [...this.snap.devices.filter((d) => d.id !== ev.data.id), ev.data];
    };
    await until(() => this.snap || this.events.some((e) => e.type === 'bye'), 3000, 'Snapshot');
    return this;
  }
  async send(m: { type: 'command'; deviceId: string; command: object; pin?: string } | { type: 'scene'; sceneId: string }) {
    const id = String(++this.n); this.ws!.send(JSON.stringify({ ...m, id } as ClientMessage));
    let r: any; await until(() => (r = this.events.find((e) => e.type === 'result' && e.id === id)), 20000, 'Antwort');
    return r as { ok: boolean; error?: string; needsPin?: boolean };
  }
}
export async function setup(base: string) {
  const a = new App(base);
  a.token = (await a.ok('POST', '/api/setup', { name: 'Anna', password: 'sehr-geheim-1', pin: '4826', homeName: 'Testhaus', wantToken: true })).token;
  return a;
}
