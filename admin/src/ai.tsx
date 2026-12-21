import { useState } from 'react';
import { BrainCircuit, Check, Cpu, Send, Trash2 } from 'lucide-react';
import type { AiAnswer } from '@nido/shared';
import { Button, Confirm, attempt, nido, size, t, tr, useFetch, useNido } from '@nido/ui';
import { describe } from './automations';

type Machine = { ram: number; cores: number; apple: boolean; score: number; suggest: string; platform: boolean };
type Engine = { state: 'off' | 'downloading' | 'starting' | 'ready' | 'error'; model: string; progress: number; error: string; engine: string; installed: string[] };
type Model = { id: string; name: string; size: number; ram: number; note: string };
type Device = { id: string; name: string; online: boolean; machine?: Machine; engine?: Engine; error?: string };
type AiState = { machine: Machine; engine: Engine; models: Model[]; target: string; devices: Device[] };

const STATE: Record<Engine['state'], string> = { off: t('Aus'), downloading: t('Lädt herunter'), starting: t('Startet'), ready: t('Bereit'), error: t('Fehler') };
const hw = (m?: Machine) => (m ? `${m.ram} GB · ${m.apple ? t('Apple-Chip') : t('{0} Kerne', m.cores)}` : '');

/** Fragen an Nido AI, mit Ablauf zum Bestätigen */
export function AskBox() {
  const s = useNido().snap!, [text, setText] = useState(''), [busy, setBusy] = useState(false), [a, setA] = useState<AiAnswer | null>(null);
  const ask = () => { if (!text.trim()) return; setBusy(true); setA(null); void attempt(async () => setA(await nido.post<AiAnswer>('/api/ai/ask', { text }))).finally(() => setBusy(false)); };
  return <section className="card stack">
    <h2>{t('Ausprobieren')}</h2>
    <form className="row" onSubmit={(e) => { e.preventDefault(); ask(); }}><input className="input grow" value={text} maxLength={500} placeholder={t('Zum Beispiel: Mach es im Wohnzimmer gemütlich')} onChange={(e) => setText(e.target.value)} /><button className="btn primary" disabled={busy || !text.trim()} aria-label={t('Fragen')}><Send size={17} /></button></form>
    {busy && <p className="small dim">{t('Nido denkt nach …')}</p>}
    {a && <div className="stack tight"><p>{a.text}</p>{a.done.length > 0 && <p className="small dim"><Check size={14} style={{ verticalAlign: -2 }} />{' '}{a.done.join(', ')}</p>}
      {a.draft && <div className="card stack tight" style={{ background: 'var(--card-2)' }}><h3>{a.draft.name}</h3>
        <p className="small dim">{t('Wenn')}{' '}{a.draft.triggers.map((x) => describe(s, x)).join(t(' oder '))}{a.draft.conditions.length ? `, ${t('nur wenn')} ${a.draft.conditions.map((x) => describe(s, x)).join(t(' und '))}` : ''}: {a.draft.actions.map((x) => describe(s, x)).join(', ')}</p>
        <Button className="primary" onClick={() => attempt(async () => { const { id: _id, ...rest } = a.draft!; await nido.post('/api/automations', rest); setA({ ...a, draft: undefined }); }, t('Ablauf gespeichert'))}>{t('Ablauf speichern')}</Button></div>}
    </div>}
  </section>;
}

