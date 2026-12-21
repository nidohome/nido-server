import { t, lang } from '@nido/ui';
import { useEffect, useMemo, useState } from 'react';
import { Check, Download, Palette, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import type { ThemeInfo, ThemeManifest } from '@nido/shared';
import { Button, Confirm, Field, Sheet, applyTheme, attempt, deviceTheme, nido, setDeviceTheme, size, toast, useFetch, useNido, type ThemeRef } from '@nido/ui';
/** Name in der Sprache des Geräts, wenn das Theme ihn mitbringt */
const themeName = (it: ThemeInfo) => it.i18n?.[lang]?.name ?? it.name;

type Pkg = { nido: 1; kind: 'theme'; manifest: ThemeManifest; files: Record<string, string> };
const ref = (it: ThemeInfo | ThemeManifest): ThemeRef => ({ id: it.id, version: it.version, css: it.css, appearance: it.appearance });
const fileUrl = (it: ThemeInfo, name: string) => nido.url(`/api/themes/${it.id}/files/${encodeURIComponent(name)}?v=${encodeURIComponent(it.version)}`);
const slug = (s: string) => s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'mein-theme';
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const unb64 = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif', svg: 'image/svg+xml', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' };

/** Kleine Vorschau aus Bild oder Hauptfarben */
function Swatch({ t: it }: { t?: ThemeInfo }) {
  if (it?.preview) return <img className="swatch" src={fileUrl(it, it.preview)} alt="" />;
  const c = it?.colors || {}, bg = c.bg || '#0b0a0d', text = c.text || '#f6f3ee', accent = c.accent || '#ffb367', card = c.card || 'rgba(255,255,255,0.08)';
  return <div className="swatch" style={{ background: bg, color: text }}><div style={{ background: card }}><b className="serif" style={{ fontSize: 22 }}>Aa</b><i style={{ background: accent }} /></div></div>;
}

