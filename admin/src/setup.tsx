import { LANGS, isLang } from '@nido/shared/i18n';
import { lang, setDeviceLang, t, tr } from '@nido/ui';
import { useState } from 'react';
import { ArrowLeft, Languages, MapPin, Search } from 'lucide-react';
import type { DiscoveredDevice, NidoDevice } from '@nido/shared';
import { Button, Field, Spinner, attempt, boot, nido, useNido } from '@nido/ui';
import { Entrance } from '@nido/ui/entrance';
import { Lights } from './intro';

type Place = { name: string; admin1?: string; country?: string; latitude: number; longitude: number };
export async function findPlace(q: string): Promise<Place[]> {
  const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=5&language=de&name=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(6000) });
  return ((await r.json()) as { results?: Place[] }).results || [];
}
export function PlacePicker({ value, onPick }: { value: string; onPick: (p: { city: string; lat: number; lon: number }) => void }) {
  const [q, setQ] = useState(value), [list, setList] = useState<Place[] | null>(null);
  const go = () => attempt(async () => { const l = await findPlace(q).catch(() => { throw new Error(t('Die Ortssuche braucht gerade Internet')); }); setList(l); });
  return <div className="stack tight"><Field label={t('Ort')} hint={t('Für Wetter und Sonnenuntergang. Die Suche fragt einmal den Wetterdienst Open-Meteo.')}><div className="row"><input className="input grow" value={q} placeholder={t('Berlin')} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void go(); } }} /><Button aria-label={t('Ort suchen')} disabled={q.trim().length < 2} onClick={go}><Search size={18} /></Button></div></Field>
    {list && (list.length ? list.map((p) => <button type="button" key={`${p.latitude},${p.longitude}`} className="pick" onClick={() => { setQ(p.name); setList(null); onPick({ city: p.name, lat: p.latitude, lon: p.longitude }); }}><MapPin size={16} />{[p.name, p.admin1, p.country].filter(Boolean).join(', ')}</button>) : <p className="small dim">{t('Diesen Ort kennt der Wetterdienst nicht.')}</p>)}</div>;
}

/** Einrichtung in drei kurzen Schritten, ganz ohne Terminal */
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); });

