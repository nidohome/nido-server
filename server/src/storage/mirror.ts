import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, promises as fs, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import type { PhotoBackup, PhotoBackupConfig } from '@nido/shared';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import type { Hub } from '../home/hub.ts';
import type { Photos } from './photos.ts';
import type { Storage } from './storage.ts';
import { bad, errText, uid } from '../core/util.ts';
import { Vault, type VaultInfo } from './vault.ts';

const ROOT = 'Nido-Backup', MARK = '.nido-backup.json', OLD = 'Frühere Fassungen', ADMIN = 'Verwaltung', HELP = 'So stellst du alles wieder her.txt', SAFE = 'Tresor', SEALED = '.nido', PAGE = 'Nido-Backup öffnen.html', KEYS = 'Schlüssel.json';
const inside = (root: string, p: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);
const JUNK = /^(\.DS_Store|Thumbs\.db|desktop\.ini|@eaDir|#recycle|#snapshot|@Recycle|@Recently-Snapshot|\$RECYCLE\.BIN|System Volume Information|lost\+found|\.nido-.*)$/i;
export const DEFAULTS: PhotoBackupConfig = { choice: '', path: '', what: ['photos', 'files'], every: 'day', weekday: 0, hour: 3, keepDays: 90, verify: true, encrypt: false };

/** Eine gesicherte Datei. `path` ist der Pfad im Backup, zugleich der eindeutige Name. */
interface Row { path: string; origin: string; rel: string; size: number; mtime: number; hash: string }
interface Found { path: string; origin: string; rel: string; full: string; size: number; mtime: number }
interface Mark { id: string; vault?: VaultInfo }
interface State { at: number; okAt: number; text: string; errors: string[]; lost: number; damaged: string[]; verifiedAt: number; tried: number; told: boolean }
const EMPTY: State = { at: 0, okAt: 0, text: '', errors: [], lost: 0, damaged: [], verifiedAt: 0, tried: 0, told: false };
class Stopped extends Error {}

/**
 * Freiwilliges Backup der Fotos und Dateien in einen zweiten Ordner, zum Beispiel auf einer USB-Platte oder einem anderen NAS.
 * Dort liegen ganz normale Ordner und Dateien, lesbar auch ohne Nido. Gelöschtes und Geändertes bleibt eine Weile unter „Frühere Fassungen“.
 * Auf Wunsch verschlüsselt: Dann liegt alles unter „Tresor“, auch die Namen sind nicht lesbar, und eine Seite im Backup öffnet es ohne Nido.
 */
export class Mirror {
  private cfg: Config; private db: Db; private hub: Hub; private st: Storage; private photos: Photos;
  /** Gerade wird ein RAID wiederhergestellt: dann nicht zusätzlich die Platten beschäftigen */
  busy = () => false;
  private job: PhotoBackup['job'] = null; private running: Promise<void> | null = null; private halt = false; private timer: NodeJS.Timeout; private told = 0;
  /** Der Schlüssel liegt als eigene Datei neben der Datenbank, damit er in keiner Kopie der Datenbank landet */
  private vault: Vault | null = null; private info: VaultInfo | null = null; private keyFile: string;
  constructor(cfg: Config, db: Db, hub: Hub, st: Storage, photos: Photos) {
    this.cfg = cfg; this.db = db; this.hub = hub; this.st = st; this.photos = photos; this.keyFile = join(cfg.dataDir, 'backup-key.json');
    if (existsSync(this.keyFile)) try { const k = JSON.parse(readFileSync(this.keyFile, 'utf8')); this.vault = Vault.from(k); this.info = k.info; } catch (e) { console.warn('Schlüssel fürs Backup nicht lesbar:', errText(e)); }
    photos.paused = () => this.db.get('mirror.restoring', false);
    this.timer = setInterval(() => this.tick(), 60000); this.timer.unref();
  }
  get config(): PhotoBackupConfig { return { ...DEFAULTS, ...this.db.get<Partial<PhotoBackupConfig>>('mirror', {}) }; }
  private get state(): State { return { ...EMPTY, ...this.db.get<Partial<State>>('mirror.state', {}) }; }
  private note(p: Partial<State>) { this.db.set('mirror.state', { ...this.state, ...p }); this.emit(); }
  private emit() { this.hub.emit({ type: 'changed', what: 'backup' }); }
  private progress(p: NonNullable<PhotoBackup['job']>) { this.job = p; if (Date.now() - this.told > 1000) { this.told = Date.now(); this.emit(); } }

  /** Gibt es von den Fotos der Apps eine aktuelle zweite Kopie? */
  get fresh() { const c = this.config; return c.choice === 'on' && c.what.includes('photos') && Date.now() - this.state.okAt < (c.every === 'day' ? 3 : 10) * 86400000; }
  async status(): Promise<PhotoBackup> {
    const config = this.config, s = this.state, on = config.choice === 'on';
    const n = this.db.one<{ n: number; size: number | null }>('SELECT count(*) n, sum(size) size FROM mirror_files')!;
    const mark = on ? await this.reach(config).catch(() => null) : null, locked = Boolean(mark && this.shut(mark, config)), ready = Boolean(mark) && !locked, f = ready ? await fs.statfs(config.path).catch(() => null) : null;
    return { config, job: this.job, ready, locked, converting: this.db.get('mirror.convert', false), files: n.n, bytes: n.size || 0, free: f ? f.bavail * f.bsize : 0, sameDisk: ready && (await this.sameDisk(config.path)), okAt: s.okAt, at: s.at, text: s.text, errors: s.errors, lost: s.lost, damaged: s.damaged.length, verifiedAt: s.verifiedAt, next: on ? this.next(config) : 0, choices: this.choices() };
  }
  private choices() {
    return [{ id: 'photos', name: 'Fotos aus den Apps' }, { id: 'files', name: 'Eigene Dateien' }, ...this.st.sources().filter((s) => s.id !== 'intern').map((s) => ({ id: s.id, name: s.primary ? `Alles andere in „${s.name}“` : `Ordner „${s.name}“` }))];
  }
  private async sameDisk(path: string) {
    try { const dev = (await fs.stat(path)).dev; for (const s of this.st.sources()) if (existsSync(s.path) && (await fs.stat(s.path)).dev === dev) return true; } catch {}
    return false;
  }

  // ---- Einstellen ----
  async configure(p: Partial<PhotoBackupConfig>) {
    if (this.running) throw bad('Gerade läuft ein Backup. Halte es zuerst an.');
    const old = this.config, c = { ...old, ...p };
    if (c.choice === 'on') {
      const known = new Set(this.choices().map((x) => x.id)); c.what = c.what.filter((x) => known.has(x));
      if (!c.what.length) throw bad('Wähle aus, was gesichert werden soll');
      if ((old.choice !== 'on' || c.path !== old.path) && (await this.claim(c.path))) { c.encrypt = true; this.db.set('mirror.convert', true); }
      // Nicht sofort loslegen, sondern zur eingestellten Zeit. Wer will, drückt auf „Jetzt sichern“.
      if (old.choice !== 'on') this.note({ tried: Date.now() });
      if (c.path !== old.path) { this.db.run('DELETE FROM mirror_files'); this.db.set('mirror.state', { ...EMPTY, tried: Date.now() }); }
    }
    this.db.set('mirror', c); this.emit();
  }
  /** Ordner prüfen und als Ziel kennzeichnen. Sagt, ob dort schon ein verschlüsseltes Backup liegt. Ohne das Zeichen sichert Nido nicht: Sonst liefe bei ausgesteckter Platte der leere Ordner voll. */
  private async claim(path: string) {
    const st = await fs.stat(path).catch(() => null);
    if (!path || !st?.isDirectory()) throw bad('Diesen Ordner kann Nido nicht öffnen. Stimmt der Pfad, und ist die Platte oder das NAS an?');
    const real = realpathSync(path), data = realpathSync(this.cfg.dataDir);
    for (const s of [data, ...this.st.sources().filter((x) => existsSync(x.path)).map((x) => realpathSync(x.path))]) if (inside(s, real) || inside(real, s)) throw bad('Das Ziel muss außerhalb der Ordner liegen, die gesichert werden');
    const dir = join(path, ROOT), mark = join(dir, MARK), old = await readMark(mark);
    if (old && old.id !== this.id()) throw bad('In diesem Ordner liegt schon das Backup eines anderen Nido Servers. Wähle einen anderen.');
    if (old?.vault && this.vault && old.vault.id !== this.vault.id) throw bad('In diesem Ordner liegt ein Backup mit einem anderen Schlüssel. Wähle einen anderen.');
    try { await fs.mkdir(dir, { recursive: true }); await this.label(dir, this.info ?? old?.vault); } catch { throw bad('In diesen Ordner darf Nido nicht schreiben'); }
    return Boolean(old?.vault && !this.vault);
  }
  /** Kennzeichen, Anleitung und, wenn verschlüsselt, der geschützte Schlüssel samt Seite zum Öffnen. Der Schlüssel liegt doppelt, ohne ihn wäre alles verloren. */
  private async label(dir: string, vault?: VaultInfo | null) {
    const put = async (f: string, data: string) => { const tmp = join(dirname(f), `.neu-${uid()}`); await fs.writeFile(tmp, data, { flush: true }); await fs.rename(tmp, f); };
    const keys = join(dir, ADMIN, KEYS), page = join(dir, PAGE);
    if (vault) { await fs.mkdir(join(dir, ADMIN), { recursive: true }); await put(keys, JSON.stringify({ id: this.id(), vault } satisfies Mark)); await put(page, readFileSync(new URL('./open.html', import.meta.url), 'utf8')); }
    await put(join(dir, MARK), JSON.stringify({ id: this.id(), ...(vault ? { vault } : {}) } satisfies Mark));
    await put(join(dir, HELP), helpText(Boolean(vault)));
    if (!vault) { await fs.rm(keys, { force: true }); await fs.rm(page, { force: true }); }
  }
  private id() { let id = this.db.get('mirror.id', ''); if (!id) { id = uid(); this.db.set('mirror.id', id); } return id; }
  private async reach(c = this.config): Promise<Mark> {
    const m = c.path ? await readMark(join(c.path, ROOT, MARK)) : null;
    if (m?.id !== this.id()) throw bad('Das Backup-Ziel ist nicht erreichbar. Ist die Platte angesteckt oder das andere NAS an?');
    return m;
  }
  /** Verschlüsselt, aber dieser Server kennt den Schlüssel nicht, zum Beispiel nach dem Neuaufsetzen */
  private shut(m: Mark, c: PhotoBackupConfig) { return m.vault ? this.vault?.id !== m.vault.id : c.encrypt && !this.vault; }
  private async target(c = this.config) {
    if (this.shut(await this.reach(c), c)) throw bad('Das Backup ist verschlüsselt. Gib in der Verwaltung unter Sicherungen das Passwort ein.');
    return join(c.path, ROOT);
  }

  // ---- Verschlüsseln ----
  private keep(vault: Vault, info: VaultInfo) { const tmp = `${this.keyFile}.neu`; writeFileSync(tmp, JSON.stringify({ ...vault.toJSON(), info }), { mode: 0o600, flush: true }); renameSync(tmp, this.keyFile); this.vault = vault; this.info = info; }
  /** Einschalten oder neues Passwort. Gibt den neuen Ersatzcode zurück, der nirgends gespeichert wird. Vorhandenes verschlüsselt der nächste Lauf. */
  async encrypt(password: string) {
    let code = '';
    await this.begin(async () => {
      const c = this.config; if (c.choice !== 'on') throw bad('Das Foto-Backup ist ausgeschaltet');
      const m = await this.reach(c); if (m.vault && this.shut(m, c)) throw bad('Entsperre das Backup zuerst mit dem bisherigen Passwort');
      const v = this.vault ?? Vault.fresh(), p = await v.protect(password); code = p.code;
      // Erst hier ablegen, dann auf der Platte: So gibt es nie etwas Verschlüsseltes ohne Schlüssel
      this.keep(v, p.info); await this.label(join(c.path, ROOT), p.info);
      if (!c.encrypt) { this.db.set('mirror.convert', true); this.db.set('mirror', { ...c, encrypt: true }); }
    });
    return code;
  }
  /** Ausschalten. Der nächste Lauf entschlüsselt alles, erst danach verschwindet der Schlüssel. */
  async decrypt() {
    if (this.running) throw bad('Gerade läuft ein Backup. Halte es zuerst an.');
    await this.target(); this.db.set('mirror.convert', true); this.db.set('mirror', { ...this.config, encrypt: false }); this.emit();
  }
  /** Nach dem Neuaufsetzen: Schlüssel mit Passwort oder Ersatzcode von der Platte holen */
  unlock(secret: string) {
    return this.begin(async () => {
      const m = await this.reach(); if (!m.vault) throw bad('Auf der Platte fehlt der Schlüssel. Lege ein neues Passwort fest.');
      this.keep(await Vault.open(m.vault, secret), m.vault);
      // Die eingespielte Datenbank kann älter sein als die Verschlüsselung, dann gehört der Stand erst abgeglichen
      const c = this.config; if (!c.encrypt) { this.db.set('mirror.convert', true); this.db.set('mirror', { ...c, encrypt: true }); }
      this.note({ told: false });
    });
  }
  /** Wo eine Datei im Backup hingehört */
  private place(path: string, sealed = this.config.encrypt) { return sealed ? `${SAFE}/${this.vault!.name(path)}` : path; }
  /** Wo sie wirklich liegt. Während der Umstellung kann das noch der alte Platz sein. */
  private find(dir: string, path: string) {
    const now = this.config.encrypt;
    for (const sealed of [now, !now]) { if (sealed && !this.vault) continue; const at = this.place(path, sealed), file = join(dir, ...at.split('/')); if (existsSync(file)) return { at, file, sealed }; }
    return null;
  }
  private hashAt(file: string, sealed: boolean) { return sealed ? this.vault!.hash(file) : hashOf(file); }
  /** Stellt alles auf der Platte um, auch frühere Fassungen und die Datenbank. Jede Datei wird erst entfernt, wenn die neue geprüft ist. */
  private async convert(dir: string, fail: (e: unknown, what?: string) => void) {
    const on = this.config.encrypt, v = this.vault; if (!v) { this.db.set('mirror.convert', false); return; }
    const rows = new Map(this.db.all<Row>('SELECT * FROM mirror_files').map((r) => [r.path.normalize('NFC'), r])), names = on ? null : new Map([...rows.values()].map((r) => [v.name(r.path), r]));
    const list = async (at: string): Promise<string[]> => {
      this.check(); const out: string[] = [];
      for (const i of await fs.readdir(join(dir, at), { withFileTypes: true }).catch((e) => { if (e.code === 'ENOENT') return []; throw e; })) {
        if (JUNK.test(i.name) || i.name.startsWith('.neu-')) continue;
        if (i.isDirectory()) out.push(...(await list(`${at}/${i.name}`))); else if (i.isFile()) out.push(`${at}/${i.name}`);
      }
      return out;
    };
    const dirs = async (at: string) => (await fs.readdir(join(dir, at), { withFileTypes: true }).catch(() => [])).filter((i) => i.isDirectory() && !JUNK.test(i.name)).map((i) => i.name);
    // Nur Ordner, die Nido selbst angelegt hat. Fremdes bleibt unberührt.
    const own = new Set(['Speicher', ...[...rows.keys()].map((p) => p.split('/')[0]), ...this.st.sources().filter((s) => s.id !== 'intern').map((s) => this.folder(s.id))]);
    const bases = ['', ...(await dirs(OLD)).map((n) => `${OLD}/${n}/`)], roots: Array<[string, string]> = [];
    for (const b of bases) for (const n of await dirs(b || '.')) if (on ? (b ? n !== SAFE : own.has(n.normalize('NFC'))) : n === SAFE) roots.push([b, `${b}${n}`]);
    const jobs: Array<{ base: string; at: string }> = [];
    for (const [base, root] of roots) for (const at of await list(root)) if (on || at.endsWith(SEALED)) jobs.push({ base, at });
    for (const at of await list(ADMIN)) if (/\/nido-.*\.db$/.test(on ? at : at.slice(0, -SEALED.length))) jobs.push({ base: '', at });
    let done = 0, bytes = 0, failed = 0;
    for (const { base, at } of jobs) {
      this.check(); this.progress({ kind: 'convert', done: done++, total: jobs.length, bytes });
      const from = join(dir, ...at.split('/')), admin = at.startsWith(`${ADMIN}/`), tmp = join(dir, `.nido-neu-${uid()}`);
      try {
        const st = await fs.stat(from), rel = at.slice(base.length), row = admin ? undefined : on ? rows.get(rel.normalize('NFC')) : names!.get(rel.slice(SAFE.length + 1)), known = base ? undefined : row;
        // Nach einer Unterbrechung oder einem Lesefehler kann die neue Datei schon heil da sein, vielleicht sogar aktueller
        if (known) { const f = join(dir, ...this.place(known.path, on).split('/')); if (existsSync(f) && (await this.hashAt(f, on).catch(() => '')) === known.hash) { await fs.rm(from); continue; } }
        const meta = on ? { path: row?.path ?? rel, size: st.size, mtime: known && known.size === st.size ? known.mtime : st.mtimeMs } : await v.meta(from);
        if (meta.path.split('/').some((x) => !x || x === '.' || x === '..')) throw new Error('Ungültiger Pfad');
        const to = join(dir, ...(admin ? (on ? `${at}${SEALED}` : at.slice(0, -SEALED.length)) : `${base}${this.place(meta.path, on)}`).split('/'));
        const hash = on ? await v.seal(from, tmp, meta, () => this.check()) : await this.copy(v.content(from), tmp, meta.mtime);
        if ((await this.hashAt(tmp, on)) !== hash) throw new Error('Die neue Datei ließ sich nicht fehlerfrei schreiben');
        await fs.mkdir(dirname(to), { recursive: true }); await fs.rename(tmp, to); await fs.rm(from); bytes += st.size;
      } catch (e) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        if (e instanceof Stopped) throw e;
        if ((e as NodeJS.ErrnoException).code === 'ENOSPC') throw bad('Auf dem Backup-Ziel ist kein Platz mehr');
        await this.target(); failed++; fail(e, at);
      }
    }
    for (const [, root] of roots) await tidy(join(dir, root));
    if (failed) return;
    this.db.set('mirror.convert', false);
    if (!on) { await this.label(dir); rmSync(this.keyFile, { force: true }); this.vault = this.info = null; }
  }

  // ---- Zeitplan ----
  private slot(c: PhotoBackupConfig, from: number, dir: 1 | -1) {
    const d = new Date(from); d.setHours(c.hour, 0, 0, 0);
    const fits = () => (dir < 0 ? d.getTime() <= from : d.getTime() > from) && (c.every === 'day' || d.getDay() === c.weekday);
    for (let i = 0; i < 9 && !fits(); i++) d.setDate(d.getDate() + dir);
    return d.getTime();
  }
  private next(c: PhotoBackupConfig) { return c.every === 'manual' ? 0 : this.due(Date.now()) ? Date.now() : this.slot(c, Date.now(), 1); }
  /** Auch nachholen, wenn der Server zur eingestellten Zeit aus war */
  due(now: number) { const c = this.config; return c.choice === 'on' && c.every !== 'manual' && this.slot(c, now, -1) > this.state.tried; }
  private lastTry = 0;
  tick(now = Date.now()) {
    if (this.running) return;
    if (this.db.get('mirror.restoring', false)) { if (now - this.lastTry > 600000) { this.lastTry = now; void this.restore().catch((e) => console.warn('Zurückholen:', errText(e))); } return; }
    // Ist das Ziel gerade nicht da, jede Stunde noch einmal versuchen
    if (!this.due(now) || now - this.lastTry < 3600000 || this.busy()) return;
    this.lastTry = now; void this.run().catch(() => {});
  }

  private begin(work: () => Promise<void>) {
    if (this.running) throw bad('Gerade läuft schon ein Backup');
    this.halt = false;
    return (this.running = work().finally(() => { this.running = null; this.job = null; this.emit(); }));
  }
  stop() { this.halt = true; }
  async close() { clearInterval(this.timer); this.halt = true; this.closing = true; await this.running?.catch(() => {}); }
  private closing = false;
  private check() { if (this.halt) throw new Stopped('Angehalten'); }

  // ---- Sichern ----
  /** `accept`: auch dann weitermachen, wenn am Original auffällig viel fehlt */
  run(accept = false) {
    return this.begin(async () => {
      const c = this.config, errors: string[] = [], start = Date.now();
      let copied = 0, bytes = 0, failed = 0;
      const fail = (e: unknown, what = '') => { failed++; if (errors.length < 20) errors.push(`${what}${what ? ': ' : ''}${errText(e)}`); };
      try {
        if (c.choice !== 'on') throw bad('Das Foto-Backup ist ausgeschaltet');
        const dir = await this.target(c);
        for (const n of await fs.readdir(dir)) if (n.startsWith('.nido-neu-')) await fs.rm(join(dir, n), { force: true });
        this.progress({ kind: 'copy', done: 0, total: 0, bytes: 0 });
        if (this.db.get('mirror.convert', false)) await this.convert(dir, fail);
        const { found, whole } = await this.look(c, fail);
        const known = new Map(this.db.all<Row>('SELECT * FROM mirror_files').map((r) => [r.path, r]));
        // Was nicht mehr ausgewählt ist, bleibt im Backup liegen und zählt nicht als gelöscht
        const gone = [...known.values()].filter((r) => whole.has(r.origin) && !found.has(r.path)), watched = [...known.values()].filter((r) => whole.has(r.origin)).length;
        const lost = !accept && gone.length > watched / 2 && (gone.length > 20 || gone.length === watched) ? gone.length : 0;
        const stamp = new Date(start - new Date(start).getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '-');
        const keep = async (path: string) => { const f = this.find(dir, path); if (!f) return; const to = join(dir, OLD, stamp, ...f.at.split('/')); await fs.mkdir(dirname(to), { recursive: true }); await fs.rename(f.file, to); };
        const v = c.encrypt ? this.vault! : null, onDisk = (path: string, size: number) => (v ? v.sealedSize(path, size) : size);
        let done = 0;
        for (const f of found.values()) {
          this.check(); this.progress({ kind: 'copy', done: done++, total: found.size, bytes });
          const old = known.get(f.path), dest = join(dir, ...this.place(f.path).split('/'));
          try {
            const there = await fs.stat(dest).catch(() => null);
            if (old && there && there.size === onDisk(f.path, old.size) && old.size === f.size && Math.abs(old.mtime - f.mtime) <= 2000) continue;
            // Liegt die Datei schon da, aber Nido kennt sie nicht (Server neu aufgesetzt): nur vergleichen
            if (!old && there?.size === onDisk(f.path, f.size)) { const h = await this.hashAt(dest, Boolean(v)).catch(() => ''); if (h === (await hashOf(f.full))) { this.remember(f, h); continue; } }
            await fs.mkdir(dirname(dest), { recursive: true });
            const tmp = join(dir, `.nido-neu-${uid()}`), hash = v ? await v.seal(f.full, tmp, f, () => this.check()) : await this.copy(createReadStream(f.full), tmp, f.mtime);
            const now = await fs.stat(f.full);
            if (now.size !== f.size || now.mtimeMs !== f.mtime) { await fs.rm(tmp, { force: true }); continue; }
            if (there) await keep(f.path);
            await fs.rename(tmp, dest);
            this.remember(f, hash); copied++; bytes += f.size;
          } catch (e) {
            if (e instanceof Stopped) throw e;
            if ((e as NodeJS.ErrnoException).code === 'ENOSPC') throw bad('Auf dem Backup-Ziel ist kein Platz mehr');
            await this.target(c);
            fail(e, f.path);
          }
        }
        if (!lost) for (const r of gone) {
          this.check();
          try { await keep(r.path); this.db.run('DELETE FROM mirror_files WHERE path = ?', r.path); } catch (e) { await this.target(c); fail(e, r.path); }
        }
        if (!lost && c.keepDays) await this.clean(dir, start - c.keepDays * 86400000);
        await this.saveAdmin(dir);
        const text = `${copied ? `${copied.toLocaleString('de-DE')} ${copied === 1 ? 'Datei' : 'Dateien'} neu gesichert` : 'Alles war schon gesichert'}${failed ? `, ${failed} nicht` : ''}`;
        const before = this.state.lost;
        this.note({ at: Date.now(), tried: start, ...(failed || lost ? {} : { okAt: Date.now() }), text, errors, lost, told: Boolean(failed || lost) });
        if (lost && before !== lost) this.hub.notify('warn', `Foto-Backup: Am Original fehlen plötzlich ${lost.toLocaleString('de-DE')} Dateien. Im Backup bleibt alles, bitte in der Verwaltung nachsehen.`);
        else if (failed) this.hub.notify('warn', `Foto-Backup: ${failed} ${failed === 1 ? 'Datei ließ' : 'Dateien ließen'} sich nicht sichern`);
        if (c.verify && !lost && Date.now() - (this.state.verifiedAt || this.firstAt()) > 30 * 86400000) await this.verify(dir);
      } catch (e) {
        if (e instanceof Stopped) { if (!this.closing) this.note({ at: Date.now(), tried: start, text: 'Angehalten. Beim nächsten Mal geht es dort weiter.', errors }); return; }
        // Nur einmal melden, nicht jede Stunde, solange die Platte fehlt
        if (!this.state.told) this.hub.notify('warn', `Foto-Backup: ${errText(e)}`);
        this.note({ at: Date.now(), text: errText(e), errors, told: true });
        throw e;
      }
    });
  }
  private firstAt() { let t = this.db.get('mirror.first', 0); if (!t) { t = Date.now(); this.db.set('mirror.first', t); } return t; }
  private remember(f: Found, hash: string) {
    this.db.run('INSERT INTO mirror_files (path, origin, rel, size, mtime, hash) VALUES (?,?,?,?,?,?) ON CONFLICT (path) DO UPDATE SET origin=excluded.origin, rel=excluded.rel, size=excluded.size, mtime=excluded.mtime, hash=excluded.hash', f.path, f.origin, f.rel, f.size, f.mtime, hash);
  }
  /** Alles, was gesichert werden soll. `whole` sind die Herkünfte, die vollständig gelesen wurden: Nur dort lässt sich sagen, was fehlt. */
  private async look(c: PhotoBackupConfig, fail: (e: unknown, what?: string) => void) {
    const found = new Map<string, Found>(), whole = new Set<string>();
    const walk = async (full: string, rel: string, take: (rel: string, dir: boolean) => string | null): Promise<boolean> => {
      this.check();
      const items = await fs.readdir(full, { withFileTypes: true }).catch((e) => { fail(e, rel || full); return null; });
      if (!items) return false;
      let ok = true;
      for (const i of items) {
        if (JUNK.test(i.name) || i.isSymbolicLink()) continue;
        const r = rel ? `${rel}/${i.name}` : i.name, origin = take(r, i.isDirectory());
        if (origin === null) continue;
        if (i.isDirectory()) { ok = (await walk(join(full, i.name), r, take)) && ok; continue; }
        if (!i.isFile()) continue;
        const s = await fs.stat(join(full, i.name)).catch(() => null);
        if (!s) { ok = false; continue; }
        const path = `${this.folder(origin)}/${r}`;
        found.set(path, { path, origin, rel: r, full: join(full, i.name), size: s.size, mtime: s.mtimeMs });
      }
      return ok;
    };
    const p = this.st.sources().find((s) => s.primary), own = (['photos', 'files'] as const).filter((x) => c.what.includes(x));
    if (own.length) {
      if (!p || !existsSync(p.path) || !this.st.real(p)) throw bad('Der Hauptspeicher ist gerade nicht erreichbar');
      // Nido/<Person>/Dateien und Nido/Gemeinsam sind Dateien, der Rest unter Nido/<Person> sind Fotos
      const kind = (rel: string) => { const t = rel.split('/'); return t[1] === 'Gemeinsam' || t[2] === 'Dateien' ? 'files' : 'photos'; };
      const ok = await walk(p.path, '', (rel, dir) => { const t = rel.split('/'); if (t[0] !== 'Nido') return null; if (dir && t.length < 3 && t[1] !== 'Gemeinsam') return 'photos'; const k = kind(rel); return c.what.includes(k) ? k : null; });
      if (ok) own.forEach((x) => whole.add(x));
    }
    for (const s of this.st.sources().filter((x) => x.id !== 'intern' && c.what.includes(x.id))) {
      if (!existsSync(s.path)) { fail(bad('nicht erreichbar'), s.name); continue; }
      if (await walk(s.path, '', (rel) => (s.primary && rel.split('/')[0] === 'Nido' ? null : s.id))) whole.add(s.id);
    }
    return { found, whole };
  }
  /** Ordner im Backup. Der Name bleibt auch nach dem Umbenennen einer Quelle gleich. */
  private folder(origin: string) {
    if (origin === 'photos' || origin === 'files') return 'Speicher';
    const key = `mirror.folder:${origin}`; let n = this.db.get(key, '');
    if (!n) { n = `${this.st.source(origin).name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'Ordner'} ${origin.slice(0, 4)}`; this.db.set(key, n); }
    return n;
  }
  private async copy(from: AsyncIterable<Uint8Array>, to: string, mtime: number) {
    const h = createHash('sha256');
    try {
      await pipeline(from, new Transform({ transform: (c, _e, cb) => { if (this.halt) { cb(new Stopped('Angehalten')); return; } h.update(c); cb(null, c); } }), createWriteStream(to, { flush: true }));
      await fs.utimes(to, new Date(), new Date(mtime));
    } catch (e) { await fs.rm(to, { force: true }).catch(() => {}); throw e; }
    return h.digest('hex');
  }
  private async clean(dir: string, before: number) {
    for (const n of await fs.readdir(join(dir, OLD)).catch(() => [] as string[])) {
      const t = /^\d{4}-\d\d-\d\d /.test(n) ? new Date(`${n.slice(0, 10)}T12:00:00`).getTime() : NaN;
      if (t < before) await fs.rm(join(dir, OLD, n), { recursive: true, force: true });
    }
  }
  /** Konten, Alben und Einstellungen gehören dazu. Ohne sie wüsste ein neuer Server nicht, wem welche Fotos gehören. */
  private async saveAdmin(dir: string) {
    const to = join(dir, ADMIN); await fs.mkdir(to, { recursive: true });
    this.hub.flush();
    const d = new Date(), p = (n: number) => String(n).padStart(2, '0'), name = `nido-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.db`;
    // Erst auf dem Server anlegen, auf Netzlaufwerken mag SQLite nicht direkt schreiben
    const snap = join(this.cfg.dataDir, `.foto-backup-${uid()}.db`), tmp = join(to, `.neu-${uid()}`);
    try { this.db.run('VACUUM INTO ?', snap); if (this.config.encrypt) await this.vault!.seal(snap, tmp, { path: `${ADMIN}/${name}`, size: (await fs.stat(snap)).size, mtime: d.getTime() }); else await fs.copyFile(snap, tmp);
      await fs.rename(tmp, join(to, this.config.encrypt ? `${name}${SEALED}` : name)); }
    finally { await fs.rm(snap, { force: true }); await fs.rm(tmp, { force: true }).catch(() => {}); }
    for (const n of (await fs.readdir(to)).filter((x) => /^nido-.*\.db(\.nido)?$/.test(x)).sort().reverse().slice(14)) await fs.rm(join(to, n), { force: true });
  }

  // ---- Prüfen ----
  /** Liest Original und Kopie ganz und vergleicht mit der Prüfsumme von damals. Findet Dateien, die still kaputtgegangen sind. */
  verifyNow() { return this.begin(async () => { try { await this.verify(await this.target()); } catch (e) { if (!(e instanceof Stopped)) throw e; } }); }
  private async verify(dir: string) {
    const rows = this.db.all<Row>('SELECT * FROM mirror_files ORDER BY path'), damaged: string[] = [];
    let done = 0, bytes = 0, copies = 0;
    for (const r of rows) {
      this.check(); this.progress({ kind: 'verify', done: done++, total: rows.length, bytes }); bytes += r.size;
      const copy = this.find(dir, r.path), good = Boolean(copy) && (await this.hashAt(copy!.file, copy!.sealed).catch(() => '')) === r.hash;
      const full = this.original(r), s = full ? await fs.stat(full).catch(() => null) : null;
      if (!good) {
        await this.target();
        // Ohne Original ist selbst eine beschädigte Kopie besser als keine
        if (!s) continue;
        // Kaputte Kopie vergessen und beiseitelegen, der nächste Lauf sichert die Datei neu
        this.db.run('DELETE FROM mirror_files WHERE path = ?', r.path); copies++;
        if (copy) await fs.rm(copy.file, { force: true }).catch(() => {});
        continue;
      }
      if (full && s && s.size === r.size && Math.abs(s.mtimeMs - r.mtime) <= 2000 && (await hashOf(full).catch(() => '')) !== r.hash) damaged.push(r.path);
    }
    this.note({ verifiedAt: Date.now(), damaged, ...(copies ? { tried: 0 } : {}) });
    if (copies) this.hub.notify('warn', `Foto-Backup: ${copies} ${copies === 1 ? 'Kopie war' : 'Kopien waren'} beschädigt und ${copies === 1 ? 'wird' : 'werden'} neu angelegt`);
    if (damaged.length) this.hub.notify('warn', `Foto-Backup: ${damaged.length} ${damaged.length === 1 ? 'Original ist' : 'Originale sind'} beschädigt, im Backup aber heil. Du kannst sie in der Verwaltung zurückholen.`);
  }
  private original(r: Row) {
    const own = r.origin === 'photos' || r.origin === 'files', s = this.st.sources().find((x) => (own ? x.primary : x.id === r.origin));
    return s && existsSync(s.path) ? join(s.path, ...r.rel.split('/')) : null;
  }

  // ---- Zurückholen ----
  /** Holt fehlende und als beschädigt erkannte Dateien an ihren alten Platz zurück. Alles andere bleibt unberührt. */
  restore() {
    return this.begin(async () => {
      const dir = await this.target(), rows = this.db.all<Row>('SELECT * FROM mirror_files ORDER BY path'), damaged = new Set(this.state.damaged), errors: string[] = [];
      // Solange die Hälfte noch fehlt, darf das Einlesen nichts als gelöscht austragen
      this.db.set('mirror.restoring', true);
      let done = 0, bytes = 0, back = 0;
      try {
        // Wer zurückholt, meint diesen Ordner, auch wenn er nach einem Plattentausch leer ist
        const p = this.st.sources().find((x) => x.primary); if (p && existsSync(p.path)) this.st.mark(p);
        for (const r of rows) {
          this.check(); this.progress({ kind: 'restore', done: done++, total: rows.length, bytes });
          const full = this.original(r);
          if (!full) { errors.push(`${r.path}: Speicher nicht erreichbar`); continue; }
          if (existsSync(full) && !damaged.has(r.path)) continue;
          try {
            await fs.mkdir(dirname(full), { recursive: true });
            const tmp = join(dirname(full), `.nido-neu-${uid()}`), copy = this.find(dir, r.path); if (!copy) throw new Error('Die Kopie im Backup fehlt');
            const hash = await this.copy(copy.sealed ? this.vault!.content(copy.file) : createReadStream(copy.file), tmp, r.mtime);
            if (hash !== r.hash) { await fs.rm(tmp, { force: true }); throw new Error('Die Kopie im Backup ist beschädigt'); }
            await fs.rename(tmp, full); back++; bytes += r.size; damaged.delete(r.path);
          } catch (e) { if (e instanceof Stopped) throw e; await this.target(); errors.push(`${basename(r.path)}: ${errText(e)}`); }
        }
        this.db.set('mirror.restoring', false);
        this.note({ lost: 0, damaged: [...damaged], errors: errors.slice(0, 20), text: `${back.toLocaleString('de-DE')} ${back === 1 ? 'Datei' : 'Dateien'} zurückgeholt${errors.length ? `, ${errors.length} nicht` : ''}` });
        this.hub.notify(errors.length ? 'warn' : 'info', `Foto-Backup: ${back} ${back === 1 ? 'Datei' : 'Dateien'} zurückgeholt`);
      } catch (e) {
        // Beendet sich nur der Server, geht es nach dem Start weiter
        if (!this.closing) this.db.set('mirror.restoring', false);
        if (e instanceof Stopped) { if (!this.closing) this.note({ text: `Angehalten, ${back} zurückgeholt` }); return; }
        throw e;
      }
      void this.photos.scan();
    });
  }
}

