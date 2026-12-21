import { fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join, normalize, sep } from 'node:path';
import type { DeviceCommand, DeviceState, DiscoveredDevice, NidoDevice, PluginInfo, PluginManifest } from '@nido/shared';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import { HttpError, bad, errText, notFound, obj, oneOf, str } from '../core/util.ts';

interface Saved { enabled: boolean; config: Record<string, unknown> }
interface Waiting { ok: (v: unknown) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }
interface Running { child: ChildProcess; ready: boolean; startedAt: number; waiting: Map<string, Waiting> }
interface Entry { manifest: PluginManifest; dir: string; builtin: boolean; status: PluginInfo['status']; error?: string; run?: Running; restart?: NodeJS.Timeout; crashes: number }

/** Paketformat für den Plugin-Store: eine einzige JSON-Datei, Dateien Base64-kodiert */
export interface PluginPackage { nido: 1; manifest: PluginManifest; files: Record<string, string> }
export interface StoreEntry { id: string; name: string; version: string; author: string; description?: string; kind: string; permissions: string[]; url: string; sha256: string }

export interface PluginHooks {
  devices(integration: string): NidoDevice[];
  state(id: string, patch: DeviceState, online: boolean, error?: string): void;
  address(id: string, patch: Record<string, unknown>): void;
  changed(): void;
  notify(text: string): void;
}
const MASK = '••••••';

export class Plugins {
  private entries = new Map<string, Entry>();
  private db: Db; private hooks: PluginHooks; private dir: string; private builtinDir: string; private seq = 0; private stopping = false;

  constructor(cfg: Config, db: Db, hooks: PluginHooks) {
    this.db = db; this.hooks = hooks;
    const own = join(cfg.dataDir, 'plugins');
    mkdirSync(own, { recursive: true });
    // Node prüft die Leserechte am echten Pfad. Hinter einer Verknüpfung (z. B. /var auf dem Mac) startet sonst kein Plugin.
    this.dir = realpathSync(own);
    this.builtinDir = existsSync(cfg.pluginsDir) ? realpathSync(cfg.pluginsDir) : cfg.pluginsDir;
    if (!existsSync(this.builtinDir)) console.warn(`Keine mitgelieferten Plugins gefunden (${this.builtinDir}). Klone nido-plugins neben nido-server oder setze NIDO_PLUGINS.`);
    this.scan(this.builtinDir, true);
    this.scan(this.dir, false);
  }