/** Einrichtung beim ersten Start: Auftritt, ein paar Fragen, Licht an. Mit `demo` wird nichts an den Server geschickt. */
export function Setup({ onDone, demo = false }: { onDone: () => void; demo?: boolean }) {
  // Nido Speicher allein kennt weder Wetter noch Türen, also auch keinen Ort und keine PIN
  const home = useNido().info?.modules.includes('home') ?? true, last = home ? 3 : 2;
  const [step, setStep] = useState(0), [still, setStill] = useState(calm), [phase, setPhase] = useState<'ask' | 'busy' | 'on'>('ask');
  const [f, setF] = useState({ homeName: '', name: '', password: '', password2: '', pin: '' }), [place, setPlace] = useState<{ city: string; lat: number; lon: number } | null>(null), [err, setErr] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: k === 'pin' ? e.target.value.replace(/\D/g, '').slice(0, 10) : e.target.value });
  const to = (n: number) => { setErr(''); setStill(true); setStep(n); };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr('');
    if (step === 2 && f.password !== f.password2) { setErr(t('Die beiden Passwörter sind verschieden')); return; }
    if (step < last) { to(step + 1); return; }
    setPhase('busy');
    try {
      // Kurz stehen lassen, sonst blitzt der Bildschirm nur auf
      await Promise.all([wait(calm() ? 0 : 1800), demo ? null : nido.setup({ homeName: f.homeName, name: f.name, password: f.password, pin: f.pin || undefined, ...(place || {}) })]);
      setPhase('on');
    } catch (x) { setErr(tr((x as Error).message)); setPhase('ask'); }
  };
  const finish = async () => { onDone(); if (!demo) await boot(); };
  const badge = demo && <div className="demo-note glass"><span>{t('Demo. Es wird nichts gespeichert.')}</span><button type="button" className="btn small" onClick={onDone}>{t('Beenden')}</button></div>;

  if (phase !== 'ask') return <main className="welcome end">{badge}<div className="welcome-in">
    <Lights on={phase === 'on'} />
    <div className="stack end-text" role="status" key={phase}>{phase === 'busy' ? <><h1>{t('Einen Moment')}</h1><p className="dim">{t('{0} wird eingerichtet.', f.homeName)}</p></> : <><h1>{t('Willkommen zu Hause, {0}', f.name)}</h1><p className="dim">{home ? t('{0} läuft jetzt auf deinem eigenen Server. Als Nächstes suchst du deine Geräte und lädst die anderen ein.', f.homeName) : t('{0} läuft jetzt auf deinem eigenen Gerät. Als Nächstes wählst du die Ordner für Fotos, Dateien und Filme.', f.homeName)}</p></>}</div>
    {phase === 'on' && <Button className="primary wide end-go" onClick={finish}>{demo ? t('Demo beenden') : t('Zur Verwaltung')}</Button>}
  </div></main>;

  return <main className={`welcome${step ? ' asking' : ''}`} onPointerDown={() => { if (!step) setStill(true); }}>{badge}<div className="welcome-in">
    <Entrance still={still} />
    {step === 0 ? <div className={`stack hello${still ? ' still' : ''}`}>
      <h1>{home ? t('Willkommen bei Nido') : t('Willkommen bei Nido Speicher')}</h1>
      <p className="dim">{home ? t('Dein Zuhause, auf deinem eigenen Server. In zwei Minuten ist alles eingerichtet.') : t('Fotos, Dateien und Filme auf deinem eigenen Gerät. In zwei Minuten ist alles eingerichtet.')}</p>
      <button type="button" className="btn primary wide" onClick={() => to(1)}>{t('Los geht’s')}</button>
      <label className="lang small dim"><Languages size={16} /><select aria-label={t('Sprache')} disabled={demo} value={lang} onChange={(e) => { if (isLang(e.target.value)) setDeviceLang(e.target.value); }}>{LANGS.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
    </div> : <form className="stack setup" onSubmit={submit} key={step}>
      <div className="row setup-nav"><button type="button" className="icon-btn" aria-label={t('Zurück')} onClick={() => to(step - 1)}><ArrowLeft size={20} /></button><div className="grow dashes" role="img" aria-label={`${t('Schritt {0} von', step)} ${last}`}>{Array.from({ length: last }, (_, n) => <i key={n} className={n < step ? 'on' : ''} />)}</div></div>
      {step === 1 && <><h1>{home ? t('Wie heißt dein Zuhause?') : t('Wie heißt dieser Speicher?')}</h1><Field label={home ? t('Name des Zuhauses') : t('Name des Speichers')}><input className="input" autoFocus required maxLength={60} placeholder={home ? t('Zuhause') : t('Speicher')} value={f.homeName} onChange={set('homeName')} /></Field>{home && <PlacePicker value={place?.city || ''} onPick={setPlace} />}</>}
      {step === 2 && <><h1>{t('Wer bist du?')}</h1><p className="dim">{t('Du verwaltest Nido. Andere lädst du später mit einem QR-Code ein.')}</p><Field label={t('Dein Name')}><input className="input" autoFocus required maxLength={40} autoComplete={demo ? 'off' : 'username'} value={f.name} onChange={set('name')} /></Field><Field label={t('Passwort')} hint={demo ? t('In der Demo reicht irgendetwas mit 8 Zeichen, bitte kein echtes Passwort.') : t('Mindestens 8 Zeichen')}><input className="input" type="password" required minLength={8} autoComplete={demo ? 'off' : 'new-password'} value={f.password} onChange={set('password')} /></Field><Field label={t('Passwort wiederholen')}><input className="input" type="password" required autoComplete={demo ? 'off' : 'new-password'} value={f.password2} onChange={set('password2')} /></Field></>}
      {step === 3 && <><h1>{t('Deine PIN')}</h1><p className="dim">{t('Mit ihr öffnest du Türen und verlässt den Wand-Modus am Tablet. Du kannst sie auch später festlegen.')}</p><Field label="PIN" hint={t('4 bis 10 Ziffern, keine einfache Reihe')}><input className="input num" autoFocus type="password" inputMode="numeric" autoComplete="off" value={f.pin} onChange={set('pin')} /></Field></>}
      {err && <p className="err" role="alert">{err}</p>}
      <button className="btn primary wide" disabled={step === 3 && f.pin.length > 0 && f.pin.length < 4}>{step < last ? t('Weiter') : !home ? t('Speicher starten') : f.pin ? t('Nido starten') : t('Ohne PIN starten')}</button>
    </form>}
  </div></main>;
}