// ---- Editor: Farben, freies CSS, Bilder und Schriften, Live-Vorschau ----
const START = `/* Hier ist alles erlaubt, was CSS kann. Ein paar Ideen:

html[data-app="photos"] body { background: #000; }   nur in Photos
.card { border-radius: 8px; }                         eckigere Karten
h1 { font-family: "Meine Schrift"; }                  eigene Schrift, siehe unten

@font-face { font-family: "Meine Schrift"; src: url(meine-schrift.woff2); }
body::before { background: url(hintergrund.jpg) center / cover; }
*/
`;
const MARK = ['/* nido:farben */', '/* /nido:farben */'];
function colorsCss(c: Record<string, string>, light: boolean) {
  const v: string[] = [];
  if (c.bg) v.push(`--bg: ${c.bg};`);
  if (c.text) v.push(`--text: ${c.text}; --dim: color-mix(in srgb, ${c.text} 64%, transparent); --faint: color-mix(in srgb, ${c.text} 42%, transparent);`);
  if (c.accent) v.push(`--accent: ${c.accent};`);
  if (c.card) v.push(`--card: color-mix(in srgb, ${c.card} 70%, transparent); --card-2: ${c.card}; --line: color-mix(in srgb, ${c.text || (light ? '#000' : '#fff')} 12%, transparent);`);
  return v.length ? `${MARK[0]}\n:root { ${v.join(' ')} }\n${c.accent ? `.btn.primary { background: ${c.accent}; } .toggle[aria-checked='true'] { background: ${c.accent}; }\n` : ''}${MARK[1]}\n` : '';
}
function Editor({ start, onClose }: { start: Pkg | null; onClose: () => void }) {
  const m = start?.manifest, own = Boolean(start && !start.manifest.id.endsWith('-vorlage'));
  const cssStart = start ? unb64(start.files[m!.css] || '') : START, body = cssStart.includes(MARK[1]) ? cssStart.slice(cssStart.indexOf(MARK[1]) + MARK[1].length).replace(/^\n/, '') : cssStart;
  const [name, setName] = useState(m?.name || ''), [desc, setDesc] = useState(m?.description || ''), [light, setLight] = useState(m?.appearance === 'light');
  const [colors, setColors] = useState<Record<string, string>>({ ...(m?.colors || {}) }), [css, setCss] = useState(body), [files, setFiles] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(start?.files || {}).filter(([k]) => k !== m?.css)));
  const [live, setLive] = useState(true), id = m && own ? m.id : slug(name);
  const full = colorsCss(colors, light) + css;
  // Vorschau: dieselbe CSS-Datei, Bilder und Schriften als eingebettete Daten
  useEffect(() => {
    let el = document.getElementById('nido-theme-preview') as HTMLStyleElement | null;
    if (!live) { el?.remove(); return; }
    if (!el) { el = document.createElement('style'); el.id = 'nido-theme-preview'; }
    el.textContent = full.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (all, _q, n) => (files[n] ? `url("data:${MIME[n.split('.').pop()!.toLowerCase()] || ''};base64,${files[n]}")` : all));
    document.head.append(el); document.documentElement.style.colorScheme = light ? 'light' : 'dark';
  }, [full, files, live, light]);
  useEffect(() => () => { document.getElementById('nido-theme-preview')?.remove(); applyTheme(); }, []);
  const add = (list: FileList | null) => { for (const f of Array.from(list || [])) { const r = new FileReader(); r.onload = () => setFiles((x) => ({ ...x, [f.name.replace(/[^\w.-]/g, '-')]: String(r.result).split(',')[1] })); r.readAsDataURL(f); } };
  const save = () => attempt(async () => {
    const manifest = { id, name: name.trim(), version: `1.0.${Date.now() % 1e7}`, author: m?.author && own ? m.author : t('Ich'), description: desc, appearance: light ? 'light' : 'dark', colors, css: 'theme.css' };
    await nido.post('/api/themes', { nido: 1, kind: 'theme', manifest, files: { ...files, 'theme.css': b64(full) } });
    onClose();
  }, t('Theme gespeichert'));
  const ColorPick = ({ k, label }: { k: string; label: string }) => <label className="colorpick"><input type="color" value={colors[k] || '#888888'} onChange={(e) => setColors({ ...colors, [k]: e.target.value })} /><span className="small">{label}</span>{colors[k] && <button type="button" className="small dim" onClick={() => { const { [k]: _, ...rest } = colors; setColors(rest); }}>{t('zurück')}</button>}</label>;
  return <Sheet title={own ? `${m!.name} bearbeiten` : t('Neues Theme')} onClose={onClose}><div className="stack">
    <div className="row wrap"><Field label={t('Name')}><input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder={t('Mein Theme')} /></Field></div>
    <Field label={t('Beschreibung')}><input className="input" value={desc} maxLength={300} onChange={(e) => setDesc(e.target.value)} /></Field>
    <fieldset className="rooms"><legend className="small dim">{t('Grundton')}</legend><button type="button" className="chip" aria-pressed={!light} onClick={() => setLight(false)}>{t('Dunkel')}</button><button type="button" className="chip" aria-pressed={light} onClick={() => setLight(true)}>{t('Hell')}</button></fieldset>
    <fieldset className="rooms"><legend className="small dim">{t('Farben')}</legend><ColorPick k="bg" label={t('Hintergrund')} /><ColorPick k="text" label={t('Schrift')} /><ColorPick k="accent" label={t('Akzent')} /><ColorPick k="card" label={t('Karten')} /></fieldset>
    <Field label="CSS" hint={t('Alles, was CSS kann, auch Animationen und eigene Schriften. Jede App hat ein Kennzeichen: html[data-app="admin"], "dashboard", "photos", "files", "media", "control", "guest". Nicht erlaubt: JavaScript und Dateien aus dem Internet.')}><textarea className="input code" rows={14} spellCheck={false} value={css} onChange={(e) => setCss(e.target.value)} /></Field>
    <div className="stack tight"><div className="row"><span className="grow small dim">{t('Bilder und Schriften im Theme. Im CSS mit url(name) verwenden.')}</span><label className="btn small"><Upload size={15} />{t('Hinzufügen')}<input type="file" multiple hidden accept=".png,.jpg,.jpeg,.webp,.avif,.gif,.svg,.woff2,.woff,.ttf,.otf" onChange={(e) => { add(e.target.files); e.target.value = ''; }} /></label></div>
      {Object.keys(files).length > 0 && <div className="card list">{Object.entries(files).map(([n, d]) => <div key={n} className="row"><code className="grow clip">{n}</code><span className="small dim num">{size(d.length * 0.75)}</span><button className="btn small" onClick={() => setCss((c) => `${c}\n/* url(${n}) */`)}>{t('Einfügen')}</button><button className="icon-btn" aria-label={t('Entfernen')} onClick={() => { const { [n]: _, ...rest } = files; setFiles(rest); }}><Trash2 size={16} /></button></div>)}</div>}</div>
    <div className="row"><span className="grow">{t('Vorschau auf dieser Seite')}</span><button className="btn small" onClick={() => setLive(!live)}>{live ? t('Aus') : 'An'}</button></div>
    <Button className="primary wide" disabled={!name.trim()} onClick={save}>{t('Speichern')}</Button>
  </div></Sheet>;
}

