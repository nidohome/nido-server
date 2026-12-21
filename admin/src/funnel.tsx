import { t } from '@nido/ui';
import { useEffect, useState } from 'react';
import { ExternalLink, Globe } from 'lucide-react';
import type { FunnelState } from '@nido/shared';
import { Confirm, Spinner, Toggle, attempt, nido, useFetch } from '@nido/ui';

/** Foto-Links auch außerhalb des WLANs, über Tailscale Funnel */
export function FunnelCard() {
  const { data: d, error, refresh } = useFetch<FunnelState>('/api/funnel'), [ask, setAsk] = useState(false), waiting = d && d.state !== 'off' && d.state !== 'online';
  useEffect(() => { if (!waiting) return; const it = setInterval(refresh, 2000); return () => clearInterval(it); }, [waiting, refresh]);
  if (!d) return error ? <p className="err">{error}</p> : null;
  const set = (on: boolean) => attempt(async () => { await nido.patch('/api/funnel', { on }); refresh(); });
  return <section className="stack"><div className="sec"><h2>{t('Foto-Links von überall')}</h2></div>
    <div className="head" style={{ margin: 0 }}><p className="dim">{t('Wer einen Foto-Link von dir hat, kann ihn dann auch außerhalb deines WLANs öffnen, ohne App und ohne Konto. Öffentlich ist nur die Seite mit den geteilten Fotos, nicht dein Nido.')}</p><Toggle on={d.state !== 'off'} label={t('Foto-Links von überall')} onChange={(on) => (on ? setAsk(true) : void set(false))} /></div>
    {d.state === 'off' && !d.name && <p className="small dim">{t('Dafür muss unten Tailscale verbunden sein.')}</p>}
    {d.state === 'starting' && <div className="card row"><Spinner /><p>{t('Der Zugang wird aufgebaut …')}</p></div>}
    {d.state === 'error' && <p className="card err">{d.error}</p>}
    {d.state === 'approve' && <div className="card stack"><p>{t('Tailscale will einmal deine Zustimmung. Öffne die Seite, melde dich an und erlaube „Funnel“ und HTTPS. Danach geht es hier von selbst weiter.')}</p><a className="btn primary" href={d.authUrl} target="_blank" rel="noreferrer"><ExternalLink size={17} />{t('Bei Tailscale erlauben')}</a></div>}
    {d.state === 'online' && <div className="card stack"><div className="row"><Globe size={21} style={{ color: 'var(--accent)' }} /><div className="grow"><h3>{t('Foto-Links gehen von überall')}</h3><p className="small dim num" style={{ wordBreak: 'break-all' }}>{d.url}</p></div></div>
      <p className="small dim">{t('Beim ersten Mal kann es etwa 10 Minuten dauern, bis die Adresse überall bekannt ist. Große Videos laden langsamer als zu Hause, weil Tailscale das Tempo begrenzt.')}</p></div>}
    {ask && <Confirm title={t('Foto-Links öffentlich machen?')} text={t('Alle Links, die du schon erstellt hast, gehen dann ebenfalls von überall. Der Gerätename {0}steht danach dauerhaft in einem öffentlichen Verzeichnis für Zertifikate. Stört dich der Name, ändere ihn vorher bei Tailscale.', d.name ? `„${d.name}“ ` : '')} yes={t('Einschalten')} onClose={() => setAsk(false)} onYes={() => void set(true)} />}</section>;
}
