import { useState } from 'react';
import { ArrowLeft, MapPin, Search } from 'lucide-react';
import type { DiscoveredDevice, NidoDevice } from '@nido/shared';
import { Button, Field, Logo, Spinner, attempt, boot, nido, useNido } from '@nido/ui';

type Place = { name: string; admin1?: string; country?: string; latitude: number; longitude: number };
export async function findPlace(q: string): Promise<Place[]> {
  const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=5&language=de&name=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(6000) });
  return ((await r.json()) as { results?: Place[] }).results || [];
}
export function PlacePicker({ value, onPick }: { value: string; onPick: (p: { city: string; lat: number; lon: number }) => void }) {
  const [q, setQ] = useState(value), [list, setList] = useState<Place[] | null>(null);
  const go = () => attempt(async () => { const l = await findPlace(q).catch(() => { throw new Error('Die Ortssuche braucht gerade Internet'); }); setList(l); });
  return <div className="stack tight"><Field label="Ort" hint="Für Wetter und Sonnenuntergang. Die Suche fragt einmal den Wetterdienst Open-Meteo."><div className="row"><input className="input grow" value={q} placeholder="Berlin" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void go(); } }} /><Button aria-label="Ort suchen" disabled={q.trim().length < 2} onClick={go}><Search size={18} /></Button></div></Field>
    {list && (list.length ? list.map((p) => <button type="button" key={`${p.latitude},${p.longitude}`} className="pick" onClick={() => { setQ(p.name); setList(null); onPick({ city: p.name, lat: p.latitude, lon: p.longitude }); }}><MapPin size={16} />{[p.name, p.admin1, p.country].filter(Boolean).join(', ')}</button>) : <p className="small dim">Diesen Ort kennt der Wetterdienst nicht.</p>)}</div>;
}

/** Einrichtung in drei kurzen Schritten, ganz ohne Terminal */
export function Setup({ onDone }: { onDone: () => void }) {
  // Nido Speicher allein kennt weder Wetter noch Türen, also auch keinen Ort und keine PIN
  const home = useNido().info?.modules.includes('home') ?? true;
  const [step, setStep] = useState(0), [f, setF] = useState({ homeName: '', name: '', password: '', password2: '', pin: '' }), [place, setPlace] = useState<{ city: string; lat: number; lon: number } | null>(null), [err, setErr] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: k === 'pin' ? e.target.value.replace(/\D/g, '').slice(0, 10) : e.target.value });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr('');
    if (step === 0) { setStep(1); return; }
    if (step === 1) { if (f.password !== f.password2) { setErr('Die beiden Passwörter sind verschieden'); return; } if (home) { setStep(2); return; } }
    try { onDone(); await nido.setup({ homeName: f.homeName, name: f.name, password: f.password, pin: f.pin || undefined, ...(place || {}) }); await boot(); } catch (x) { setErr((x as Error).message); }
  };
  return <main className="center"><form className="stack setup" onSubmit={submit} key={step}>
    {step ? <button type="button" className="icon-btn" aria-label="Zurück" onClick={() => setStep(step - 1)}><ArrowLeft size={20} /></button> : <Logo />}
    {step === 0 && <><h1>{home ? 'Willkommen bei Nido' : 'Willkommen bei Nido Speicher'}</h1><p className="dim">{home ? 'Dein Zuhause, auf deinem eigenen Server. Wie soll es heißen?' : 'Fotos, Dateien und Filme auf deinem eigenen Gerät. Wie soll dieser Speicher heißen?'}</p><Field label={home ? 'Name des Zuhauses' : 'Name des Speichers'}><input className="input" autoFocus required maxLength={60} placeholder={home ? 'Zuhause' : 'Speicher'} value={f.homeName} onChange={set('homeName')} /></Field>{home && <PlacePicker value="" onPick={setPlace} />}</>}
    {step === 1 && <><h1>Wer bist du?</h1><p className="dim">Du verwaltest Nido. Andere lädst du später mit einem QR-Code ein.</p><Field label="Dein Name"><input className="input" autoFocus required maxLength={40} autoComplete="username" value={f.name} onChange={set('name')} /></Field><Field label="Passwort" hint="Mindestens 8 Zeichen"><input className="input" type="password" required minLength={8} autoComplete="new-password" value={f.password} onChange={set('password')} /></Field><Field label="Passwort wiederholen"><input className="input" type="password" required autoComplete="new-password" value={f.password2} onChange={set('password2')} /></Field></>}
    {step === 2 && <><h1>Deine PIN</h1><p className="dim">Mit ihr öffnest du Türen und verlässt den Wand-Modus am Tablet. Du kannst sie auch später festlegen.</p><Field label="PIN" hint="4 bis 10 Ziffern, keine einfache Reihe"><input className="input num" autoFocus type="password" inputMode="numeric" autoComplete="off" value={f.pin} onChange={set('pin')} /></Field></>}
    {err && <p className="err" role="alert">{err}</p>}
    <button className="btn primary wide" disabled={step === 2 && f.pin.length > 0 && f.pin.length < 4}>{step < (home ? 2 : 1) ? 'Weiter' : !home ? 'Speicher starten' : f.pin ? 'Nido starten' : 'Ohne PIN starten'}</button>
    <p className="small faint" style={{ textAlign: 'center' }}>Schritt {step + 1} von {home ? 3 : 2}</p>
  </form></main>;
}