  private scan(dir: string, builtin: boolean) {
    if (!existsSync(dir)) return;
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      const p = join(dir, d.name);
      try {
        const manifest = checkManifest(JSON.parse(readFileSync(join(p, 'manifest.json'), 'utf8')));
        if (manifest.id !== d.name) throw new Error('Ordnername passt nicht zur Plugin-ID');
        const old = this.entries.get(manifest.id);
        // Eine neuere installierte Fassung ersetzt die mitgelieferte, ganz ohne Server-Update
        if (old && cmpVersion(manifest.version, old.manifest.version) <= 0) continue;
        this.entries.set(manifest.id, { manifest, dir: p, builtin, status: 'stopped', crashes: 0 });
      } catch (e) { console.warn(`Plugin ${d.name} übersprungen: ${errText(e)}`); }
    }
  }
  private saved(id: string): Saved { return this.db.get<Saved>(`plugin:${id}`, { enabled: false, config: {} }); }
  private save(id: string, s: Saved) { this.db.set(`plugin:${id}`, s); }
  private entry(id: string) { const e = this.entries.get(id); if (!e) throw notFound('Plugin nicht gefunden'); return e; }

  startAll() { for (const id of this.entries.keys()) if (this.saved(id).enabled) this.start(id); }
  has(id: string) { return this.entries.has(id); }
  /** Ordner aller Erweiterungen, für ihre Sprachdateien */
  dirs() { return [...this.entries.values()].map((e) => e.dir); }
  running(id: string) { return Boolean(this.entries.get(id)?.run?.ready); }

  list(): PluginInfo[] {
    return [...this.entries.values()].map((e) => {
      const s = this.saved(e.manifest.id), values: Record<string, unknown> = {};
      // Passwörter gehen nie wieder aus dem Server raus, nur „ist gesetzt“
      for (const f of e.manifest.config || []) values[f.key] = f.type === 'password' ? (s.config[f.key] ? MASK : '') : (s.config[f.key] ?? f.default ?? '');
      return { ...e.manifest, builtin: e.builtin, installed: true, enabled: s.enabled, status: e.status, error: e.error, values };
    });
  }

  async enable(id: string, on: boolean) {
    const e = this.entry(id);
    this.save(id, { ...this.saved(id), enabled: on });
    if (on) { e.crashes = 0; this.start(id); await this.waitReady(id); } else await this.stop(id);
    this.hooks.changed();
  }
  async configure(id: string, values: Record<string, unknown>) {
    const e = this.entry(id), s = this.saved(id), next = { ...s.config };
    for (const f of e.manifest.config || []) {
      const v = values[f.key];
      if (v === undefined || (f.type === 'password' && v === MASK)) continue;
      if (f.type === 'boolean') next[f.key] = Boolean(v);
      else if (f.type === 'number') next[f.key] = Number(v) || 0;
      else next[f.key] = String(v).slice(0, 2000).trim();
    }
    this.save(id, { ...s, config: next });
    if (s.enabled) { await this.stop(id); e.crashes = 0; this.start(id); await this.waitReady(id); }
    this.hooks.changed();
  }

  private start(id: string) {
    const e = this.entry(id);
    if (e.run || this.stopping) return;
    if (e.restart) clearTimeout(e.restart);
    e.status = 'starting'; e.error = undefined;
    const runner = join(import.meta.dirname, 'plugin-runner.mjs');
    const child = fork(runner, [], {
      cwd: e.dir,
      // Das Plugin bekommt keine Umgebungsvariablen des Servers und darf nur seinen eigenen Ordner lesen
      // Mit dem Recht „bluetooth“ zusätzlich die Adresse des Systembusses, über den Linux Bluetooth anbietet (BlueZ)
      env: { NODE_NO_WARNINGS: '1', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), ...(e.manifest.permissions.includes('bluetooth') && process.env.DBUS_SYSTEM_BUS_ADDRESS ? { NIDO_DBUS: process.env.DBUS_SYSTEM_BUS_ADDRESS } : {}) },
      execArgv: ['--permission', `--allow-fs-read=${runner}`, `--allow-fs-read=${join(e.dir, '*')}`, '--max-old-space-size=128'],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc']
    });
    const run: Running = { child, ready: false, startedAt: Date.now(), waiting: new Map() };
    e.run = run;
    let stderr = '';
    child.stderr?.on('data', (d) => { stderr = (stderr + d).slice(-1500); });
    child.on('message', (raw) => {
      if (e.run !== run) return;
      const m = raw as { t: string; id: string; ok?: boolean; value?: unknown; error?: string; patch?: object; online?: boolean; text?: string };
      if (m.t === 'ready') { run.ready = true; e.status = 'running'; this.hooks.changed(); }
      else if (m.t === 'fatal') e.error = m.error;
      else if (m.t === 'log') console.log(`[${id}] ${m.text}`);
      // Ein Plugin darf nur über seine eigenen Geräte etwas melden
      else if (m.t === 'state') { if (this.hooks.devices(id).some((d) => d.id === m.id)) this.hooks.state(m.id, (m.patch || {}) as DeviceState, m.online !== false, m.error); }
      else if (m.t === 'address') { if (this.hooks.devices(id).some((d) => d.id === m.id)) this.hooks.address(m.id, (m.patch || {}) as Record<string, unknown>); }
      else if (m.t === 'config') { const s = this.saved(id); this.save(id, { ...s, config: { ...s.config, ...m.patch } }); this.hooks.changed(); }
      else if (m.t === 'result') {
        const w = run.waiting.get(m.id);
        if (!w) return;
        run.waiting.delete(m.id); clearTimeout(w.timer);
        // Die Meldung des Plugins ist für Menschen geschrieben („Drück erst den Knopf auf der Bridge“) und soll auch ankommen
        if (m.ok) w.ok(m.value); else w.fail(new HttpError(502, m.error || 'Fehlgeschlagen'));
      }
    });
    child.on('error', (err) => { e.error = err.message; });
    child.on('exit', (code) => {
      for (const w of run.waiting.values()) { clearTimeout(w.timer); w.fail(new Error('Das Plugin wurde beendet')); }
      run.waiting.clear();
      if (e.run !== run) return;
      e.run = undefined;
      if (this.stopping || !this.saved(id).enabled) { e.status = 'stopped'; return; }
      if (Date.now() - run.startedAt > 5 * 60000) e.crashes = 0;
      e.crashes++; e.status = 'crashed';
      e.error ||= stderr.split('\n').find((l) => /Error/.test(l))?.trim() || `Beendet mit Code ${code}`;
      for (const d of this.hooks.devices(id)) this.hooks.state(d.id, {}, false, 'Integration läuft nicht');
      if (e.crashes <= 5) e.restart = setTimeout(() => this.start(id), Math.min(60000, 1000 * 2 ** e.crashes));
      else this.hooks.notify(`Die Integration „${e.manifest.name}“ stürzt immer wieder ab und wurde angehalten.`);
      this.hooks.changed();
    });
    child.send({ t: 'start', main: join(e.dir, e.manifest.main), config: this.fullConfig(e), devices: this.hooks.devices(id) });
  }
  private fullConfig(e: Entry) {
    const c: Record<string, unknown> = {};
    for (const f of e.manifest.config || []) if (f.default !== undefined) c[f.key] = f.default;
    return { ...c, ...this.saved(e.manifest.id).config };
  }
  private async waitReady(id: string) {
    for (let i = 0; i < 100 && this.entries.get(id)?.status === 'starting'; i++) await new Promise((r) => setTimeout(r, 50));
  }
  private stop(id: string) {
    const e = this.entry(id), run = e.run;
    if (e.restart) clearTimeout(e.restart);
    e.run = undefined; e.status = 'stopped'; e.error = undefined;
    if (!run || run.child.exitCode !== null) return Promise.resolve();
    return new Promise<void>((ok) => {
      const kill = setTimeout(() => run.child.kill('SIGKILL'), 2500);
      run.child.once('exit', () => { clearTimeout(kill); ok(); });
      if (run.child.connected) run.child.send({ t: 'stop' }); else run.child.kill();
    });
  }
  async stopAll() { this.stopping = true; await Promise.all([...this.entries.keys()].map((id) => this.stop(id))); }

  private ask<T>(id: string, msg: object, timeout: number): Promise<T> {
    const e = this.entries.get(id), run = e?.run;
    if (!run?.ready) return Promise.reject(new HttpError(503, `Die Integration „${e?.manifest.name || id}“ läuft nicht`));
    const rid = String(++this.seq);
    return new Promise<T>((ok, fail) => {
      const timer = setTimeout(() => { run.waiting.delete(rid); fail(new Error('Das Gerät antwortet nicht')); }, timeout);
      run.waiting.set(rid, { ok: ok as (v: unknown) => void, fail, timer });
      run.child.send({ ...msg, id: rid });
    });
  }
  command(d: NidoDevice, command: DeviceCommand) { return this.ask<DeviceState | undefined>(d.integration, { t: 'command', device: d, command }, 15000); }
  action(id: string, name: string, args: unknown) { this.entry(id); return this.ask<unknown>(id, { t: 'action', name, args }, 190000); }
  async discover(): Promise<Array<DiscoveredDevice & { integration: string }>> {
    const ids = [...this.entries.values()].filter((e) => e.run?.ready).map((e) => e.manifest.id);
    const r = await Promise.allSettled(ids.map((id) => this.ask<DiscoveredDevice[]>(id, { t: 'discover' }, 12000)));
    return r.flatMap((x, i) => (x.status === 'fulfilled' ? (x.value || []).map((d) => ({ ...d, integration: ids[i] })) : []));
  }
  devicesChanged(id: string) { const r = this.entries.get(id)?.run; if (r?.ready) r.child.send({ t: 'devices', devices: this.hooks.devices(id) }); }

  // ---- Installieren, aktualisieren, entfernen ----
  inspect(pkg: unknown): PluginPackage {
    const p = obj(pkg);
    if (p.nido !== 1) throw bad('Das ist kein Nido-Plugin');
    const manifest = checkManifest(p.manifest), files = obj(p.files) as Record<string, string>;
    const names = Object.keys(files);
    if (!names.length || names.length > 200) throw bad('Das Plugin ist leer oder zu groß');
    for (const n of names) {
      const clean = normalize(n);
      if (clean.startsWith('..') || /^[\\/]|^[a-z]:/i.test(clean) || n.includes('\0') || typeof files[n] !== 'string') throw bad(`Unerlaubter Dateiname im Plugin: ${n}`);
      if (clean.toLowerCase().endsWith('.node')) throw bad('Plugins dürfen keine Binärmodule enthalten');
    }
    if (!names.includes(manifest.main)) throw bad('Die Startdatei des Plugins fehlt');
    return { nido: 1, manifest, files };
  }
  async install(raw: unknown) {
    const { manifest, files } = this.inspect(raw), old = this.entries.get(manifest.id);
    if (old && cmpVersion(manifest.version, old.manifest.version) < 0) throw bad(`Installiert ist schon die neuere Version ${old.manifest.version}`);
    const tmp = join(this.dir, `.tmp-${manifest.id}`), dest = join(this.dir, manifest.id);
    rmSync(tmp, { recursive: true, force: true });
    for (const [name, b64] of Object.entries(files)) {
      const f = join(tmp, normalize(name));
      if (!f.startsWith(tmp + sep)) throw bad('Unerlaubter Dateiname');
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, Buffer.from(b64, 'base64'));
    }
    writeFileSync(join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2));
    if (old) await this.stop(manifest.id);
    rmSync(dest, { recursive: true, force: true });
    renameSync(tmp, dest);
    this.entries.set(manifest.id, { manifest, dir: dest, builtin: false, status: 'stopped', crashes: 0 });
    if (this.saved(manifest.id).enabled) { this.start(manifest.id); await this.waitReady(manifest.id); }
    this.hooks.changed();
    return manifest;
  }
  async uninstall(id: string) {
    const e = this.entry(id);
    if (e.builtin) throw bad('Mitgelieferte Plugins lassen sich nur ausschalten');
    await this.stop(id);
    rmSync(join(this.dir, id), { recursive: true, force: true });
    this.entries.delete(id);
    // Gab es darunter eine mitgelieferte Fassung, übernimmt die wieder
    if (existsSync(join(this.builtinDir, id))) { this.scan(this.builtinDir, true); this.scan(this.dir, false); if (this.saved(id).enabled) this.start(id); }
    else this.db.run('DELETE FROM kv WHERE key = ?', `plugin:${id}`);
    this.hooks.changed();
  }

  // ---- Store: holt nur Pakete ab, sendet keine Nutzerdaten ----
  async store(url: string): Promise<Array<StoreEntry & { installedVersion?: string }>> {
    const list = JSON.parse((await download(url, 2e6)).toString('utf8')) as { plugins?: StoreEntry[] };
    if (!Array.isArray(list.plugins)) throw bad('Der Store antwortet mit etwas Unerwartetem');
    return list.plugins.map((p) => ({ ...p, installedVersion: this.entries.get(p.id)?.manifest.version }));
  }
  async installFromStore(storeUrl: string, id: string) {
    const item = (await this.store(storeUrl)).find((p) => p.id === id);
    if (!item) throw notFound('Plugin nicht im Store');
    const buf = await download(new URL(item.url, storeUrl).href, 20e6);
    if (createHash('sha256').update(buf).digest('hex') !== item.sha256) throw bad('Prüfsumme stimmt nicht, das Paket wurde nicht installiert');
    const pkg = this.inspect(JSON.parse(buf.toString('utf8')));
    if (pkg.manifest.id !== id) throw bad('Das Paket gehört zu einem anderen Plugin');
    if ([...pkg.manifest.permissions].sort().join() !== [...item.permissions].sort().join()) throw bad('Das Paket verlangt andere Rechte als im Store angezeigt');
    return this.install(pkg);
  }
}

