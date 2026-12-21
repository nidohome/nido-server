import { t, locale } from './lang';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource/instrument-serif/400.css';
import { Delete, Film, FolderOpen, House, Images, LayoutGrid, MonitorSmartphone, Settings2, Smartphone, X } from 'lucide-react';
import type { Snapshot, NidoUser } from '@nido/shared';
import { nido } from '@nido/shared/client';
import './styles.css';
import { boot, findServer, signIn, signOut, useNido, pickServer } from './store';
import { applyTheme, markApp } from './theme';

export * from './store';
export * from './theme';
export * from './push';
export * from './lang';
export * from './language';
export { nido } from '@nido/shared/client';

export { FolderPick } from './folder-pick';
export const Logo = () => (
  <svg className="logo" viewBox="42 44 116 104" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M49.5 102 100 57.5 150.5 102" stroke="#e8a47c" strokeWidth="8.6" />
    <path d="M64.5 112.5A39.3 39.3 0 0 0 135.5 112.5" stroke="#f3f4f6" strokeWidth="9" />
    <circle cx="100" cy="107.5" r="8.2" fill="#e8a47c" />
  </svg>
);

export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" className="toggle" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={(e) => { e.stopPropagation(); onChange(!on); }} />;
}

/** Wischregler. `full` zeigt den ganzen Verlauf (Farbe, Weißton) statt einer Füllung. */
export function Slider({ value, min = 0, max = 100, step = 1, label, unit = '%', fill, full, onChange }: { value: number; min?: number; max?: number; step?: number; label: string; unit?: string; fill?: string; full?: boolean; onChange: (v: number) => void }) {
  const ref = useRef<HTMLDivElement>(null), drag = useRef<{ x: number; y: number; on: boolean } | null>(null), [live, setLive] = useState<number | null>(null), last = useRef(0);
  const v = live ?? value, clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n / step) * step));
  const at = (x: number) => { const b = ref.current!.getBoundingClientRect(); return clamp(min + ((x - b.left) / b.width) * (max - min)); };
  const push = (n: number, final = false) => { setLive(n); if (final || Date.now() - last.current > 120) { last.current = Date.now(); onChange(n); } };
  return (
    <div ref={ref} className={`slider${full ? ' full' : ''}`} role="slider" tabIndex={0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={Math.round(v)}
      style={{ '--v': `${((v - min) / (max - min)) * 100}%`, ...(fill ? { '--fill': fill } : {}) } as React.CSSProperties}
      onPointerDown={(e) => { if (e.button) return; drag.current = { x: e.clientX, y: e.clientY, on: false }; }}
      onPointerMove={(e) => {
        const d = drag.current; if (!d) return;
        // Erst ab einer waagerechten Bewegung regeln, damit Scrollen nichts verstellt
        if (!d.on) { if (Math.abs(e.clientX - d.x) < 5) return; d.on = true; e.currentTarget.setPointerCapture(e.pointerId); }
        push(at(e.clientX));
      }}
      onPointerUp={(e) => { if (drag.current) { push(at(e.clientX), true); setTimeout(() => setLive(null), 400); } drag.current = null; }}
      onPointerCancel={() => { drag.current = null; setLive(null); }}
      onKeyDown={(e) => { const s = e.shiftKey ? 10 : 1, k = { ArrowRight: s, ArrowUp: s, ArrowLeft: -s, ArrowDown: -s }[e.key]; if (k) { e.preventDefault(); onChange(clamp(value + k * step)); } }}>
      <i /><span><b>{label}</b><b className="num">{unit === '' ? '' : `${Math.round(v * 10) / 10} ${unit}`}</b></span>
    </div>
  );
}

