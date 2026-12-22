import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import QRCode from 'qrcode';
import type { TailnetState } from '@nido/shared';
import { formatDate } from '@nido/shared/format';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import type { Hub } from '../home/hub.ts';
import { bad, errText, isTailnetIp } from '../core/util.ts';

const run = promisify(execFile), OWN = 'nido-ts', NAME = /[^a-z0-9-]+/g;
interface Raw { BackendState?: string; AuthURL?: string; Self?: { TailscaleIPs?: string[]; DNSName?: string; KeyExpiry?: string } }

/**
 * Zugriff von unterwegs ohne Portfreigabe, über Tailscale. Freiwillig.
 * Läuft Tailscale schon auf diesem Gerät, erkennt Nido das nur. Sonst startet Nido sein eigenes, das im Docker-Image steckt.
 * Immer mit eigener Netzwerkkarte, nie im „userspace“-Betrieb: Dort käme jeder Zugriff scheinbar vom Server selbst und gälte als „zu Hause“.
 */
export class Tailnet {
  private cfg: Config; private db: Db; private hub: Hub; private dir: string; private bin: string;
  private daemon: ChildProcess | null = null; private up: ChildProcess | null = null; private error = ''; private again: NodeJS.Timeout | null = null; private closing = false;
  constructor(cfg: Config, db: Db, hub: Hub) {
    this.cfg = cfg; this.db = db; this.hub = hub; this.dir = join(cfg.dataDir, 'tailscale');
    this.bin = [process.env.NIDO_TAILSCALE || '', '/usr/local/bin', '/usr/sbin', '/usr/bin'].find((d) => d && existsSync(join(d, 'tailscaled')) && existsSync(join(d, 'tailscale'))) || '';
  }
  private get on() { return this.db.get('tailnet.on', false); }
  /** Tailscale, das nicht von Nido stammt */
  private get extern() { if (process.env.NIDO_TAILSCALE) return ''; return Object.entries(networkInterfaces()).filter(([n]) => n !== OWN).flatMap(([, l]) => l || []).find((a) => a.family === 'IPv4' && isTailnetIp(a.address))?.address || ''; }
  private get supported() { return Boolean(this.bin) && (process.platform === 'linux' || Boolean(process.env.NIDO_TAILSCALE)); }
  private cli(...args: string[]) { return run(join(this.bin, 'tailscale'), ['--socket', join(this.dir, 'd.sock'), ...args], { timeout: 10000 }); }
  private async raw(): Promise<Raw> { try { return JSON.parse((await this.cli('status', '--json')).stdout) as Raw; } catch { return {}; } }

  /** Womit sich das Tailscale auf diesem Gerät steuern lässt, das eigene oder ein vorhandenes */
  tool(): { bin: string; args: string[]; env: NodeJS.ProcessEnv } | null {
    if (this.daemon) return { bin: join(this.bin, 'tailscale'), args: ['--socket', join(this.dir, 'd.sock')], env: process.env };
    // Die App für den Mac ist zugleich das Programm für die Befehlszeile, wenn man es ihr sagt
    const bin = this.extern && ['/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/bin/tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe'].find((f) => existsSync(f));
    return bin ? { bin, args: [], env: { ...process.env, TAILSCALE_BE_CLI: '1' } } : null;
  }
  async ask(...args: string[]) { const t = this.tool(); if (!t) throw bad('Nido findet das Programm von Tailscale auf diesem Gerät nicht'); return (await run(t.bin, [...t.args, ...args], { timeout: 10000, env: t.env })).stdout; }
  /** Voller Name bei Tailscale, auch wenn es nicht von Nido gestartet wurde */
  async dnsName() { try { return ((JSON.parse(await this.ask('status', '--json')) as Raw).Self?.DNSName || '').replace(/\.$/, ''); } catch { return ''; } }

  /** Adresse des Servers im Tailscale-Netz, leer wenn nicht verbunden */
  async address() { const s = await this.status(false); return s.state === 'online' ? s.ip : ''; }
  async status(qr = true): Promise<TailnetState> {
    const base = { supported: this.supported, extern: false, authUrl: '', qr: '', ip: '', name: '', expiresAt: 0, error: '', port: this.cfg.port };
    const ex = this.daemon ? '' : this.extern;
    if (ex) return { ...base, extern: true, state: 'online', ip: ex };
    if (!this.on) return { ...base, state: 'off' };
    if (!this.daemon) return { ...base, state: this.error ? 'error' : 'starting', error: this.error };
    const r = await this.raw(), self = r.Self, ip = self?.TailscaleIPs?.find((a) => isTailnetIp(a) && a.includes('.')) || '', url = /^https:\/\/[\w.-]+\/\S+$/.test(r.AuthURL || '') ? r.AuthURL! : '';
    const state = r.BackendState === 'Running' && ip ? 'online' : r.BackendState === 'NeedsMachineAuth' ? 'approve' : url ? 'login' : this.error ? 'error' : 'starting';
    const expires = Date.parse(self?.KeyExpiry || '') || 0;
    return { ...base, state, authUrl: state === 'login' ? url : '', qr: state === 'login' && qr ? await QRCode.toString(url, { type: 'svg', margin: 1 }) : '', ip: state === 'online' ? ip : '', name: (self?.DNSName || '').replace(/\.$/, ''), expiresAt: state === 'online' ? expires : 0, error: state === 'error' ? this.error : '' };
  }

