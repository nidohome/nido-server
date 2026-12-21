import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { createServer } from 'node:net';
import type { Db } from '../core/db.ts';
import { HttpError, bad, errText } from '../core/util.ts';

const run = promisify(execFile);

/**
 * Nido AI: ein Sprachmodell, das komplett auf diesem Gerät rechnet.
 * Rechenprogramm ist llama.cpp, das Modell eine GGUF-Datei. Beides lädt Nido erst, wenn ein Admin es ausdrücklich möchte,
 * und prüft die Prüfsumme. Danach braucht die KI kein Internet mehr.
 */
export interface AiModel { id: string; name: string; size: number; ram: number; url: string; file: string; note: string }
export const MODELS: AiModel[] = [
  { id: 'qwen3-1.7b', name: 'Qwen3 1.7B', size: 1834426016, ram: 4, file: 'Qwen3-1.7B-Q8_0.gguf', url: 'https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q8_0.gguf', note: 'Klein und flink. Reicht für Befehle fürs Zuhause, auch auf einem NAS.' },
  { id: 'qwen3-4b', name: 'Qwen3 4B', size: 2497280256, ram: 8, file: 'Qwen3-4B-Q4_K_M.gguf', url: 'https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf', note: 'Versteht deutlich mehr und legt Abläufe sauberer an. Gut für Mini-PCs.' },
  { id: 'qwen3-8b', name: 'Qwen3 8B', size: 5027783488, ram: 16, file: 'Qwen3-8B-Q4_K_M.gguf', url: 'https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf', note: 'Am klügsten. Für einen Mac mini oder einen PC mit viel Arbeitsspeicher.' }
];

/** Was dieses Gerät für die KI mitbringt */
export function machine() {
  const ram = Math.round(totalmem() / 2 ** 30), apple = process.platform === 'darwin' && process.arch === 'arm64';
  // Apple-Chips rechnen auf dem Grafikteil mit dem ganzen Arbeitsspeicher, das zählt mehr als die Kernzahl
  const score = ram * (apple ? 3 : 1) + cpus().length;
  const fits = MODELS.filter((m) => m.ram <= ram);
  return { ram, cores: cpus().length, apple, score, suggest: (fits.at(-1) || MODELS[0]).id, platform: build() !== null };
}

/** Welches llama.cpp-Paket zu diesem Gerät passt. null = gibt es nicht fertig. */
export function build(platform = process.platform, arch = process.arch): RegExp | null {
  if (platform === 'darwin' && arch === 'arm64') return /^llama-b\d+-bin-macos-arm64\.tar\.gz$/;
  if (platform === 'linux' && arch === 'x64') return /^llama-b\d+-bin-ubuntu-x64\.tar\.gz$/;
  if (platform === 'linux' && arch === 'arm64') return /^llama-b\d+-bin-ubuntu-arm64\.tar\.gz$/;
  if (platform === 'win32' && arch === 'x64') return /^llama-b\d+-bin-win-cpu-x64\.zip$/;
  if (platform === 'win32' && arch === 'arm64') return /^llama-b\d+-bin-win-cpu-arm64\.zip$/;
  return null;
}

export type AiState = 'off' | 'downloading' | 'starting' | 'ready' | 'error';
export interface EngineStatus { state: AiState; model: string; progress: number; error: string; engine: string; installed: string[] }
interface Saved { enabled: boolean; model: string; engine: string }
type Message = { role: 'system' | 'user' | 'assistant' | 'tool'; content: string; tool_calls?: ToolCall[]; tool_call_id?: string };
export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
export interface Completion { content: string; tool_calls: ToolCall[] }

const RELEASES = 'https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10';

export class Engine {
  private db: Db; private dir: string; private proc: ChildProcess | null = null; private port = 0;
  private st: Omit<EngineStatus, 'installed'> = { state: 'off', model: '', progress: 0, error: '', engine: '' };
  private abort: AbortController | null = null;
  /** Für Tests oder ein schon laufendes llama.cpp: fertige Adresse statt eigenem Prozess */
  private external = process.env.NIDO_AI_URL || '';
  onChange: () => void = () => {};
  constructor(db: Db, dataDir: string) { this.db = db; this.dir = join(dataDir, 'ai'); }

