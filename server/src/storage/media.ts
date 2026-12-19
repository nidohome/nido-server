import { existsSync, promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, join } from 'node:path';
import type { MediaItem, NidoUser } from '@nido/shared';
import type { Db } from '../core/db.ts';
import { type Storage, mimeOf } from './storage.ts';
import { errText, notFound } from '../core/util.ts';

const VID = new Set(['.mp4', '.m4v', '.webm', '.mkv', '.mov', '.avi']), AUD = new Set(['.mp3', '.m4a', '.flac', '.ogg', '.opus', '.wav', '.aac']);
type Stored = Omit<MediaItem, 'positionSec'>;

/** Filme, Serien und Musik aus den Medien-Ordnern. Spielt Dateien direkt ab; Umrechnen übernimmt das Jellyfin-Add-on. */
export class Media {
  private db: Db; private st: Storage; private busy: Promise<void> | null = null;
  constructor(db: Db, st: Storage) { this.db = db; this.st = st; }
  scan() { return (this.busy ??= this.doScan().catch((e) => console.error('Medien-Suche:', errText(e))).finally(() => { this.busy = null; })); }
  private async doScan() {
    for (const s of this.st.sources().filter((x) => x.uses.includes('media') && existsSync(x.path))) {
      const known = new Map(this.db.all<{ id: string; rel: string; data: string }>('SELECT id, rel, data FROM media WHERE source = ?', s.id).map((r) => [r.rel, r])), seen = new Set<string>();
      let complete = true;
      const walk = async (dir: string, parts: string[]) => {
        const items = await fs.readdir(dir, { withFileTypes: true }).catch(() => { complete = false; return []; });
        for (const i of items) {
          if (/^[.@#]/.test(i.name)) continue;
          const p = [...parts, i.name];
          // Persönliche Ordner (Nido/Anna …) gehören nicht in die gemeinsame Mediathek
          if (i.isDirectory()) { if (parts.length < 12 && !(parts.length === 1 && parts[0] === 'Nido' && i.name !== 'Gemeinsam')) await walk(join(dir, i.name), p); continue; }
          const ext = extname(i.name).toLowerCase();
          if (!i.isFile() || (!VID.has(ext) && !AUD.has(ext))) continue;
          const f = await fs.stat(join(dir, i.name)).catch(() => null);
          if (!f) continue;
          const rel = p.join('/'); seen.add(rel);
          const old = known.get(rel), id = old?.id || createHash('sha256').update(`${s.id}|${rel}`).digest('hex').slice(0, 24);
          const item: Stored = { id, ...parse(p), size: f.size, mime: mimeOf(i.name), addedAt: Math.round(f.mtimeMs) }, data = JSON.stringify(item);
          if (old?.data !== data) this.db.run('INSERT INTO media (id, source, rel, data) VALUES (?,?,?,?) ON CONFLICT (id) DO UPDATE SET data = excluded.data', id, s.id, rel, data);
        }
      };
      await walk(s.path, []);
      if (complete) for (const [rel, r] of known) if (!seen.has(rel)) this.db.run('DELETE FROM media WHERE id = ?', r.id);
    }
  }
  list(u: NidoUser): MediaItem[] {
    const ok = new Set(this.st.sources().filter((s) => s.uses.includes('media') && this.st.canUse(u, s)).map((s) => s.id));
    const pos = new Map(this.db.all<{ media_id: string; sec: number }>('SELECT media_id, sec FROM progress WHERE user_id = ?', u.id).map((r) => [r.media_id, r.sec]));
    return this.db.all<{ source: string; data: string }>('SELECT source, data FROM media').filter((r) => ok.has(r.source)).map((r) => { const m = JSON.parse(r.data) as Stored; return { ...m, positionSec: pos.get(m.id) || 0 }; })
      .sort((a, b) => (a.group || a.title).localeCompare(b.group || b.title, 'de', { numeric: true }) || (a.season || 0) - (b.season || 0) || (a.episode || 0) - (b.episode || 0) || a.title.localeCompare(b.title, 'de', { numeric: true }));
  }
  file(u: NidoUser, id: string) {
    const r = this.db.one<{ source: string; rel: string }>('SELECT source, rel FROM media WHERE id = ?', id), s = r && this.st.sources().find((x) => x.id === r.source);
    if (!r || !s || !s.uses.includes('media') || !this.st.canUse(u, s)) throw notFound('Nicht gefunden');
    return join(s.path, ...r.rel.split('/'));
  }
  setProgress(u: NidoUser, id: string, sec: number) {
    this.file(u, id);
    this.db.run('INSERT INTO progress (user_id, media_id, sec, at) VALUES (?,?,?,?) ON CONFLICT (user_id, media_id) DO UPDATE SET sec = excluded.sec, at = excluded.at', u.id, id, sec, Date.now());
  }
}

const nice = (s: string) => s.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
/** Titel, Serie und Folge aus Ordner- und Dateinamen lesen */
export function parse(path: string[]): Pick<MediaItem, 'kind' | 'title' | 'group' | 'season' | 'episode' | 'year'> {
  const file = path[path.length - 1], ext = extname(file), stem = file.slice(0, -ext.length), up = path.slice(0, -1);
  if (AUD.has(ext.toLowerCase())) {
    const t = nice(stem.replace(/^\d{1,3}\s*[-._ ]\s*/, '')), m = /^(.+?) - (.+)$/.exec(t);
    return { kind: 'music', title: m ? m[2] : t, group: m ? m[1] : up.length ? nice(up[up.length - 1]) : undefined };
  }
  const e = /^(.*?)[\s._-]*\bS(\d{1,2})[\s._-]*E(\d{1,3})\b[\s._-]*(.*)$/i.exec(stem) || /^(.*?)[\s._-]*\b(\d{1,2})x(\d{2,3})\b[\s._-]*(.*)$/.exec(stem);
  if (e) {
    const parent = up.filter((x) => !/^(staffel|season|s)\s*\d+$/i.test(x)).pop();
    const rest = nice(e[4].replace(/\b(1080p|720p|2160p|4k|web|bluray|x26[45]|h26[45]|german|dl)\b.*$/i, ''));
    return { kind: 'episode', title: rest || `Folge ${Number(e[3])}`, group: nice(e[1]) || (parent ? nice(parent) : 'Serie'), season: Number(e[2]), episode: Number(e[3]) };
  }
  const y = /^(.+?)[\s._(\[-]+((?:19|20)\d\d)(?=[\s._)\]-]|$)/.exec(stem);
  return y ? { kind: 'movie', title: nice(y[1]), year: Number(y[2]) } : { kind: 'movie', title: nice(stem) };
}
