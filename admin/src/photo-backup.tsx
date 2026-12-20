import { useState } from 'react';
import { ShieldCheck, TriangleAlert } from 'lucide-react';
import type { PhotoBackup, PhotoBackupConfig } from '@nido/shared';
import { Button, Confirm, Field, Sheet, Toggle, attempt, nido, size, useFetch, when } from '@nido/ui';
import { FolderPick } from './folder-pick';

const DAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const KEEP: Array<[number, string]> = [[30, '30 Tage'], [90, '3 Monate'], [365, '1 Jahr'], [0, 'Für immer']];
const JOB = { copy: 'Sichert', verify: 'Prüft', restore: 'Holt zurück' };
const n = (x: number) => x.toLocaleString('de-DE');

/** Foto-Backup: freiwillig, mit eigenem Ziel und Zeitplan */
export function PhotoBackupCard() {
  const { data: d, error, refresh } = useFetch<PhotoBackup>('/api/photo-backup', ['backup']), [edit, setEdit] = useState(false), [ask, setAsk] = useState<'accept' | 'restore' | null>(null);
  if (!d) return error ? <p className="err">{error}</p> : null;
  const c = d.config, on = c.choice === 'on';
  const act = (path: string, body: object, done?: string) => attempt(async () => { await nido.post(`/api/photo-backup/${path}`, body); refresh(); }, done);
  const choose = (choice: 'on' | 'off') => attempt(async () => { await nido.patch('/api/photo-backup', { choice }); refresh(); }, choice === 'off' ? 'Foto-Backup ist aus' : 'Foto-Backup ist an');
  return <section className="stack"><div className="sec"><h2>Foto-Backup</h2>{on && <button className="btn small" disabled={Boolean(d.job)} onClick={() => setEdit(true)}>Ändern</button>}</div>
    {!on ? <div className="card stack">
      <p>Nido kann deine Fotos und Dateien zusätzlich auf eine zweite Platte oder ein anderes NAS kopieren. Das ist freiwillig.</p>
      <p className="small dim">Ein RAID fängt den Ausfall einer Platte schon ab, außer RAID 0. Gegen versehentliches Löschen, Diebstahl, Brand oder Verschlüsselungstrojaner hilft nur eine getrennte Kopie. Sichert dein NAS schon selbst, brauchst du das hier nicht.</p>
      <div className="row wrap"><Button className={c.choice ? '' : 'primary'} onClick={() => (c.path ? choose('on') : setEdit(true))}>{c.path ? 'Wieder einschalten' : 'Einrichten'}</Button>{!c.choice && <Button onClick={() => choose('off')}>Brauche ich nicht</Button>}</div></div>
      : <div className="card stack">
        <div className="row">{d.lost || !d.ready || d.damaged || d.errors.length ? <TriangleAlert size={21} style={{ color: 'var(--accent)' }} /> : <ShieldCheck size={21} style={{ color: 'var(--accent)' }} />}
          <div className="grow"><h3>{d.job ? `${JOB[d.job.kind]} … ${n(d.job.done)} von ${n(d.job.total)}` : !d.ready ? 'Ziel nicht erreichbar' : d.okAt ? `Zuletzt gesichert ${when(d.okAt)}` : d.at ? 'Noch nicht vollständig gesichert' : 'Noch nicht gesichert'}</h3>
            <p className="small dim" style={{ wordBreak: 'break-all' }}>{c.path}</p></div>
          <Toggle on label="Foto-Backup" disabled={Boolean(d.job)} onChange={() => void choose('off')} /></div>
        {d.job && d.job.total > 0 && <div className="bar"><i style={{ width: `${(d.job.done / d.job.total) * 100}%` }} /></div>}
        <p className="small dim num">{n(d.files)} {d.files === 1 ? 'Datei' : 'Dateien'}, {size(d.bytes)}{d.free ? `, ${size(d.free)} frei` : ''}. {c.every === 'manual' ? 'Nur von Hand' : c.every === 'day' ? `Täglich um ${c.hour} Uhr` : `Jeden ${DAYS[c.weekday]} um ${c.hour} Uhr`}.{d.text && !d.job ? ` ${d.text}.`.replace(/([.?!])\.$/, '$1') : ''}{d.verifiedAt ? ` Geprüft ${when(d.verifiedAt)}.` : ''}</p>
        {!d.ready && !d.job && <p className="small">Ist die Platte angesteckt oder das andere NAS an? Nido versucht es jede Stunde wieder und schreibt so lange nichts.</p>}
        {d.sameDisk && <p className="small">Das Ziel liegt auf demselben Laufwerk wie deine Fotos. Fällt es aus, ist auch das Backup weg.</p>}
        {d.lost > 0 && <div className="stack tight"><p>Am Original fehlen plötzlich {n(d.lost)} Dateien. Das Backup hat deshalb nichts entfernt. Hast du sie selbst gelöscht, übernimm das. Sonst hol sie zurück.</p><div className="row wrap"><Button onClick={() => setAsk('restore')}>Fehlendes zurückholen</Button><Button onClick={() => setAsk('accept')}>Ich habe sie gelöscht</Button></div></div>}
        {d.damaged > 0 && <div className="row wrap"><p className="grow">{n(d.damaged)} {d.damaged === 1 ? 'Original ist' : 'Originale sind'} beschädigt, im Backup aber heil.</p><Button onClick={() => setAsk('restore')}>Zurückholen</Button></div>}
        {d.errors.length > 0 && <details><summary className="small dim">{d.errors.length === 20 ? 'Die ersten 20 Probleme' : d.errors.length === 1 ? 'Ein Problem' : `${d.errors.length} Probleme`}</summary><pre>{d.errors.join('\n')}</pre></details>}
        <div className="row wrap">{d.job ? <Button onClick={() => act('stop', {})}>Anhalten</Button> : <><Button className="primary" disabled={!d.ready} onClick={() => act('run', {})}>Jetzt sichern</Button><Button disabled={!d.ready || !d.files} onClick={() => act('verify', {})}>Auf Schäden prüfen</Button>{!d.lost && !d.damaged && <Button disabled={!d.ready || !d.files} onClick={() => setAsk('restore')}>Fehlendes zurückholen</Button>}</>}</div></div>}
    {edit && <Setup d={d} onClose={() => { setEdit(false); refresh(); }} />}
    {ask === 'restore' && <Confirm title="Fehlendes zurückholen?" text="Nido kopiert fehlende und beschädigte Dateien aus dem Backup an ihren alten Platz. Alles andere bleibt, wie es ist. Was du seit dem letzten Backup gelöscht hast, kommt auch wieder." yes="Zurückholen" onClose={() => setAsk(null)} onYes={() => void act('restore', {})} />}
    {ask === 'accept' && <Confirm title="Löschen übernehmen?" text={`Die Dateien wandern im Backup zu „Frühere Fassungen“ und ${c.keepDays ? `bleiben dort noch ${c.keepDays} Tage` : 'bleiben dort für immer'}.`} yes="Übernehmen" onClose={() => setAsk(null)} onYes={() => void act('run', { accept: true })} />}</section>;
}