export function Sheet({ title, onClose, children, action }: { title: string; onClose: () => void; children: ReactNode; action?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null), close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null, body = document.body.style.overflow; document.body.style.overflow = 'hidden';
    ref.current?.focus({ preventScroll: true });
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { const all = document.querySelectorAll('.sheet'); if (all[all.length - 1] === ref.current) close.current(); }
      if (e.key !== 'Tab') return;
      const f = [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input,select,textarea,a[href],[tabindex="0"]') || [])]; if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    };
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = body; before?.focus?.({ preventScroll: true }); };
  }, []);
  return (
    <div className="scrim" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref} style={{ outline: 'none' }}>
        <header><h2>{title}</h2>{action}<button className="icon-btn" aria-label={t('Schließen')} onClick={onClose}><X size={20} /></button></header>
        {children}
      </div>
    </div>
  );
}
export function Confirm({ title, text, yes, onYes, onClose }: { title: string; text: string; yes: string; onYes: () => void; onClose: () => void }) {
  return <Sheet title={title} onClose={onClose}><div className="stack"><p className="dim">{text}</p><div className="row"><button className="btn grow" onClick={onClose}>{t('Abbrechen')}</button><button className="btn danger grow" onClick={() => { onYes(); onClose(); }}>{yes}</button></div></div></Sheet>;
}

export function PinSheet({ title, onPin, onClose }: { title: string; onPin: (pin: string) => Promise<string | null>; onClose: () => void }) {
  const [pin, setPin] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const go = useCallback(async () => { if (pin.length < 4 || busy) return; setBusy(true); const e = await onPin(pin); setBusy(false); if (e) { setErr(e); setPin(''); } else onClose(); }, [pin, busy, onPin, onClose]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (/^\d$/.test(e.key)) setPin((p) => (p + e.key).slice(0, 10)); else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1)); else if (e.key === 'Enter') void go(); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [go]);
  return (
    <Sheet title={title} onClose={onClose}>
      <p className={err ? 'err' : 'dim'} style={{ textAlign: 'center' }} role="status">{err || t('Gib deine persönliche PIN ein')}</p>
      <div className="dots" aria-label={t('{0} Ziffern', pin.length)}>{Array.from({ length: Math.max(4, pin.length) }, (_, i) => <i key={i} className={i < pin.length ? '' : 'off'} />)}</div>
      <div className="pinpad">
        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => <button key={n} onClick={() => { setErr(''); setPin((p) => (p + n).slice(0, 10)); }}>{n}</button>)}
        <button className="plain" aria-label={t('Letzte Ziffer löschen')} onClick={() => setPin((p) => p.slice(0, -1))}><Delete /></button>
        <button onClick={() => { setErr(''); setPin((p) => (p + '0').slice(0, 10)); }}>0</button>
        <button className="plain" style={{ fontSize: 17, fontWeight: 600, color: 'var(--accent)' }} disabled={pin.length < 4 || busy} onClick={() => void go()}>OK</button>
      </div>
    </Sheet>
  );
}

