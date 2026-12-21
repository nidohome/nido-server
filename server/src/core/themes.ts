import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { ThemeInfo, ThemeManifest } from '@nido/shared';
import { bad, notFound, oneOf, str } from './util.ts';

/**
 * Themes: ein Ordner mit manifest.json, einer CSS-Datei und beliebig vielen Bildern und Schriften.
 * Mit CSS ist fast alles erlaubt: Farben, Schriften, Hintergründe, Formen, Animationen, auch jede App einzeln.
 * Nicht erlaubt: JavaScript und alles, was etwas aus dem Internet nachlädt. Ein fremdes Theme läuft in derselben Seite,
 * mit der man Türen öffnet. Es darf also weder mitlesen noch etwas nach draußen schicken.
 */
export const THEME_FILES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf'
};
const MAX_FILE = 8 * 2 ** 20, MAX_ALL = 25 * 2 ** 20, ID = /^[a-z0-9][a-z0-9-]{0,39}$/, NAME = /^[\w-][\w.-]{0,79}$/;
export interface ThemePackage { nido: 1; kind: 'theme'; manifest: ThemeManifest; files: Record<string, string> }

/** Prüft die CSS-Datei. Liefert den Grund, warum sie nicht geht, oder null. */
export function checkCss(css: string, files: string[]): string | null {
  // Eingebettete Bilder (data:) zuerst beiseite: Ein SVG darin nennt oft http://www.w3.org, lädt aber nichts. Bilder in CSS laden nie etwas nach.
  const data: string[] = [], text = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\(\s*(?:"(data:[^"]*)"|'(data:[^']*)'|(data:[^)'"\s]*))\s*\)/gi, (_, a, b, c) => { data.push(a ?? b ?? c); return `url(#data${data.length - 1})`; });
  for (const d of data) if (!/^data:(image\/(png|jpe?g|gif|webp|avif|svg\+xml)|font\/[\w-]+|application\/font-woff2?)[;,]/i.test(d)) return 'Eingebettet sind nur Bilder und Schriften erlaubt.';
  if (/@import/i.test(text)) return '@import ist nicht erlaubt. Leg alles in eine Datei.';
  if (/expression\s*\(|javascript:|-moz-binding|behavior\s*:/i.test(text)) return 'Das Theme enthält Code. Erlaubt ist nur CSS.';
  if (/:\/\/|(^|[\s(,'"])\/\/\w/.test(text)) return 'Das Theme lädt etwas aus dem Internet. Leg Bilder und Schriften mit ins Theme.';
  for (const m of text.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)|image-set\(([^)]*)\)/gi)) {
    const refs = m[3] !== undefined ? [...m[3].matchAll(/(['"])(.*?)\1/g)].map((x) => x[2]) : [m[2]];
    for (const r of refs) {
      if (!r || /^data:(image\/(png|jpe?g|gif|webp|avif|svg\+xml)|font\/[\w-]+|application\/font-woff2?)[;,]/i.test(r) || r.startsWith('#')) continue;
      if (r.includes('\\') || /^[a-z][\w+.-]*:/i.test(r) || r.startsWith('/')) return `„${r.slice(0, 60)}“ zeigt nach draußen. Erlaubt sind Dateien aus dem Theme.`;
      if (!files.includes(r.replace(/^\.\//, ''))) return `Die Datei „${r.slice(0, 60)}“ fehlt im Theme.`;
    }
  }
  return null;
}
/** Eine SVG-Datei darf nichts ausführen */
const svgOk = (t: string) => !/<script|\son\w+\s*=|javascript:|<foreignObject|xlink:href\s*=\s*["']?(?!#)|href\s*=\s*["']?(?!#|data:image)/i.test(t);

export function checkManifest(raw: unknown): ThemeManifest {
  if (!raw || typeof raw !== 'object') throw bad('manifest.json fehlt oder ist kaputt');
  const m = raw as Record<string, unknown>, id = str(m.id, 'Kennung', 40).toLowerCase();
  if (!ID.test(id)) throw bad('Die Kennung darf nur Kleinbuchstaben, Ziffern und Bindestriche enthalten');
  const colors = m.colors && typeof m.colors === 'object' ? Object.fromEntries(Object.entries(m.colors as Record<string, unknown>).filter(([k, v]) => ['bg', 'text', 'accent', 'card'].includes(k) && typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v))) : {};
  const css = m.css === undefined ? 'theme.css' : str(m.css, 'CSS-Datei', 80);
  // Name und Beschreibung in anderen Sprachen: { "en": { "name": "…", "description": "…" } }
  const tx = m.i18n && typeof m.i18n === 'object' && !Array.isArray(m.i18n) ? Object.entries(m.i18n as Record<string, unknown>).filter(([l, v]) => /^[a-z]{2}$/.test(l) && v && typeof v === 'object').slice(0, 20)
    .map(([l, v]) => { const x = v as Record<string, unknown>; return [l, { ...(typeof x.name === 'string' ? { name: x.name.slice(0, 60) } : {}), ...(typeof x.description === 'string' ? { description: x.description.slice(0, 300) } : {}) }] as const; }) : [];
  const i18n = tx.length ? Object.fromEntries(tx) : undefined;
  if (extname(css) !== '.css' || !NAME.test(css)) throw bad('Die CSS-Datei muss auf .css enden');
  return { id, name: str(m.name, 'Name', 60), version: str(m.version ?? '1.0.0', 'Version', 20), author: str(m.author ?? 'Unbekannt', 'Autor', 60), description: m.description === undefined ? '' : str(m.description, 'Beschreibung', 300, 0),
    appearance: oneOf(m.appearance ?? 'dark', ['dark', 'light'] as const, 'Hell oder dunkel'), colors, css, ...(m.preview !== undefined ? { preview: str(m.preview, 'Vorschaubild', 80) } : {}), ...(i18n ? { i18n } : {}) };
}
/** Prüft ein ganzes Theme: Namen, Dateiarten, Größen, CSS */
export function checkPackage(raw: unknown): { manifest: ThemeManifest; files: Map<string, Buffer> } {
  const p = raw as Partial<ThemePackage>;
  if (!p || p.nido !== 1 || p.kind !== 'theme' || !p.files || typeof p.files !== 'object') throw bad('Das ist keine Theme-Datei von Nido');
  const manifest = checkManifest(p.manifest), files = new Map<string, Buffer>();
  let all = 0;
  for (const [name, data] of Object.entries(p.files)) {
    if (!NAME.test(name) || name.includes('..') || !THEME_FILES[extname(name).toLowerCase()]) throw bad(`„${name.slice(0, 60)}“ darf nicht in ein Theme. Erlaubt sind CSS, Bilder und Schriften.`);
    if (typeof data !== 'string') throw bad('Das Theme ist kaputt');
    const b = Buffer.from(data, 'base64'); all += b.length;
    if (b.length > MAX_FILE) throw bad(`„${name}“ ist größer als 8 MB`);
    if (extname(name).toLowerCase() === '.svg' && !svgOk(b.toString('utf8'))) throw bad(`„${name}“ enthält Code oder Verweise nach draußen`);
    files.set(name, b);
  }
  if (all > MAX_ALL) throw bad('Das Theme ist größer als 25 MB');
  if (files.size > 300) throw bad('Das Theme hat zu viele Dateien');
  const css = files.get(manifest.css);
  if (!css) throw bad(`${manifest.css} fehlt im Theme`);
  const why = checkCss(css.toString('utf8'), [...files.keys()]);
  if (why) throw bad(why);
  if (manifest.preview && !files.has(manifest.preview)) throw bad('Das Vorschaubild fehlt im Theme');
  return { manifest, files };
}

interface Entry { manifest: ThemeManifest; dir: string; builtin: boolean; size: number }
/** Mitgelieferte Themes (Repo nido-themes) und selbst installierte oder erstellte (im Datenordner) */
export class Themes {
  private builtinDir: string; private dir: string; private list = new Map<string, Entry>();
  constructor(builtinDir: string, dataDir: string) { this.builtinDir = builtinDir; this.dir = join(dataDir, 'themes'); mkdirSync(this.dir, { recursive: true }); this.load(); }
  private load() {
    this.list.clear();
    for (const [base, builtin] of [[this.builtinDir, true], [this.dir, false]] as const) {
      if (!base || !existsSync(base)) continue;
      for (const id of readdirSync(base)) {
        const dir = join(base, id);
        try {
          if (!statSync(dir).isDirectory() || !existsSync(join(dir, 'manifest.json'))) continue;
          const files = readdirSync(dir).filter((f) => f !== 'manifest.json' && !f.startsWith('.'));
          const pkg = { nido: 1, kind: 'theme', manifest: JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')), files: Object.fromEntries(files.map((f) => [f, readFileSync(join(dir, f)).toString('base64')])) };
          const { manifest, files: checked } = checkPackage(pkg);
          if (manifest.id !== id) throw new Error('Ordner und Kennung passen nicht zusammen');
          // Ein eigenes Theme mit derselben Kennung ersetzt das mitgelieferte nicht still
          if (!builtin && this.list.get(id)?.builtin) continue;
          this.list.set(id, { manifest, dir, builtin, size: [...checked.values()].reduce((a, b) => a + b.length, 0) });
        } catch (e) { console.warn(`Theme „${id}“ übersprungen:`, e instanceof Error ? e.message : e); }
      }
    }
  }
  all(): ThemeInfo[] { return [...this.list.values()].map((e) => ({ ...e.manifest, builtin: e.builtin, size: e.size })).sort((a, b) => Number(b.builtin) - Number(a.builtin) || a.name.localeCompare(b.name, 'de')); }
  has(id: string) { return this.list.has(id); }
  get(id: string) { const e = this.list.get(id); if (!e) throw notFound('Dieses Theme gibt es nicht'); return e; }
  /** Datei eines Themes, nur Dateiarten aus der Liste */
  file(id: string, name: string) {
    const e = this.get(id), type = THEME_FILES[extname(name).toLowerCase()];
    if (!NAME.test(name) || name.includes('..') || !type || !existsSync(join(e.dir, name))) throw notFound();
    return { full: join(e.dir, name), type, version: e.manifest.version };
  }
  /** Installieren oder ein eigenes Theme speichern. Mitgelieferte lassen sich nicht überschreiben. */
  install(raw: unknown) {
    const { manifest, files } = checkPackage(raw), old = this.list.get(manifest.id);
    if (old?.builtin) throw bad('Ein mitgeliefertes Theme heißt schon so. Gib deinem Theme eine andere Kennung.');
    const dir = join(this.dir, manifest.id);
    rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    for (const [n, b] of files) writeFileSync(join(dir, n), b);
    this.load();
    return this.get(manifest.id).manifest;
  }
  remove(id: string) { const e = this.get(id); if (e.builtin) throw bad('Mitgelieferte Themes bleiben'); rmSync(e.dir, { recursive: true, force: true }); this.load(); }
  /** Als Datei zum Weitergeben */
  export(id: string): ThemePackage {
    const e = this.get(id), files = readdirSync(e.dir).filter((f) => f !== 'manifest.json' && THEME_FILES[extname(f).toLowerCase()]);
    return { nido: 1, kind: 'theme', manifest: e.manifest, files: Object.fromEntries(files.map((f) => [f, readFileSync(join(e.dir, f)).toString('base64')])) };
  }
}