async function download(url: string, max: number) {
  if (!/^https?:\/\//.test(url)) throw bad('Ungültige Adresse');
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) }).catch(() => { throw new HttpError(502, 'Der Plugin-Store ist nicht erreichbar'); });
  if (!r.ok || !r.body) throw new HttpError(502, `Der Plugin-Store antwortet mit Fehler ${r.status}`);
  const parts: Uint8Array[] = []; let n = 0;
  for await (const c of r.body) { n += c.length; if (n > max) throw bad('Das Paket ist zu groß'); parts.push(c); }
  return Buffer.concat(parts);
}
export function cmpVersion(a: string, b: string) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}
function checkManifest(raw: unknown): PluginManifest {
  const m = obj(raw);
  const id = str(m.id, 'Plugin-ID', 40);
  if (!/^[a-z][a-z0-9-]*$/.test(id)) throw bad('Ungültige Plugin-ID');
  const version = str(m.version, 'Version', 20);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw bad('Ungültige Version');
  const main = str(m.main, 'Startdatei', 100);
  if (!/^[\w./-]+\.m?js$/.test(main) || main.includes('..')) throw bad('Ungültige Startdatei');
  const permissions = (Array.isArray(m.permissions) ? m.permissions : []).map((p) => oneOf(p, ['network', 'storage:read', 'storage:write', 'bluetooth'] as const, 'Recht'));
  return {
    id, name: str(m.name, 'Name', 60), version, author: str(m.author, 'Autor', 60),
    description: typeof m.description === 'string' ? m.description.slice(0, 400) : undefined,
    kind: oneOf(m.kind, ['integration', 'service', 'addon'] as const, 'Art'), permissions, main,
    config: Array.isArray(m.config) ? (m.config as PluginManifest['config']) : undefined
  };
}
