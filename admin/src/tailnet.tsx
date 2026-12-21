import { t, locale } from '@nido/ui';
import { useEffect } from 'react';
import { ExternalLink, Globe } from 'lucide-react';
import type { TailnetState } from '@nido/shared';
import { Button, Spinner, Toggle, attempt, nido, useFetch } from '@nido/ui';

/** Von unterwegs ohne Portfreigabe, über Tailscale */
export function TailnetCard() {
  const { data: d, error, refresh } = useFetch<TailnetState>('/api/tailnet'), waiting = d && !['off', 'online'].includes(d.state);
  useEffect(() => { if (!waiting) return; const it = setInterval(refresh, 2000); return () => clearInterval(it); }, [waiting, refresh]);
  if (!d) return error ? <p className="err">{error}</p> : null;
  const set = (on: boolean) => attempt(async () => { await nido.patch('/api/tailnet', { on }); refresh(); });
  const url = `http://${d.ip}:${d.port}`;
  return <section className="stack"><div className="head" style={{ margin: 0 }}><p className="dim">{t('Wenn Nido Connect an deinem Anschluss nicht geht: keine Portfreigabe, dafür eine zweite App und ein Konto bei Tailscale. Für den eigenen Haushalt reicht das kostenlose.')}</p>{!d.extern && (d.supported || d.state !== 'off') && <Toggle on={d.state !== 'off'} label={t('Tailscale')} onChange={(on) => void set(on)} />}</div>
    {d.state === 'off' && <div className="card stack">{d.supported ? <p>{t('Schalte es ein, dann führt Nido dich durch die Anmeldung.')}</p> : <><p>{t('Auf diesem Gerät kann Nido Tailscale nicht selbst starten. Installiere es von')}{' '}<b>tailscale.com/download</b>{' '}{t('und melde dich an. Nido erkennt es dann von allein.')}</p><Button onClick={refresh}>{t('Noch einmal nachsehen')}</Button></>}
      <p className="small dim">{t('Tailscale ist ein anderer Anbieter. Deine Fotos und Daten gehen verschlüsselt von Gerät zu Gerät, mitlesen kann er nicht. Er sieht aber, welche Geräte du verbindest und wann.')}</p></div>}
    {d.state === 'starting' && <div className="card row"><Spinner /><p>{t('Tailscale startet …')}</p></div>}
    {d.state === 'error' && <p className="card err">{d.error}</p>}
    {d.state === 'approve' && <p className="card">{t('Fast fertig: Gib den Server auf login.tailscale.com unter „Machines“ noch frei.')}</p>}
    {d.state === 'login' && <div className="card stack"><h2>{t('1. Server anmelden')}</h2><p>{t('Öffne den Link oder scanne den Code und melde dich bei Tailscale an, zum Beispiel mit deinem Apple- oder Google-Konto.')}</p><a className="btn primary" href={d.authUrl} target="_blank" rel="noreferrer"><ExternalLink size={17} />{t('Bei Tailscale anmelden')}</a><div className="qr" dangerouslySetInnerHTML={{ __html: d.qr }} /></div>}
    {d.state === 'online' && <div className="card stack"><div className="row"><Globe size={21} style={{ color: 'var(--accent)' }} /><div className="grow"><h3>{t('Server ist von unterwegs erreichbar')}</h3><p className="small dim num" style={{ wordBreak: 'break-all' }}>{d.extern ? t('Über das Tailscale, das auf diesem Gerät läuft') : d.name}</p></div></div>
      <h2>{t('Handy verbinden')}</h2><ol className="steps"><li>{t('Installiere die App „Tailscale“ und melde dich mit demselben Konto an.')}</li><li>{t('Öffne einmal Nido Photos, solange du zu Hause bist. Die App merkt sich den Weg und wechselt danach von selbst.')}</li><li>{t('Im Browser geht unterwegs')}{' '}<a href={url} className="num">{url}</a></li></ol>
      <p className="small dim">{t('Andere aus der Familie brauchen Zugang zu deinem Tailscale-Netz: auf login.tailscale.com unter „Users“ einladen oder nur diesen Server teilen.')}{d.expiresAt ? t(' Die Anmeldung des Servers gilt bis {0}. Dauerhaft geht es mit „Disable key expiry“ bei diesem Server.', new Date(d.expiresAt).toLocaleDateString(locale)) : ''}</p>
      {!d.extern && <Button className="small" onClick={() => attempt(async () => { await nido.post('/api/tailnet/logout', {}); refresh(); }, t('Abgemeldet'))}>{t('Server abmelden')}</Button>}</div>}</section>;
}