  async set(on: boolean) {
    if (on && this.extern && !this.daemon) throw bad('Tailscale läuft auf diesem Gerät schon, du musst hier nichts einschalten.');
    if (on && !this.supported) throw bad('Nido kann Tailscale hier nicht selbst starten. Installiere es auf diesem Gerät, dann erkennt Nido es von allein.');
    this.db.set('tailnet.on', on); this.error = '';
    if (on) this.start(); else await this.stop();
  }
  async logout() { if (this.daemon) await this.cli('logout').catch(() => {}); await this.set(false); }

  start() {
    if (!this.on || !this.supported || this.daemon || this.closing || this.extern) return;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const d = spawn(join(this.bin, 'tailscaled'), [`--state=${join(this.dir, 'state')}`, `--statedir=${this.dir}`, `--socket=${join(this.dir, 'd.sock')}`, `--tun=${OWN}`, '--port=0'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let last = ''; this.daemon = d;
    d.stderr!.on('data', (b: Buffer) => { last = (last + b.toString()).slice(-2000); });
    d.on('error', (e) => { last = errText(e); });
    d.on('close', () => {
      if (this.daemon !== d) return;
      this.daemon = null; this.up?.kill(); this.up = null;
      if (!this.on || this.closing) return;
      this.error = /tun|permission|operation not permitted/i.test(last) ? 'Dem Container fehlt /dev/net/tun. Entferne in der docker-compose.yml das # vor „devices“ und starte Nido neu.' : 'Tailscale ist abgestürzt und startet gleich neu.';
      console.warn('Tailscale:', last.trim().split('\n').pop());
      this.again = setTimeout(() => this.start(), 30000); this.again.unref();
    });
    // „up“ wartet, bis sich jemand angemeldet hat. Die Firewall des Geräts, DNS und fremde Routen fasst Nido nicht an.
    const host = this.hub.settings().homeName.toLowerCase().replaceAll('ä', 'ae').replaceAll('ö', 'oe').replaceAll('ü', 'ue').replaceAll('ß', 'ss').replace(NAME, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    const go = (n: number) => {
      if (this.daemon !== d) return;
      const u = spawn(join(this.bin, 'tailscale'), ['--socket', join(this.dir, 'd.sock'), 'up', `--hostname=${host ? `nido-${host}` : 'nido'}`, '--accept-dns=false', '--accept-routes=false', '--netfilter-mode=off'], { stdio: 'ignore' });
      this.up = u; u.on('error', () => {});
      u.on('close', (code) => { if (this.up === u) this.up = null; if (code && n < 20) setTimeout(() => go(n + 1), 1500).unref(); else if (code === 0 && this.daemon === d) this.error = ''; });
    };
    go(0);
  }
  private async stop() {
    if (this.again) clearTimeout(this.again);
    const d = this.daemon; this.up?.kill(); this.up = null; this.daemon = null;
    if (!d || d.exitCode !== null) return;
    await new Promise<void>((ok) => { const t = setTimeout(() => { d.kill('SIGKILL'); ok(); }, 5000); d.on('close', () => { clearTimeout(t); ok(); }); d.kill('SIGTERM'); });
  }
  async close() { this.closing = true; await this.stop(); }

  /** Die Anmeldung läuft bei Tailscale nach 180 Tagen ab. Rechtzeitig sagen, sonst steht man unterwegs ohne Zugang da. */
  async remind(now = Date.now()) {
    const s = await this.status(false); if (!s.expiresAt || s.expiresAt - now > 14 * 86400000) return;
    if (this.db.get('tailnet.told', 0) === s.expiresAt) return;
    this.db.set('tailnet.told', s.expiresAt);
    this.hub.notify('warn', `Der Zugang von unterwegs läuft am ${formatDate(new Date(s.expiresAt), 'de-DE', this.hub.settings().dateStyle)} ab. Schalte auf login.tailscale.com beim Server „Disable key expiry“ ein.`);
  }
}