async function readMark(f: string): Promise<Mark | null> { try { const m = JSON.parse(await fs.readFile(f, 'utf8')); return m.id ? m : null; } catch { return null; } }
async function hashOf(f: string) { const h = createHash('sha256'); for await (const c of createReadStream(f)) h.update(c as Buffer); return h.digest('hex'); }
/** Räumt leere Ordner weg, samt dem, was Mac, Windows und NAS darin ablegen. Darin können sonst noch Dateinamen stehen. */
async function tidy(dir: string) {
  const items = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const i of items) if (i.isDirectory() && !JUNK.test(i.name)) await tidy(join(dir, i.name));
  const left = await fs.readdir(dir).catch(() => ['?']);
  if (left.every((n) => JUNK.test(n))) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

const helpText = (sealed: boolean) => `Backup von Nido

${sealed ? `Hier liegen Kopien deiner Fotos und Dateien, verschlüsselt. Zum Öffnen brauchst du dein
Backup-Passwort oder den Ersatzcode. Ohne eins von beiden kommt niemand heran, auch du nicht.
Bitte hier nichts ändern oder löschen.

  ${SAFE}               Fotos und Dateien, auch die Namen sind verschlüsselt
  ${OLD}   Gelöschtes und Geändertes, wird nach der eingestellten Zeit entfernt
  ${ADMIN}           Konten, Alben und Einstellungen, dazu der geschützte Schlüssel