export function AiPage() {
  const { data, refresh } = useFetch<AiState>('/api/ai', ['ai']), home = useNido().snap!.modules.includes('home'), [load, setLoad] = useState<Model | null>(null), [del, setDel] = useState<Model | null>(null);
  if (!data) return <p className="dim">{t('Lädt …')}</p>;
  const e = data.engine, self = { id: '', name: t('Dieses Gerät'), online: true, machine: data.machine, engine: e } as Device;
  const all = [self, ...data.devices], best = all.filter((d) => d.online && d.machine).sort((x, y) => y.machine!.score - x.machine!.score)[0];
  const target = (id: string) => attempt(async () => { await nido.patch('/api/ai', { target: id }); refresh(); }, t('Gespeichert'));
  const busy = e.state === 'downloading' || e.state === 'starting';
  return <div className="stack" style={{ gap: 24 }}>
    <p className="dim">{t('Ein Sprachmodell, das komplett bei dir zu Hause rechnet. Kein Konto, kein Abo, nichts geht ins Internet. Es schaltet Geräte und legt Abläufe an, wenn du es in eigenen Worten sagst.')}</p>
    <section className="stack"><div className="sec"><h2>{t('Wo rechnet Nido AI?')}</h2></div>
      <div className="card list">{all.map((d) => { const on = data.target === d.id; return <button key={d.id || 'self'} className="row plain" disabled={!d.online} onClick={() => void target(d.id)}>
        <Cpu size={20} style={{ color: on ? 'var(--accent)' : undefined }} /><div className="grow"><h3>{d.name}{best && best.id === d.id && all.length > 1 && <span className="badge warm" style={{ marginLeft: 8 }}>{t('Am stärksten')}</span>}</h3>
          <p className="small dim">{d.online ? `${hw(d.machine)} · ${d.engine ? STATE[d.engine.state] : ''}${d.engine?.model ? ` · ${data.models.find((m) => m.id === d.engine!.model)?.name || ''}` : ''}` : t('Nicht erreichbar')}</p></div>
        {on && <span className="badge ok">{t('Gewählt')}</span>}</button>; })}
        <button className="row plain" onClick={() => void target('off')}><BrainCircuit size={20} /><div className="grow"><h3>{t('Nido AI aus')}</h3></div>{data.target === 'off' && <span className="badge ok">{t('Gewählt')}</span>}</button></div>
      <p className="small dim">{t('Weitere Geräte mit Nido, etwa ein Mac mini oder Mini-PC, koppelst du unter Speicher. Danach erscheinen sie hier und können für alle rechnen.')}</p></section>
    {data.target === '' && <section className="stack"><div className="sec"><h2>{t('Modell auf diesem Gerät')}</h2></div>
      {!data.machine.platform && <p className="card">{t('Für dieses Gerät gibt es das Rechenprogramm nicht fertig. Lass ein anderes Gerät im Zuhause rechnen.')}</p>}
      {e.state === 'error' && <p className="card err">{tr(e.error)}</p>}
      {busy && <div className="card stack tight"><p>{STATE[e.state]} …</p>{e.state === 'downloading' && <div className="bar"><i style={{ width: `${Math.round(e.progress * 100)}%` }} /></div>}</div>}
      <div className="cards">{data.models.map((m) => { const run = e.model === m.id && e.state !== 'off', have = e.installed.includes(m.id), tight = m.ram > data.machine.ram; return <article key={m.id} className="card stack tight">
        <div className="row"><h3 className="grow">{m.name}</h3>{m.id === data.machine.suggest && <span className="badge warm">{t('Passt am besten')}</span>}{run && e.state === 'ready' && <span className="badge ok">{t('Läuft')}</span>}</div>
        <p className="small dim">{t(m.note)}</p><p className="small faint">{t('{0} Download, ab {1} GB Arbeitsspeicher', size(m.size), m.ram)}{tight ? ` · ${t('knapp für dieses Gerät')}` : ''}</p>
        <div className="row wrap" style={{ gap: 8, marginTop: 'auto' }}>{run ? <Button className="small" onClick={() => attempt(async () => { await nido.del('/api/ai/engine'); refresh(); }, t('Angehalten'))}>{t('Anhalten')}</Button>
          : <Button className="small primary" disabled={busy || !data.machine.platform} onClick={() => (have ? attempt(async () => { await nido.post('/api/ai/engine', { model: m.id }); refresh(); }) : setLoad(m))}>{have ? t('Starten') : t('Laden und starten')}</Button>}
          {have && !run && <Button className="small danger" aria-label={t('Löschen')} onClick={() => setDel(m)}><Trash2 size={15} /></Button>}</div></article>; })}</div></section>}
    {data.target && data.target !== 'off' && <p className="card">{t('Nido AI rechnet auf „{0}“. Das Modell richtest du in der Verwaltung dieses Geräts ein, unter Nido AI.', data.devices.find((d) => d.id === data.target)?.name || '')}</p>}
    {home && data.target !== 'off' && <AskBox />}
    {load && <Confirm title={t('{0} laden?', load.name)} text={t('Nido lädt einmal das Rechenprogramm llama.cpp von GitHub (etwa 25 MB) und das Modell von Hugging Face ({0}). Beides wird auf Prüfsummen geprüft. Danach läuft alles ohne Internet.', size(load.size))} yes={t('Laden')} onClose={() => setLoad(null)} onYes={() => void attempt(async () => { await nido.post('/api/ai/engine', { model: load.id }); refresh(); })} />}
    {del && <Confirm title={t('{0} löschen?', del.name)} text={t('Das gibt {0} Platz frei. Du kannst das Modell später wieder laden.', size(del.size))} yes={t('Löschen')} onClose={() => setDel(null)} onYes={() => void attempt(async () => { await nido.del(`/api/ai/models/${del.id}`); refresh(); }, t('Gelöscht'))} />}
  </div>;
}
