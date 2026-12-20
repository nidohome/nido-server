import { useEffect, useState } from 'react';
import { ExternalLink, Globe } from 'lucide-react';
import type { FunnelState } from '@nido/shared';
import { Confirm, Spinner, Toggle, attempt, nido, useFetch } from '@nido/ui';

/** Foto-Links auch außerhalb des WLANs, über Tailscale Funnel */
export function FunnelCard() {
  const { data: d, error, refresh } = useFetch<FunnelState>('/api/funnel'), [ask, setAsk] = useState(false), waiting = d && d.state !== 'off' && d.state !== 'online';
  useEffect(() => { if (!waiting) return; const t = setInterval(refresh, 2000); return () => clearInterval(t); }, [waiting, refresh]);
  if (!d) return error ? <p className="err">{error}</p> : null;
  const set = (on: boolean) => attempt(async () => { await nido.patch('/api/funnel', { on }); refresh(); });
  return <section className="stack"><div className="sec"><h2>Foto-Links von überall</h2></div>
    <div className="head" style={{ margin: 0 }}><p className="dim">Wer einen Foto-Link von dir hat, kann ihn dann auch außerhalb deines WLANs öffnen, ohne App und ohne Konto. Öffentlich ist nur die Seite mit den geteilten Fotos, nicht dein Nido.</p><Toggle on={d.state !== 'off'} label="Foto-Links von überall" onChange={(on) => (on ? setAsk(true) : void set(false))} /></div>
    {d.state === 'off' && !d.name && <p className="small dim">Dafür muss unten Tailscale verbunden sein.</p>}
    {d.state === 'starting' && <div className="card row"><Spinner /><p>Der Zugang wird aufgebaut …</p></div>}
    {d.state === 'error' && <p className="card err">{d.error}</p>}
    {d.state === 'approve' && <div className="card stack"><p>Tailscale will einmal deine Zustimmung. Öffne die Seite, melde dich an und erlaube „Funnel“ und HTTPS. Danach geht es hier von selbst weiter.</p><a className="btn primary" href={d.authUrl} target="_blank" rel="noreferrer"><ExternalLink size={17} />Bei Tailscale erlauben</a></div>}
    {d.state === 'online' && <div className="card stack"><div className="row"><Globe size={21} style={{ color: 'var(--accent)' }} /><div className="grow"><h3>Foto-Links gehen von überall</h3><p className="small dim num" style={{ wordBreak: 'break-all' }}>{d.url}</p></div></div>
      <p className="small dim">Beim ersten Mal kann es etwa 10 Minuten dauern, bis die Adresse überall bekannt ist. Große Videos laden langsamer als zu Hause, weil Tailscale das Tempo begrenzt.</p></div>}
    {ask && <Confirm title="Foto-Links öffentlich machen?" text={`Alle Links, die du schon erstellt hast, gehen dann ebenfalls von überall. Der Gerätename ${d.name ? `„${d.name}“ ` : ''}steht danach dauerhaft in einem öffentlichen Verzeichnis für Zertifikate. Stört dich der Name, ändere ihn vorher bei Tailscale.`} yes="Einschalten" onClose={() => setAsk(false)} onYes={() => void set(true)} />}</section>;
}
