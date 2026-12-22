import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { UpdateConfig, UpdateState } from '@nido/shared';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import type { Hub } from '../home/hub.ts';
import { VERSION } from './config.ts';
import { bad, errText } from './util.ts';

const run = promisify(execFile);
/** Neue Versionen kommen als Release auf GitHub. Gefragt wird nur dort, nicht bei einem Server von Nido. */
const source = () => process.env.NIDO_UPDATE_URL || 'https://api.github.com/repos/nidohome/nido-server/releases/latest';
/** Solange das Repo privat ist, sieht niemand die Releases. Die Versionen stehen auch öffentlich beim Image. */
const registry = () => process.env.NIDO_REGISTRY || 'https://ghcr.io';
async function fromImage() {
  const repo = 'nidohome/nido-server', none = new Error('Es gibt noch keine veröffentlichte Version');
  const a = await fetch(`${registry()}/token?service=ghcr.io&scope=repository:${repo}:pull`, { signal: AbortSignal.timeout(10000) });
  if (!a.ok) throw none;
  const { token } = await a.json() as { token?: string };
  const r = await fetch(`${registry()}/v2/${repo}/tags/list?n=1000`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw none;
  const tags = ((await r.json() as { tags?: string[] }).tags || []).filter((x) => /^v\d+\.\d+\.\d+$/.test(x));
  if (!tags.length) throw none;
  const tag = tags.reduce((x, y) => (newer(y, x) ? y : x));
  return { tag_name: tag, name: `Nido ${tag.slice(1)}` };
}
const DEFAULTS: UpdateConfig = { check: true, auto: false, hour: 4 };
const EVERY = 12 * 3600000;
export const newer = (a: string, b: string) => { const p = (v: string) => v.replace(/^v/, '').split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0); const x = p(a), y = p(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

interface Saved { checkedAt: number; latest: UpdateState['latest']; error: string; told: string }
interface Pending { from: string; to: string; at: number }

/**
 * Updates für den Server, auf Knopfdruck oder nachts von selbst.
 * - Docker: Der Helfer aus deploy/docker-compose.yml (Watchtower) holt das neue Image und startet den Container neu.
 * - Mac: install.sh lädt das neue Paket, launchd startet Nido neu.
 * - Aus dem Quellcode (git): neue Version auschecken, bauen, neu starten.
 * Vorher legt Nido immer eine Sicherung an. Daten, Fotos und Einstellungen bleiben, wo sie sind.
 */
export class Updates {
  private cfg: Config; private db: Db; private hub: Hub; private backup: () => void; private restart: () => void;
  private job: UpdateState['job'] = null; private timer: NodeJS.Timeout;
  constructor(cfg: Config, db: Db, hub: Hub, backup: () => void, restart: () => void) {
    this.cfg = cfg; this.db = db; this.hub = hub; this.backup = backup; this.restart = restart;
    this.finishPending();
    this.timer = setInterval(() => void this.tick().catch(() => {}), 10 * 60000); this.timer.unref();
  }
  stop() { clearInterval(this.timer); }
  get config(): UpdateConfig { return { ...DEFAULTS, ...this.db.get<Partial<UpdateConfig>>('update.config', {}) }; }
  configure(p: Partial<UpdateConfig>) { this.db.set('update.config', { ...this.config, ...p }); this.changed(); }
  private get saved(): Saved { return { checkedAt: 0, latest: null, error: '', told: '', ...this.db.get<Partial<Saved>>('update.state', {}) }; }
  private save(p: Partial<Saved>) { this.db.set('update.state', { ...this.saved, ...p }); this.changed(); }
  private changed() { this.hub.emit({ type: 'changed', what: 'update' }); }

  /** Wie dieser Server installiert ist, und ob Nido sich selbst erneuern kann */
  how(): Pick<UpdateState, 'how' | 'canInstall' | 'reason'> {
    if (process.env.NIDO_UPDATER_URL && process.env.NIDO_UPDATER_TOKEN) return { how: 'docker', canInstall: true, reason: '' };
    if (existsSync('/.dockerenv')) return { how: 'docker', canInstall: false, reason: 'Für Updates per Knopfdruck fehlt der Update-Helfer. Er steht in der aktuellen docker-compose.yml, einmal übernehmen und neu starten.' };
    if (existsSync(join(this.cfg.root, '.git'))) return { how: 'git', canInstall: true, reason: '' };
    if (process.env.NIDO_DIR && existsSync(join(this.cfg.root, 'install.sh'))) return { how: 'mac', canInstall: true, reason: '' };
    return { how: 'manual', canInstall: false, reason: 'Diese Installation kann sich nicht selbst erneuern. Lade die neue Version herunter und ersetze den Ordner, deine Daten bleiben.' };
  }
  status(): UpdateState {
    const s = this.saved, latest = s.latest;
    return { current: VERSION, latest, available: Boolean(latest && newer(latest.version, VERSION)), checkedAt: s.checkedAt, error: s.error, config: this.config, job: this.job, ...this.how() };
  }

  async check() {
    try {
      const r = await fetch(source(), { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Nido-Server' }, signal: AbortSignal.timeout(10000) });
      if (!r.ok && r.status !== 404) throw new Error(`GitHub antwortet mit ${r.status}`);
      const j = (r.ok ? await r.json() : await fromImage()) as { tag_name?: string; name?: string; body?: string; html_url?: string; published_at?: string; draft?: boolean; prerelease?: boolean };
      if (!j.tag_name || j.draft || j.prerelease) throw new Error('Keine fertige Version gefunden');
      const latest = { version: j.tag_name.replace(/^v/, ''), name: j.name || j.tag_name, notes: String(j.body || '').slice(0, 8000), url: j.html_url || '', at: j.published_at ? Date.parse(j.published_at) : 0 };
      this.save({ checkedAt: Date.now(), latest, error: '' });
      if (newer(latest.version, VERSION) && this.saved.told !== latest.version) {
        this.save({ told: latest.version });
        this.hub.notify('info', `Nido ${latest.version} ist da. In der Verwaltung unter Einstellungen mit einem Knopf installieren.`);
      }
    } catch (e) { this.save({ checkedAt: Date.now(), error: /fetch failed|timeout|ENOTFOUND|EAI_AGAIN/i.test(errText(e)) ? 'GitHub ist gerade nicht erreichbar' : errText(e) }); }
    return this.status();
  }

  /** Installiert die neueste Version. Läuft im Hintergrund, der Fortschritt steht im Status. */
  install() {
    const st = this.status();
    if (this.job) throw bad('Das Update läuft schon');
    if (!st.available || !st.latest) throw bad('Nido ist schon auf dem neuesten Stand');
    if (!st.canInstall) throw bad(st.reason);
    const to = st.latest.version;
    this.job = { step: 'Sicherung', to }; this.changed();
    void (async () => {
      try {
        this.backup();
        this.db.set('update.pending', { from: VERSION, to, at: Date.now() } satisfies Pending);
        if (st.how === 'docker') await this.viaDocker(to); else if (st.how === 'mac') await this.viaMac(to); else await this.viaGit(to);
      } catch (e) {
        this.db.set('update.pending', null); this.job = null;
        this.hub.notify('warn', `Das Update auf ${to} hat nicht geklappt: ${errText(e)}. Nido läuft weiter mit ${VERSION}.`);
        this.changed();
      }
    })();
    return this.status();
  }
  private async viaDocker(to: string) {
    this.job = { step: 'Neues Image laden', to }; this.changed();
    // Der Helfer lädt das Image und ersetzt diesen Container. Die Antwort kommt oft gar nicht mehr an, weil Nido dabei endet.
    const r = await fetch(process.env.NIDO_UPDATER_URL!, { method: 'POST', headers: { Authorization: `Bearer ${process.env.NIDO_UPDATER_TOKEN}` }, signal: AbortSignal.timeout(15 * 60000) }).catch((e) => {
      if (/ECONNREFUSED|ENOTFOUND/.test(errText(e) + String((e as { cause?: unknown }).cause))) throw new Error('Der Update-Helfer läuft nicht');
      return null;
    });
    if (r && !r.ok) throw new Error(r.status === 401 ? 'Der Update-Helfer kennt den Schlüssel nicht' : `Der Update-Helfer antwortet mit ${r.status}`);
    // Kam die Antwort, hat der Helfer kein neueres Image gefunden. Dann ist es bei GitHub noch nicht fertig gebaut.
    if (r) throw new Error('Das neue Image ist noch nicht fertig. Versuch es in einer halben Stunde noch einmal');
  }
  private async viaMac(to: string) {
    this.job = { step: 'Herunterladen', to }; this.changed();
    // Das Skript prüft die Prüfsumme und stellt erst ganz am Ende auf die neue Version um
    await run('/bin/sh', [join(this.cfg.root, 'install.sh'), '--update', `--version=v${to}`], { timeout: 30 * 60000 }).catch((e: { stderr?: string }) => { throw new Error(e.stderr?.trim().split('\n').at(-1)?.replace(/^(Fehler|Error): /, '') || errText(e)); });
    this.job = { step: 'Neu starten', to }; this.changed();
    setTimeout(() => this.restart(), 500);
  }
  private async viaGit(to: string) {
    const cwd = this.cfg.root, git = (...a: string[]) => run('git', a, { cwd, timeout: 120000 });
    this.job = { step: 'Prüfen', to }; this.changed();
    if ((await git('status', '--porcelain', '--untracked-files=no')).stdout.trim()) throw new Error('Im Nido-Ordner wurden Dateien geändert. So überschreibt das Update nichts');
    this.job = { step: 'Herunterladen', to }; this.changed();
    await git('fetch', '--tags', '--quiet', 'origin');
    await git('checkout', '--quiet', `tags/v${to}`);
    this.job = { step: 'Bausteine laden', to }; this.changed();
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    await run(npm, ['ci', '--ignore-scripts'], { cwd, timeout: 15 * 60000, shell: process.platform === 'win32' });
    this.job = { step: 'Bauen', to }; this.changed();
    await run(npm, ['run', 'build'], { cwd, timeout: 15 * 60000, shell: process.platform === 'win32' });
    this.job = { step: 'Neu starten', to }; this.changed();
    setTimeout(() => this.restart(), 500);
  }
  /** Nach dem Neustart: hat es geklappt? */
  private finishPending() {
    const p = this.db.get<Pending | null>('update.pending', null);
    if (!p) return;
    if (!newer(VERSION, p.from) && VERSION !== p.to) {
      if (Date.now() - p.at < 30 * 60000) return;
      this.hub.notify('warn', `Das Update auf ${p.to} ist nicht angekommen. Nido läuft weiter mit ${VERSION}.`);
    } else this.hub.notify('info', `Nido ist jetzt auf Version ${VERSION}. Deine Daten und Einstellungen sind geblieben.`);
    this.db.set('update.pending', null);
  }
  /** Alle 10 Minuten: prüfen, wenn es Zeit ist, und nachts von selbst installieren */
  async tick(now = new Date()) {
    this.finishPending();
    const c = this.config;
    if (!c.check || this.job) return;
    if (Date.now() - this.saved.checkedAt > EVERY) await this.check();
    const st = this.status();
    if (c.auto && st.available && st.canInstall && now.getHours() === c.hour) this.install();
  }
}
