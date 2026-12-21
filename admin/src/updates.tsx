import { useState } from 'react';
import { CloudDownload, RefreshCw } from 'lucide-react';
import type { UpdateState } from '@nido/shared';
import { Button, Confirm, Toggle, attempt, nido, useFetch, when } from '@nido/ui';

const HOW: Record<UpdateState['how'], string> = { docker: 'Docker mit Update-Helfer', git: 'aus dem Quellcode', manual: 'von Hand installiert' };
/** Karte „Updates“ in den Einstellungen */
export function UpdateCard() {
  const { data, refresh } = useFetch<UpdateState>('/api/update', ['update']), [ask, setAsk] = useState(false);
  if (!data) return null;
  const u = data, c = u.config, set = (p: Partial<UpdateState['config']>) => attempt(async () => { await nido.patch('/api/update', p); refresh(); }, 'Gespeichert');
  return <section className="card stack" style={{ marginTop: 0 }}>
    <div className="row"><CloudDownload size={20} style={{ color: 'var(--accent)' }} /><h2 className="grow">Updates</h2>{u.available ? <span className="badge warm">Neu: {u.latest!.version}</span> : u.latest ? <span className="badge ok">Aktuell</span> : null}</div>
    <p className="small dim">Nido {u.current}, {HOW[u.how]}.{u.checkedAt ? ` Zuletzt geprüft ${when(u.checkedAt)}.` : ''}{u.error ? ` ${u.error}.` : ''}</p>
    {u.job && <><div className="bar"><i style={{ width: '60%' }} /></div><p className="small">Update auf {u.job.to}: {u.job.step} … Nido startet danach neu und ist in ein bis zwei Minuten wieder da.</p></>}
    {u.available && !u.job && <div className="stack tight">
      <h3>{u.latest!.name}</h3>
      {u.latest!.notes && <details><summary className="small dim">Was ist neu?</summary><pre style={{ marginTop: 8, maxHeight: 260, overflow: 'auto' }}>{u.latest!.notes}</pre></details>}
      {u.canInstall ? <Button className="primary" onClick={() => setAsk(true)}>Jetzt installieren</Button> : <p className="small">{u.reason}</p>}
    </div>}
    <div className="row wrap" style={{ gap: 8 }}><Button className="small" busyText="Prüfe …" onClick={() => attempt(async () => { await nido.post('/api/update/check', {}); refresh(); })}><RefreshCw size={15} />Jetzt prüfen</Button>{u.latest?.url && <a className="btn small" href={u.latest.url} target="_blank" rel="noreferrer">Auf GitHub ansehen</a>}</div>
    <div className="row"><div className="grow"><h3>Von selbst nach Updates schauen</h3><p className="small dim">Zweimal am Tag fragt Nido bei GitHub, ob es eine neue Version gibt. Sonst nichts.</p></div><Toggle on={c.check} label="Nach Updates schauen" onChange={(check) => void set({ check })} /></div>
    <div className="row"><div className="grow"><h3>Nachts von selbst installieren</h3><p className="small dim">Um {c.hour} Uhr, vorher mit Sicherung. {u.canInstall ? '' : 'Geht bei dieser Installation nicht.'}</p></div>{c.auto && <select className="input short" value={c.hour} onChange={(e) => void set({ hour: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{h} Uhr</option>)}</select>}<Toggle on={c.auto} label="Automatisch installieren" disabled={!c.check || !u.canInstall} onChange={(auto) => void set({ auto })} /></div>
    {ask && <Confirm title={`Auf Nido ${u.latest?.version} aktualisieren?`} text="Nido legt zuerst eine Sicherung an und startet dann neu. Geräte, Fotos und Einstellungen bleiben. In ein bis zwei Minuten ist Nido wieder da." yes="Installieren" onClose={() => setAsk(false)} onYes={() => void attempt(async () => { await nido.post('/api/update/install', {}); refresh(); }, 'Update läuft')} />}
  </section>;
}
