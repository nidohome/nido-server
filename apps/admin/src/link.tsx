import { useState } from 'react';
import { HardDrive, House, Link2, Unlink } from 'lucide-react';
import { Button, Confirm, Field, Sheet, attempt, nido, useNido } from '@nido/ui';

/** Verbindet Nido Home mit Nido Speicher. Beide laufen auch allein. */
export function LinkPage() {
  const snap = useNido().snap!, home = snap.modules.includes('home'), storage = snap.modules.includes('storage'), l = snap.link;
  const [f, setF] = useState({ address: '', code: '' }), [code, setCode] = useState<{ code: string; addresses: string[] } | null>(null), [off, setOff] = useState(false);
  if (home && storage && !l) return <div className="card stack"><h2>Hier läuft schon alles zusammen</h2><p className="dim">Geräte, Fotos, Dateien und Medien liegen auf diesem einen Server. Du musst nichts verknüpfen. Ein zweites Nido Home kannst du trotzdem anbinden, zum Beispiel für die Ferienwohnung.</p><Button onClick={() => attempt(async () => setCode(await nido.post('/api/link/code')))}>Code erzeugen</Button>{code && <CodeSheet c={code} onClose={() => setCode(null)} />}</div>;
  if (l) return <div className="stack"><div className="card row">{l.role === 'home' ? <HardDrive size={26} style={{ color: 'var(--accent)' }} /> : <House size={26} style={{ color: 'var(--accent)' }} />}<div className="grow"><h2 className="clip">{l.name}</h2><p className="small dim clip">{l.address || 'Nido Home'}</p></div><span className={`badge ${l.online ? 'warm' : 'bad'}`}>{l.online ? 'verbunden' : 'nicht erreichbar'}</span></div>
    <p className="dim">{l.role === 'home' ? 'Photos, Files und Media erreichst du jetzt direkt hier. Die Dateien selbst bleiben auf Nido Speicher.' : 'Wer in Nido Home angemeldet ist, kommt ohne zweites Passwort an seine Fotos und Dateien.'}{!l.online && ' Geräte und Abläufe laufen normal weiter.'}</p>
    <button className="btn danger" style={{ alignSelf: 'start' }} onClick={() => setOff(true)}><Unlink size={17} />Trennen</button>
    {off && <Confirm title="Verknüpfung trennen?" text="Beide laufen danach einzeln weiter. Es wird nichts gelöscht, und du kannst sie jederzeit wieder verbinden." yes="Trennen" onClose={() => setOff(false)} onYes={() => void attempt(() => nido.del('/api/link'), 'Getrennt')} />}</div>;
  if (storage) return <div className="card stack"><h2>Mit Nido Home verknüpfen</h2><p className="dim">Dann erscheinen Photos, Files und Media auch dort, und alle melden sich nur noch einmal an. Erzeuge hier einen Code und gib ihn in der Verwaltung von Nido Home ein.</p><Button className="primary" onClick={() => attempt(async () => setCode(await nido.post('/api/link/code')))}><Link2 size={18} />Code erzeugen</Button>{code && <CodeSheet c={code} onClose={() => setCode(null)} />}</div>;
  return <form className="card stack" onSubmit={(e) => { e.preventDefault(); void attempt(() => nido.post('/api/link', f), 'Verknüpft'); }}><h2>Nido Speicher verknüpfen</h2><p className="dim">Für Fotos, Dateien und Filme läuft Nido Speicher auf deinem NAS oder einem anderen PC. Öffne dort die Verwaltung, dann „Verknüpfen“, und erzeuge einen Code.</p>
    <Field label="Adresse von Nido Speicher" hint="Steht dort neben dem Code"><input className="input num" placeholder="192.168.178.20:8090" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
    <Field label="Code"><input className="input num" style={{ letterSpacing: '.18em', textTransform: 'uppercase' }} autoComplete="off" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
    <p className="small dim">Gleiche Namen gelten als dieselbe Person: Gibt es in beiden eine „Anna“, gehören ihr danach die Fotos von dort.</p>
    <button className="btn primary wide" disabled={!f.address.trim() || f.code.replace(/[^a-z0-9]/gi, '').length < 10}>Verknüpfen</button></form>;
}
function CodeSheet({ c, onClose }: { c: { code: string; addresses: string[] }; onClose: () => void }) {
  // Im Docker-Container kennt der Server nur seine innere Adresse. Die im Browser funktioniert dagegen sicher.
  const here = /^(localhost|127\.|\[)/.test(location.host) ? c.addresses : [location.protocol === 'https:' ? location.origin : location.host];
  return <Sheet title="Code für Nido Home" onClose={onClose}><div className="stack" style={{ textAlign: 'center' }}><p className="num" style={{ fontSize: 30, letterSpacing: '.16em', fontWeight: 600 }}>{c.code}</p><p className="dim">Adresse: <b className="num">{here.join(' oder ')}</b></p><p className="small dim">Der Code gilt zehn Minuten und nur einmal.</p></div></Sheet>;
}