function Setup({ d, onClose }: { d: PhotoBackup; onClose: () => void }) {
  const [f, setF] = useState<PhotoBackupConfig>({ ...d.config, choice: 'on' }), [pick, setPick] = useState(!d.config.path), set = (p: Partial<PhotoBackupConfig>) => setF((x) => ({ ...x, ...p }));
  return <Sheet title="Foto-Backup" onClose={onClose}><div className="stack">
    <div className="stack tight"><h3>Wohin?</h3><p className="small dim">Am besten auf ein anderes Gerät oder eine eigene Platte. Ein zweites NAS bindest du zuerst auf dem Server als Ordner ein.</p>
      {pick ? <><FolderPick value={f.path} onPick={(path) => set({ path })} />{f.path && <p className="small num" style={{ wordBreak: 'break-all' }}>Gewählt: {f.path}</p>}</> : <div className="row"><p className="grow num" style={{ wordBreak: 'break-all' }}>{f.path}</p><button type="button" className="btn small" onClick={() => setPick(true)}>Anderer Ordner</button></div>}</div>
    <fieldset className="rooms"><legend className="small dim">Was?</legend>{d.choices.map((x) => <button type="button" key={x.id} className="chip" aria-pressed={f.what.includes(x.id)} onClick={() => set({ what: f.what.includes(x.id) ? f.what.filter((q) => q !== x.id) : [...f.what, x.id] })}>{x.name}</button>)}</fieldset>
    <Field label="Wie oft?"><select className="input" value={f.every} onChange={(e) => set({ every: e.target.value as PhotoBackupConfig['every'] })}><option value="day">Jeden Tag</option><option value="week">Einmal pro Woche</option><option value="manual">Nur von Hand</option></select></Field>
    {f.every === 'week' && <Field label="Wochentag"><select className="input" value={f.weekday} onChange={(e) => set({ weekday: Number(e.target.value) })}>{[1, 2, 3, 4, 5, 6, 0].map((i) => <option key={i} value={i}>{DAYS[i]}</option>)}</select></Field>}
    {f.every !== 'manual' && <Field label="Uhrzeit"><select className="input" value={f.hour} onChange={(e) => set({ hour: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, i) => <option key={i} value={i}>{i} Uhr</option>)}</select></Field>}
    <Field label="Gelöschtes und Geändertes aufheben" hint="So lange kannst du etwas aus dem Backup retten, das du am Original gelöscht hast"><select className="input" value={f.keepDays} onChange={(e) => set({ keepDays: Number(e.target.value) })}>{KEEP.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
    <div className="row"><div className="grow"><h3>Monatlich auf Schäden prüfen</h3><p className="small dim">Liest Originale und Kopien einmal ganz. Das kann bei vielen Fotos Stunden dauern.</p></div><Toggle on={f.verify} label="Monatlich auf Schäden prüfen" onChange={(verify) => set({ verify })} /></div>
    <Button className="primary wide" disabled={!f.path || !f.what.length} onClick={() => attempt(async () => { await nido.patch('/api/photo-backup', f); onClose(); }, 'Gespeichert')}>Speichern</Button>
    <p className="small dim">Das Backup ist nicht verschlüsselt, wer die Platte hat, kann die Fotos ansehen. Es enthält auch Konten, Alben und Einstellungen.</p>
  </div></Sheet>;
}