export const Field = ({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) => <label className="field"><span>{label}</span>{children}{hint && <span className="faint">{hint}</span>}</label>;
export const Avatar = ({ user, size = 38 }: { user: Pick<NidoUser, 'name' | 'color'>; size?: number }) => <span className="avatar" style={{ background: user.color, width: size, height: size }} aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</span>;
export const Empty = ({ icon, title, text, children }: { icon: ReactNode; title: string; text: string; children?: ReactNode }) => <div className="empty">{icon}<h2>{title}</h2><p>{text}</p>{children}</div>;
export const Spinner = () => <div className="spinner" role="status" aria-label={t('Lädt')} />;

export function Button({ busyText, onClick, children, className = '', ...rest }: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & { busyText?: string; onClick?: () => unknown }) {
  const [busy, setBusy] = useState(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  return <button type="button" {...rest} className={`btn ${className}`} disabled={rest.disabled || busy} aria-busy={busy} onClick={async () => { setBusy(true); try { await onClick?.(); } finally { if (alive.current) setBusy(false); } }}>{busy && busyText ? busyText : children}</button>;
}

const APPS = [
  { path: '/control/', name: t('Steuerung'), icon: Smartphone, roles: 'amg' }, { path: '/', name: t('Dashboard'), icon: MonitorSmartphone, roles: 'amg' }, { path: '/photos/', name: t('Photos'), icon: Images, roles: 'am' },
  { path: '/files/', name: t('Files'), icon: FolderOpen, roles: 'am' }, { path: '/media/', name: t('Media'), icon: Film, roles: 'am' }, { path: '/admin/', name: t('Verwaltung'), icon: Settings2, roles: 'a' }
];
/** Nido Home und Nido Speicher laufen auch einzeln. Gezeigt wird nur, was es hier gibt. */
const runs = (path: string, s: Snapshot | null) => !s || ((path === '/admin/' || s.web.includes(path)) && (path === '/' || path === '/control/' ? s.modules.includes('home') : ['/photos/', '/files/', '/media/'].includes(path) ? s.services.includes('photos') : true));
export function AppSwitch() {
  const [open, setOpen] = useState(false), { snap } = useNido(), r = snap?.me.role[0] || 'g';
  return <>
    <button className="icon-btn" aria-label={t('Andere Nido Apps')} onClick={() => setOpen(true)}><LayoutGrid size={20} /></button>
    {open && <Sheet title={t('Nido')} onClose={() => setOpen(false)}>
      <nav className="apps">{APPS.filter((a) => a.roles.includes(r) && runs(a.path, snap)).map((a) => <a key={a.path} href={(nido.sameOrigin ? '' : nido.base) + a.path} aria-current={location.pathname.startsWith(a.path) && a.path !== '/' ? 'page' : undefined}><a.icon size={28} strokeWidth={1.6} />{a.name}</a>)}</nav>
      {snap && <div className="row" style={{ marginTop: 20 }}><Avatar user={snap.me} /><div className="grow"><h3 className="clip">{snap.me.name}</h3><p className="small dim clip">{snap.settings.homeName}</p></div><Button className="small" onClick={signOut}>{t('Abmelden')}</Button></div>}
    </Sheet>}
  </>;
}
export const TopBar = ({ title, children }: { title: ReactNode; children?: ReactNode }) => <header className="topbar"><h1 className="clip">{title}</h1>{children}<AppSwitch /></header>;

// ---- Anmelden ----
function Login() {
  const { info, note } = useNido(), [name, setName] = useState(''), [pw, setPw] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [code, setCode] = useState<string | null>(null);
  const go = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); setErr(''); try { await signIn(() => (code !== null ? nido.claim(code) : nido.login(name, pw))); } catch (x) { setErr((x as Error).message); } setBusy(false); };
  return (
    <main className="center"><form className="stack" style={{ width: '100%', maxWidth: 380, animation: 'up .6s var(--ease)' }} onSubmit={go}>
      <Logo /><h1>{info?.homeName || t('Nido')}</h1><p className="dim">{note || (code !== null ? t('Gib den Code ein, der auf dem anderen Gerät steht.') : t('Schön, dass du da bist. Melde dich an.'))}</p>
      {code !== null ? <Field label="Kopplungs-Code"><input className="input num" style={{ letterSpacing: '.2em', textTransform: 'uppercase' }} autoFocus autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} /></Field> : <>
        <Field label={t('Name')}><input className="input" autoFocus autoComplete="username" autoCapitalize="words" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('Passwort')}><input className="input" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field></>}
      {err && <p className="err" role="alert">{err}</p>}
      <button className="btn primary wide" disabled={busy || (code !== null ? code.length < 8 : !name || !pw)}>{busy ? t('Einen Moment …') : t('Anmelden')}</button>
      <button type="button" className="btn wide" onClick={() => { setErr(''); setCode(code === null ? '' : null); }}>{code === null ? t('Mit Code koppeln') : t('Mit Passwort anmelden')}</button>
    </form></main>
  );
}
function PickServer() {
  const [a, setA] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(true), [found, setFound] = useState<string[]>([]);
  const search = async () => { setBusy(true); setErr(''); const f = await findServer(); setFound(f); if (!f.length) setErr(t('Kein Nido Server gefunden. Gib die Adresse von Hand ein.')); setBusy(false); };
  useEffect(() => { void search(); }, []);
  const use = async (x: string) => { setErr(''); try { await pickServer(x); } catch (e) { setErr((e as Error).message); } };
  return (
    <main className="center"><form className="stack" style={{ width: '100%', maxWidth: 380 }} onSubmit={(e) => { e.preventDefault(); void use(a); }}>
      <Logo /><h1>{t('Dein Zuhause finden')}</h1>
      {busy ? <div className="row"><Spinner /><p className="dim">{t('Ich suche im WLAN nach deinem Nido Server …')}</p></div> : found.map((f) => <button type="button" key={f} className="btn primary wide" onClick={() => void use(f)}>{f.replace('http://', '')}</button>)}
      <Field label={t('Adresse')}><input className="input" inputMode="url" placeholder="nido.local" value={a} onChange={(e) => setA(e.target.value)} /></Field>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="row"><button className="btn grow" disabled={!a}>{t('Verbinden')}</button>{!busy && <button type="button" className="btn grow" onClick={() => void search()}>{t('Nochmal suchen')}</button>}</div>
    </form></main>
  );
}