export type Found = DiscoveredDevice & { integration: string; added: boolean };
const TYPE: Record<string, string> = { light: t('Licht'), switch: t('Schalter'), plug: t('Steckdose'), cover: t('Rollo'), lock: t('Schloss'), sensor: t('Sensor'), camera: t('Kamera'), climate: t('Heizung'), tv: t('Fernseher'), nas: 'NAS', energy: t('Zähler') };
export const typeName = (it: string) => TYPE[it] || t('Gerät');

export function Discover({ onClose }: { onClose?: () => void }) {
  const rooms = useNido().snap!.rooms, [list, setList] = useState<Found[] | null>(null), [busy, setBusy] = useState(false), [room, setRoom] = useState<Record<string, string>>({});
  const scan = async () => { setBusy(true); await attempt(async () => setList(await nido.post<Found[]>('/api/discover', {}))); setBusy(false); };
  const id = (d: Found) => `${d.integration}:${d.key}`, fresh = list?.filter((d) => !d.added) || [];
  const add = (d: Found) => attempt(async () => { await nido.post<NidoDevice>('/api/devices', { integration: d.integration, device: d, roomId: room[id(d)] || '', name: d.name }); setList((l) => l?.map((x) => (id(x) === id(d) ? { ...x, added: true } : x)) || null); }, t('{0} hinzugefügt', d.name));
  return <div className="stack">
    <p className="dim">{t('Nido fragt im WLAN nach WiZ, Hue, Govee, Shelly und allen anderen eingeschalteten Erweiterungen.')}</p>
    {busy ? <div className="row"><Spinner /><span className="dim">{t('Suche läuft, das dauert ein paar Sekunden …')}</span></div> : <button className="btn primary wide" onClick={() => void scan()}>{list ? t('Nochmal suchen') : t('Geräte suchen')}</button>}
    {list && !busy && <>{fresh.length === 0 && <p className="dim">{list.length ? t('Alle gefundenen Geräte sind schon da.') : t('Nichts gefunden. Sind die Geräte am Strom und im selben WLAN? Hue, Nuki und Matter richtest du zuerst unter Erweiterungen ein.')}</p>}
      <div className="list">{fresh.map((d) => <div key={id(d)} className="row wrap"><div className="grow" style={{ minWidth: 140 }}><h3 className="clip">{d.name}</h3><p className="small dim">{typeName(d.type)} · {d.brand}</p></div><select className="input short" aria-label={t('Raum für {0}', d.name)} value={room[id(d)] || ''} onChange={(e) => setRoom({ ...room, [id(d)]: e.target.value })}><option value="">{t('Ohne Raum')}</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select><Button className="small" onClick={() => add(d)}>{t('Hinzufügen')}</Button></div>)}</div>
      {fresh.length > 1 && <Button className="wide" busyText={t('Füge hinzu …')} onClick={async () => { for (const d of fresh) await add(d); }}>{t('Alle {0} hinzufügen', fresh.length)}</Button>}</>}
    {onClose && <button className="btn wide" onClick={onClose}>{t('Fertig')}</button>}
  </div>;
}