  private get saved() { return this.db.get<Saved>('ai.engine', { enabled: false, model: '', engine: '' }); }
  private set(p: Partial<typeof this.st>) { this.st = { ...this.st, ...p }; this.onChange(); }
  installed() { return existsSync(join(this.dir, 'models')) ? MODELS.filter((m) => existsSync(join(this.dir, 'models', m.file))).map((m) => m.id) : []; }
  status(): EngineStatus { return { ...this.st, installed: this.installed() }; }
  ready() { return this.st.state === 'ready'; }

  async start() { const s = this.saved; if (s.enabled && s.model) await this.launch(s.model).catch(() => {}); }

  /** Laden (falls nötig) und starten. Läuft im Hintergrund weiter, der Fortschritt kommt über status(). */
  enable(model: string) {
    const m = MODELS.find((x) => x.id === model);
    if (!m) throw bad('Dieses Modell kennt Nido nicht');
    if (!this.external && !build()) throw bad('Für dieses Gerät gibt es das Rechenprogramm nicht fertig. Nimm ein anderes Gerät im Zuhause.');
    if (this.st.state === 'downloading' || this.st.state === 'starting') throw bad('Nido AI wird gerade eingerichtet');
    this.db.set('ai.engine', { ...this.saved, enabled: true, model });
    void this.launch(model).catch((e) => this.set({ state: 'error', error: errText(e), progress: 0 }));
  }
  async disable() { this.db.set('ai.engine', { ...this.saved, enabled: false }); this.abort?.abort(); await this.stop(); this.set({ state: 'off', progress: 0, error: '' }); }
  remove(model: string) {
    const m = MODELS.find((x) => x.id === model);
    if (!m) throw bad('Dieses Modell kennt Nido nicht');
    if (this.saved.enabled && this.saved.model === model) throw bad('Schalte Nido AI zuerst aus');
    rmSync(join(this.dir, 'models', m.file), { force: true });
  }