/** Rahmen jeder App: Anmeldung, Verbindung, Hinweise. `need` blendet Bereiche ohne Recht aus. */
export function Gate({ children, setup, need = 'guest' }: { children: ReactNode; setup?: ReactNode; need?: 'guest' | 'member' | 'admin' }) {
  const { status, snap, online, toasts } = useNido();
  useEffect(() => { void boot(); }, []);
  let body: ReactNode;
  if (status === 'loading') body = <main className="center"><Spinner /></main>;
  else if (status === 'offline') body = <main className="center"><Empty icon={<House size={40} />} title={t('Nido Server nicht erreichbar')} text={t('Ist der Server an und bist du im WLAN? Ich versuche es weiter.')}><Spinner /></Empty></main>;
  else if (status === 'server') body = <PickServer />;
  else if (status === 'setup') { if (setup) body = setup; else { location.href = '/admin/'; body = null; } }
  else if (status === 'login' || !snap) body = <Login />;
  else if ((need === 'admin' && snap.me.role !== 'admin') || (need === 'member' && !['admin', 'member'].includes(snap.me.role))) body = <main className="page"><TopBar title={t('Nido')} /><Empty icon={<House size={40} />} title={t('Hier hast du keinen Zugriff')} text={t('Frag die Person, die Nido bei euch verwaltet.')} /></main>;
  else body = <>{children}{!online && <div className="offline glass" role="status"><i className="spinner" />{t('Verbinde neu …')}</div>}</>;
  return <>{body}<div className="toasts" role="status">{toasts.map((it) => <div key={it.id} className={`toast glass${it.bad ? ' bad' : ''}`}>{it.text}</div>)}</div></>;
}

export function mount(app: ReactNode) {
  const h = new Date().getHours(), s = document.documentElement.style;
  // Der Hintergrund folgt der Tageszeit
  if (h >= 8 && h < 17) { s.setProperty('--sky-a', 'rgba(120,176,230,.26)'); s.setProperty('--sky-b', 'rgba(255,190,120,.16)'); }
  else if (h >= 22 || h < 5) { s.setProperty('--sky-a', 'rgba(84,78,170,.26)'); s.setProperty('--sky-b', 'rgba(255,140,90,.1)'); }
  markApp(); applyTheme();
  createRoot(document.getElementById('root')!).render(app);
}

export const size = (n: number) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1000 && i < 4) { n /= 1000; i++; } return `${n.toLocaleString(locale, { maximumFractionDigits: i > 1 && n < 100 ? 1 : 0 })} ${u[i]}`; };
export const when = (it: number) => { const d = (Date.now() - it) / 1000; if (d < 60) return t('gerade eben'); if (d < 3600) return t('vor {0} Min.', Math.floor(d / 60)); if (new Date(it).toDateString() === new Date().toDateString()) return `heute, ${new Date(it).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}`; return new Date(it).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };

/** Daten vom Server laden und neu laden, wenn sich etwas ändert */
export function useFetch<T>(path: string | null, reload?: string[]): { data: T | null; error: string; refresh: () => void } {
  const [s, setS] = useState<{ path: string | null; data: T | null; error: string }>({ path: null, data: null, error: '' }), [n, setN] = useState(0), refresh = useCallback(() => setN((x) => x + 1), []);
  useEffect(() => { if (!path) return; let on = true; nido.get<T>(path).then((data) => on && setS({ path, data, error: '' }), (e: Error) => on && setS((p) => ({ path, data: p.path === path ? p.data : null, error: e.message }))); return () => { on = false; }; }, [path, n]);
  const key = reload?.join();
  useEffect(() => (key ? nido.on((ev) => { if (ev.type === 'changed' && key.split(',').includes(ev.what)) refresh(); }) : undefined), [key, refresh]);
  return { data: s.path === path ? s.data : null, error: s.error, refresh };
}