Ohne Nido an die Fotos kommen:
  „${PAGE}“ im Browser öffnen und diesen Ordner auswählen. Das geht ohne Internet.
  Mit Chrome oder Edge lässt sich alles auf einmal speichern.` : `Hier liegen Kopien deiner Fotos und Dateien als ganz normale Ordner. Du kannst sie jederzeit
öffnen und kopieren, auch ohne Nido. Bitte hier nichts ändern oder löschen.

  Speicher             Fotos und Dateien aus den Nido Apps, je Person ein Ordner
  ${OLD}   Gelöschtes und Geändertes, wird nach der eingestellten Zeit entfernt
  ${ADMIN}           Konten, Alben und Einstellungen`}

Einzelne Fotos fehlen oder sind kaputt:
  Verwaltung im Browser öffnen, Sicherungen, „Fehlendes zurückholen“.

Server kaputt, alles neu:
  1. Nido Server neu installieren, aber noch nicht starten.
${sealed ? `  2. „${PAGE}“ öffnen und „Konten für neuen Server speichern“ wählen.
     Die Datei „restore.db“ in den Datenordner des Servers legen.` : `  2. Die neueste Datei aus „${ADMIN}“ in den Datenordner des Servers kopieren
     und dort in „restore.db“ umbenennen.`}
  3. Dieses Laufwerk und den Speicherordner unter denselben Pfaden wie früher bereitstellen.
  4. Server starten, in der Verwaltung unter Sicherungen ${sealed ? 'das Backup-Passwort eingeben\n     und auf' : 'auf'} „Fehlendes zurückholen“ tippen.
`;