  private async launch(model: string) {
    const m = MODELS.find((x) => x.id === model)!;
    await this.stop();
    if (this.external) { this.set({ state: 'starting', model, error: '' }); await this.waitReady(); this.set({ state: 'ready', engine: 'extern' }); return; }
    const bin = await this.ensureEngine(), file = await this.ensureModel(m);
    this.set({ state: 'starting', model, progress: 0, error: '' });
    this.port = await freePort();
    // Nur auf dieser Maschine erreichbar. Andere Geräte fragen über Nido, mit Kopplung.
    const threads = Math.max(1, Math.min(8, cpus().length - 1));
    this.proc = spawn(bin, ['-m', file, '--host', '127.0.0.1', '--port', String(this.port), '--jinja', '-c', '8192', '-t', String(threads), '--no-webui'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let log = '';
    this.proc.stderr?.on('data', (d: Buffer) => { log = (log + d.toString()).slice(-2000); });
    this.proc.on('exit', (code) => { if (this.proc) { this.proc = null; this.set({ state: 'error', error: `Das Rechenprogramm ist beendet (${code}). ${/out of memory|failed to allocate/i.test(log) ? 'Zu wenig Arbeitsspeicher, nimm ein kleineres Modell.' : ''}`.trim() }); } });
    await this.waitReady();
    this.set({ state: 'ready' });
  }
  private async stop() {
    const p = this.proc; this.proc = null;
    if (!p) return;
    p.kill(); await new Promise((ok) => { const t = setTimeout(ok, 3000); p.once('exit', () => { clearTimeout(t); ok(null); }); });
  }
  close() { this.abort?.abort(); void this.stop(); }

  private url() { return this.external || `http://127.0.0.1:${this.port}`; }
  private async waitReady() {
    for (let i = 0; i < 240; i++) {
      if (!this.external && !this.proc) throw new Error('Das Rechenprogramm ist nicht gestartet');
      try { if ((await fetch(`${this.url()}/health`, { signal: AbortSignal.timeout(2000) })).ok) return; } catch {}
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('Das Modell lädt nicht. Ist genug Arbeitsspeicher frei?');
  }

  // ---- Laden aus dem Internet, nur nach Zustimmung ----
  private async ensureEngine() {
    const dir = join(this.dir, 'engine'), name = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
    const found = existsSync(dir) ? findFile(dir, name) : null;
    if (found) { this.set({ engine: readdirSync(dir).find((d) => d.startsWith('b')) || '' }); return found; }
    const want = build()!;
    this.set({ state: 'downloading', progress: 0 });
    const r = await fetch(RELEASES, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Nido' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`GitHub antwortet mit ${r.status}`);
    const releases = await r.json() as Array<{ tag_name: string; assets: Array<{ name: string; browser_download_url: string; size: number; digest?: string }> }>;
    const rel = releases.find((x) => x.assets.some((a) => want.test(a.name)));
    const asset = rel?.assets.find((a) => want.test(a.name));
    if (!rel || !asset) throw new Error('Kein passendes Rechenprogramm gefunden');
    const tmp = join(this.dir, 'tmp'), archive = join(tmp, asset.name), target = join(dir, rel.tag_name);
    rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp, { recursive: true });
    await this.download(asset.browser_download_url, archive, asset.size, asset.digest?.replace(/^sha256:/, ''), 0, 0.05);
    mkdirSync(target, { recursive: true });
    await run('tar', ['-xf', archive, '-C', target]);
    rmSync(tmp, { recursive: true, force: true });
    const bin = findFile(target, name);
    if (!bin) throw new Error('Im Paket fehlt llama-server');
    this.set({ engine: rel.tag_name });
    return bin;
  }
  private async ensureModel(m: AiModel) {
    const dir = join(this.dir, 'models'), file = join(dir, m.file);
    if (existsSync(file) && statSync(file).size === m.size) return file;
    mkdirSync(dir, { recursive: true });
    // Prüfsumme kommt von Hugging Face selbst (x-linked-etag ist bei großen Dateien der SHA-256)
    const head = await fetch(m.url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(15000) });
    const sha = (head.headers.get('x-linked-etag') || '').replace(/"/g, '');
    await this.download(m.url, `${file}.part`, m.size, /^[0-9a-f]{64}$/.test(sha) ? sha : undefined, 0.05, 1);
    renameSync(`${file}.part`, file);
    return file;
  }
  private async download(url: string, to: string, size: number, sha: string | undefined, from: number, until: number) {
    this.set({ state: 'downloading' });
    this.abort = new AbortController();
    const r = await fetch(url, { signal: this.abort.signal, headers: { 'User-Agent': 'Nido' } });
    if (!r.ok || !r.body) throw new Error(`Laden fehlgeschlagen (${r.status})`);
    const hash = createHash('sha256'); let got = 0, last = 0;
    const counter = new TransformStream<Uint8Array, Uint8Array>({ transform: (chunk, ctl) => {
      got += chunk.length; hash.update(chunk);
      const p = from + (until - from) * Math.min(1, got / (size || 1));
      if (p - last > 0.005) { last = p; this.set({ progress: p }); }
      ctl.enqueue(chunk);
    } });
    await pipeline(Readable.fromWeb(r.body.pipeThrough(counter) as never), createWriteStream(to));
    if (size && got !== size) { rmSync(to, { force: true }); throw new Error('Die Datei ist unvollständig angekommen'); }
    if (sha && hash.digest('hex') !== sha) { rmSync(to, { force: true }); throw new Error('Prüfsumme stimmt nicht, die Datei wurde verworfen'); }
  }

  // ---- Rechnen ----
  /** Eine Antwort vom Modell, auf Wunsch mit Werkzeugen. Das Modell denkt nicht laut nach, das spart Zeit. */
  async complete(messages: Message[], tools: object[] = []): Promise<Completion> {
    if (!this.ready()) throw new HttpError(503, 'Nido AI ist gerade nicht bereit');
    const r = await fetch(`${this.url()}/v1/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(180000),
      body: JSON.stringify({ messages, ...(tools.length ? { tools } : {}), temperature: 0.3, max_tokens: 800, chat_template_kwargs: { enable_thinking: false } })
    }).catch((e) => { throw new HttpError(502, `Nido AI antwortet nicht: ${errText(e)}`); });
    if (!r.ok) throw new HttpError(502, `Nido AI antwortet mit ${r.status}`);
    const j = await r.json() as { choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[] } }> };
    const msg = j.choices?.[0]?.message || {};
    // Manche Modelle schreiben trotzdem <think>…</think> davor
    return { content: (msg.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim(), tool_calls: msg.tool_calls || [] };
  }
}

function findFile(dir: string, name: string): string | null {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory()) { const x = findFile(p, name); if (x) return x; }
  }
  return null;
}
function freePort() { return new Promise<number>((ok, fail) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const a = s.address(); s.close(() => (a && typeof a === 'object' ? ok(a.port) : fail(new Error('kein Port')))); }); }); }