/** Seite „Aussehen“: Themes wählen, installieren, selbst bauen */
export function ThemesPage() {
  const { snap } = useNido(), s = snap!.settings, { data, error, refresh } = useFetch<ThemeInfo[]>('/api/themes', ['settings']);
  const [mine, setMine] = useState(deviceTheme()), [edit, setEdit] = useState<Pkg | null | undefined>(), [del, setDel] = useState<ThemeInfo | null>(null);
  const home = s.theme, here = mine === undefined ? home : mine?.id || '';
  useEffect(() => { applyTheme(home && data?.find((it) => it.id === home) ? ref(data.find((it) => it.id === home)!) : null); }, [home, data]);
  const forAll = (it: ThemeInfo | null) => attempt(() => nido.patch('/api/settings', { theme: it?.id || '' }), it ? t('„{0}“ gilt jetzt für alle', themeName(it)) : t('Alle sehen wieder das normale Nido'));
  const onlyHere = (it: ThemeInfo | null | undefined) => { setDeviceTheme(it === undefined ? undefined : it ? ref(it) : null); setMine(deviceTheme()); toast(it === undefined ? t('Dieses Gerät folgt wieder dem Zuhause') : t('Gilt jetzt auf diesem Gerät')); };
  const load = (id: string, copy: boolean) => attempt(async () => { const p = await nido.get<Pkg>(`/api/themes/${id}/export`); setEdit(copy ? { ...p, manifest: { ...p.manifest, id: `${p.manifest.id}-vorlage`, name: `${p.manifest.name} (eigen)`, author: t('Ich') } } : p); });
  const pick = (f?: File) => f && attempt(async () => { let raw: unknown; try { raw = JSON.parse(await f.text()); } catch { throw new Error(t('Das ist keine Theme-Datei von Nido')); } await nido.post('/api/themes', raw); refresh(); }, t('Theme installiert'));
  const list = useMemo(() => [null, ...(data || [])] as Array<ThemeInfo | null>, [data]);
  return <>
    <div className="head"><p className="dim">{t('Themes ändern das Aussehen von Verwaltung, Dashboard, Photos, Files und Media. Völlig frei, solange es CSS ist. Für alle legst du hier fest, jedes Gerät darf zusätzlich ein eigenes wählen.')}</p>
      <label className="btn"><Upload size={17} />{t('Datei installieren')}<input type="file" accept=".json,.nido-theme" hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} /></label><button className="btn primary" onClick={() => setEdit(null)}><Plus size={17} />{t('Theme erstellen')}</button></div>
    {error && <p className="err">{error}</p>}
    {mine !== undefined && <p className="card small" style={{ marginBottom: 12 }}>{t('Dieses Gerät hat ein eigenes Theme.')}{' '}<button className="link" style={{ color: 'var(--accent)' }} onClick={() => onlyHere(undefined)}>{t('Wieder wie das Zuhause')}</button></p>}
    <div className="cards">{list.map((it) => { const id = it?.id || ''; return <article key={id || 'nido'} className="card stack tight">
      <Swatch t={it || undefined} />
      <div className="row"><div className="grow" style={{ minWidth: 0 }}><h2 className="clip">{it ? themeName(it) : t('Nido')}</h2><p className="small dim clip">{it ? `${it.author} · ${it.appearance === 'light' ? 'hell' : 'dunkel'}${it.builtin ? '' : ` · ${size(it.size)}`}` : t('Das normale Aussehen')}</p></div>{home === id && <span className="badge warm">{t('Für alle')}</span>}{here === id && mine !== undefined && <span className="badge ok">{t('Hier')}</span>}</div>
      {it?.description && <p className="small dim">{it.i18n?.[lang]?.description ?? it.description}</p>}
      <div className="row wrap" style={{ gap: 8, marginTop: 'auto', paddingTop: 6 }}>
        {home !== id ? <Button className="small" onClick={() => forAll(it)}><Check size={15} />{t('Für alle')}</Button> : null}
        {here !== id || mine === undefined ? <button className="btn small" onClick={() => onlyHere(it)}>{t('Nur hier')}</button> : null}
        {it && (it.builtin ? <button className="btn small" onClick={() => void load(it.id, true)}><Pencil size={14} />{t('Als Vorlage')}</button> : <button className="btn small" onClick={() => void load(it.id, false)}><Pencil size={14} />{t('Bearbeiten')}</button>)}
        {it && <a className="icon-btn" aria-label={t('Als Datei speichern')} href={`data:application/json,`} onClick={(e) => { e.preventDefault(); void attempt(async () => { const p = await nido.get<Pkg>(`/api/themes/${it.id}/export`), a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(p)], { type: 'application/json' })); a.download = `${it.id}.nido-theme`; a.click(); }); }}><Download size={16} /></a>}
        {it && !it.builtin && <button className="icon-btn" aria-label={t('Entfernen')} onClick={() => setDel(it)}><Trash2 size={16} /></button>}
      </div></article>; })}</div>
    {!data?.length && !error && <p className="dim" style={{ marginTop: 12 }}><Palette size={15} style={{ verticalAlign: -2 }} />{' '}{t('Noch keine Themes außer dem normalen Nido.')}</p>}
    {edit !== undefined && <Editor start={edit} onClose={() => { setEdit(undefined); refresh(); }} />}
    {del && <Confirm title={`${del.name} entfernen?`} text={t('Wer es gerade nutzt, sieht wieder das normale Nido.')} yes={t('Entfernen')} onClose={() => setDel(null)} onYes={() => void attempt(async () => { await nido.del(`/api/themes/${del.id}`); if (mine?.id === del.id) onlyHere(undefined); refresh(); }, t('Entfernt'))} />}
  </>;
}