export type Found = DiscoveredDevice & { integration: string; added: boolean };
const TYPE: Record<string, string> = { light: 'Licht', switch: 'Schalter', plug: 'Steckdose', cover: 'Rollo', lock: 'Schloss', sensor: 'Sensor', camera: 'Kamera', climate: 'Heizung', tv: 'Fernseher', nas: 'NAS', energy: 'Zähler' };
export const typeName = (t: string) => TYPE[t] || 'Gerät';

export function Discover({ onClose }: { onClose?: () => void }) {
  const rooms = useNido().snap!.rooms, [list, setList] = useState<Found[] | null>(null), [busy, setBusy] = useState(false), [room, setRoom] = useState<Record<string, string>>({});
  const scan = async () => { setBusy(true); await attempt(async () => setList(await nido.post<Found[]>('/api/discover', {}))); setBusy(false); };
  const id = (d: Found) => `${d.integration}:${d.key}`, fresh = list?.filter((d) => !d.added) || [];
  const add = (d: Found) => attempt(async () => { await nido.post<NidoDevice>('/api/devices', { integration: d.integration, device: d, roomId: room[id(d)] || '', name: d.name }); setList((l) => l?.map((x) => (id(x) === id(d) ? { ...x, added: true } : x)) || null); }, `${d.name} hinzugefügt`);
  return <div className="stack">
    <p className="dim">Nido fragt im WLAN nach WiZ, Hue, Govee, Shelly und allen anderen eingeschalteten Erweiterungen.</p>
    {busy ? <div className="row"><Spinner /><span className="dim">Suche läuft, das dauert ein paar Sekunden …</span></div> : <button className="btn primary wide" onClick={() => void scan()}>{list ? 'Nochmal suchen' : 'Geräte suchen'}</button>}
    {list && !busy && <>{fresh.length === 0 && <p className="dim">{list.length ? 'Alle gefundenen Geräte sind schon da.' : 'Nichts gefunden. Sind die Geräte am Strom und im selben WLAN? Hue, Nuki und Matter richtest du zuerst unter Erweiterungen ein.'}</p>}
      <div className="list">{fresh.map((d) => <div key={id(d)} className="row wrap"><div className="grow" style={{ minWidth: 140 }}><h3 className="clip">{d.name}</h3><p className="small dim">{typeName(d.type)} · {d.brand}</p></div><select className="input short" aria-label={`Raum für ${d.name}`} value={room[id(d)] || ''} onChange={(e) => setRoom({ ...room, [id(d)]: e.target.value })}><option value="">Ohne Raum</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select><Button className="small" onClick={() => add(d)}>Hinzufügen</Button></div>)}</div>
      {fresh.length > 1 && <Button className="wide" busyText="Füge hinzu …" onClick={async () => { for (const d of fresh) await add(d); }}>Alle {fresh.length} hinzufügen</Button>}</>}
    {onClose && <button className="btn wide" onClick={onClose}>Fertig</button>}
  </div>;
}
