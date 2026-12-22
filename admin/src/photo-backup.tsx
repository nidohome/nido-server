import { t, hourText, locale } from '@nido/ui';
import { useState } from 'react';
import { LockKeyhole, LockKeyholeOpen, ShieldCheck, TriangleAlert } from 'lucide-react';
import type { PhotoBackup, PhotoBackupConfig } from '@nido/shared';
import { Button, Confirm, Field, FolderPick, Sheet, Toggle, attempt, nido, size, useFetch, useNido, when } from '@nido/ui';

const DAYS = [t('Sonntag'), t('Montag'), t('Dienstag'), t('Mittwoch'), t('Donnerstag'), t('Freitag'), t('Samstag')];
const KEEP: Array<[number, string]> = [[30, t('30 Tage')], [90, t('3 Monate')], [365, t('1 Jahr')], [0, t('Für immer')]];
const JOB = { copy: t('Sichert'), verify: t('Prüft'), restore: t('Holt zurück'), convert: t('Stellt um') };
const n = (x: number) => x.toLocaleString(locale);

/** Foto-Backup: freiwillig, mit eigenem Ziel und Zeitplan */
export function PhotoBackupCard() {
  const { data: d, error, refresh } = useFetch<PhotoBackup>('/api/photo-backup', ['backup']), [edit, setEdit] = useState(false), [ask, setAsk] = useState<'accept' | 'restore' | 'open' | null>(null), [lock, setLock] = useState(false), [secret, setSecret] = useState('');
  if (!d) return error ? <p className="err">{error}</p> : null;
  const c = d.config, on = c.choice === 'on';
  const act = (path: string, body: object, done?: string) => attempt(async () => { await nido.post(`/api/photo-backup/${path}`, body); refresh(); }, done);
  const choose = (choice: 'on' | 'off') => attempt(async () => { await nido.patch('/api/photo-backup', { choice }); refresh(); }, choice === 'off' ? t('Foto-Backup ist aus') : t('Foto-Backup ist an'));
  return <section className="stack"><div className="sec"><h2>Foto-Backup</h2>{on && <button className="btn small" disabled={Boolean(d.job)} onClick={() => setEdit(true)}>{t('Ändern')}</button>}</div>
    {!on ? <div className="card stack">
      <p>{t('Nido kann deine Fotos und Dateien zusätzlich auf eine zweite Platte oder ein anderes NAS kopieren. Das ist freiwillig.')}</p>
      <p className="small dim">{t('Ein RAID fängt den Ausfall einer Platte schon ab, außer RAID 0. Gegen versehentliches Löschen, Diebstahl, Brand oder Verschlüsselungstrojaner hilft nur eine getrennte Kopie. Sichert dein NAS schon selbst, brauchst du das hier nicht.')}</p>
      <div className="row wrap"><Button className={c.choice ? '' : 'primary'} onClick={() => (c.path ? choose('on') : setEdit(true))}>{c.path ? t('Wieder einschalten') : t('Einrichten')}</Button>{!c.choice && <Button onClick={() => choose('off')}>{t('Brauche ich nicht')}</Button>}</div></div>
      : <div className="card stack">
        <div className="row">{d.lost || !d.ready || d.damaged || d.errors.length ? <TriangleAlert size={21} style={{ color: 'var(--accent)' }} /> : <ShieldCheck size={21} style={{ color: 'var(--accent)' }} />}
          <div className="grow"><h3>{d.job ? t('{0} … {1} von {2}', JOB[d.job.kind], n(d.job.done), n(d.job.total)) : d.locked ? t('Backup ist gesperrt') : !d.ready ? t('Ziel nicht erreichbar') : d.okAt ? t('Zuletzt gesichert {0}', when(d.okAt)) : d.at ? t('Noch nicht vollständig gesichert') : t('Noch nicht gesichert')}</h3>
            <p className="small dim" style={{ wordBreak: 'break-all' }}>{c.path}</p></div>
          <Toggle on label="Foto-Backup" disabled={Boolean(d.job)} onChange={() => void choose('off')} /></div>
        {d.job && d.job.total > 0 && <div className="bar"><i style={{ width: `${(d.job.done / d.job.total) * 100}%` }} /></div>}
        <p className="small dim num">{n(d.files)} {d.files === 1 ? t('Datei') : t('Dateien')}, {size(d.bytes)}{d.free ? `, ${size(d.free)} frei` : ''}. {c.every === 'manual' ? t('Nur von Hand') : c.every === 'day' ? t('Täglich um {0}', hourText(c.hour)) : t('Jeden {0} um {1}', DAYS[c.weekday], hourText(c.hour))}.{d.text && !d.job ? ` ${d.text}.`.replace(/([.?!])\.$/, '$1') : ''}{d.verifiedAt ? t(' Geprüft {0}.', when(d.verifiedAt)) : ''}</p>
        {d.locked && !d.job && <form className="stack tight" onSubmit={(e) => { e.preventDefault(); void attempt(async () => { await nido.post('/api/photo-backup/unlock', { secret }); setSecret(''); refresh(); }, t('Backup entsperrt')); }}><p className="small">{t('Das Backup ist verschlüsselt, und dieser Server kennt das Passwort noch nicht.')}</p><Field label={t('Backup-Passwort oder Ersatzcode')}><input className="input" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} /></Field><button className="btn primary" disabled={!secret.trim()}>{t('Entsperren')}</button></form>}
        {!d.ready && !d.locked && !d.job && <p className="small">{t('Ist die Platte angesteckt oder das andere NAS an? Nido versucht es jede Stunde wieder und schreibt so lange nichts.')}</p>}
        {d.ready && <div className="row">{c.encrypt ? <LockKeyhole size={21} /> : <LockKeyholeOpen size={21} />}<div className="grow"><h3>{c.encrypt ? t('Verschlüsselt') : t('Nicht verschlüsselt')}</h3><p className="small dim">{d.converting && !d.job ? t('Beim nächsten Sichern wird alles Vorhandene {0}', c.encrypt ? 'verschlüsselt. Bis dahin ist es noch lesbar.' : 'entschlüsselt.') : c.encrypt ? t('Ohne Passwort oder Ersatzcode kann niemand etwas öffnen.') : t('Wer die Platte hat, kann alles darauf ansehen.')}</p></div>
          {c.encrypt && <button className="btn small" disabled={Boolean(d.job)} onClick={() => setAsk('open')}>{t('Ausschalten')}</button>}<button className="btn small" disabled={Boolean(d.job)} onClick={() => setLock(true)}>{c.encrypt ? t('Neues Passwort') : t('Verschlüsseln')}</button></div>}
        {d.sameDisk && <p className="small">{t('Das Ziel liegt auf demselben Laufwerk wie deine Fotos. Fällt es aus, ist auch das Backup weg.')}</p>}
        {d.lost > 0 && <div className="stack tight"><p>{t('Am Original fehlen plötzlich {0} Dateien. Das Backup hat deshalb nichts entfernt. Hast du sie selbst gelöscht, übernimm das. Sonst hol sie zurück.', n(d.lost))}</p><div className="row wrap"><Button onClick={() => setAsk('restore')}>{t('Fehlendes zurückholen')}</Button><Button onClick={() => setAsk('accept')}>{t('Ich habe sie gelöscht')}</Button></div></div>}
        {d.damaged > 0 && <div className="row wrap"><p className="grow">{n(d.damaged)}{' '}{t('{0} beschädigt, im Backup aber heil.', d.damaged === 1 ? 'Original ist' : 'Originale sind')}</p><Button onClick={() => setAsk('restore')}>{t('Zurückholen')}</Button></div>}
        {d.errors.length > 0 && <details><summary className="small dim">{d.errors.length === 20 ? t('Die ersten 20 Probleme') : d.errors.length === 1 ? t('Ein Problem') : t('{0} Probleme', d.errors.length)}</summary><pre>{d.errors.join('\n')}</pre></details>}
        <div className="row wrap">{d.job ? <Button onClick={() => act('stop', {})}>{t('Anhalten')}</Button> : <><Button className="primary" disabled={!d.ready} onClick={() => act('run', {})}>{t('Jetzt sichern')}</Button><Button disabled={!d.ready || !d.files} onClick={() => act('verify', {})}>{t('Auf Schäden prüfen')}</Button>{!d.lost && !d.damaged && <Button disabled={!d.ready || !d.files} onClick={() => setAsk('restore')}>{t('Fehlendes zurückholen')}</Button>}</>}</div></div>}
    {edit && <Setup d={d} onClose={(next) => { setEdit(false); setLock(next === true); refresh(); }} />}
    {lock && <Lock on={c.encrypt} files={d.files} onClose={() => { setLock(false); refresh(); }} />}
    {ask === 'open' && <Confirm title={t('Verschlüsselung ausschalten?')} text={t('Beim nächsten Sichern entschlüsselt Nido alles auf der Platte. Danach kann jeder, der sie hat, die Fotos ansehen.')} yes={t('Ausschalten')} onClose={() => setAsk(null)} onYes={() => void act('decrypt', {}, t('Verschlüsselung ist aus'))} />}
    {ask === 'restore' && <Confirm title={t('Fehlendes zurückholen?')} text={t('Nido kopiert fehlende und beschädigte Dateien aus dem Backup an ihren alten Platz. Alles andere bleibt, wie es ist. Was du seit dem letzten Backup gelöscht hast, kommt auch wieder.')} yes={t('Zurückholen')} onClose={() => setAsk(null)} onYes={() => void act('restore', {})} />}
    {ask === 'accept' && <Confirm title={t('Löschen übernehmen?')} text={t('Die Dateien wandern im Backup zu „Frühere Fassungen“ und {0}.', c.keepDays ? `bleiben dort noch ${c.keepDays} Tage` : 'bleiben dort für immer')} yes={t('Übernehmen')} onClose={() => setAsk(null)} onYes={() => void act('run', { accept: true })} />}</section>;
}

function Setup({ d, onClose }: { d: PhotoBackup; onClose: (encrypt?: boolean) => void }) {
  const [safe, setSafe] = useState(false), [f, setF] = useState<PhotoBackupConfig>({ ...d.config, choice: 'on' }), [pick, setPick] = useState(!d.config.path), set = (p: Partial<PhotoBackupConfig>) => setF((x) => ({ ...x, ...p }));
  return <Sheet title="Foto-Backup" onClose={() => onClose()}><div className="stack">
    <div className="stack tight"><h3>{t('Wohin?')}</h3><p className="small dim">{t('Am besten auf ein anderes Gerät oder eine eigene Platte. Ein zweites NAS bindest du zuerst auf dem Server als Ordner ein.')}</p>
      {pick ? <><FolderPick value={f.path} onPick={(path) => set({ path })} />{f.path && <p className="small num" style={{ wordBreak: 'break-all' }}>{t('Gewählt:')}{' '}{f.path}</p>}</> : <div className="row"><p className="grow num" style={{ wordBreak: 'break-all' }}>{f.path}</p><button type="button" className="btn small" onClick={() => setPick(true)}>{t('Anderer Ordner')}</button></div>}</div>
    <fieldset className="rooms"><legend className="small dim">{t('Was?')}</legend>{d.choices.map((x) => <button type="button" key={x.id} className="chip" aria-pressed={f.what.includes(x.id)} onClick={() => set({ what: f.what.includes(x.id) ? f.what.filter((q) => q !== x.id) : [...f.what, x.id] })}>{x.name}</button>)}</fieldset>
    <Field label={t('Wie oft?')}><select className="input" value={f.every} onChange={(e) => set({ every: e.target.value as PhotoBackupConfig['every'] })}><option value="day">{t('Jeden Tag')}</option><option value="week">{t('Einmal pro Woche')}</option><option value="manual">{t('Nur von Hand')}</option></select></Field>
    {f.every === 'week' && <Field label={t('Wochentag')}><select className="input" value={f.weekday} onChange={(e) => set({ weekday: Number(e.target.value) })}>{[1, 2, 3, 4, 5, 6, 0].map((i) => <option key={i} value={i}>{DAYS[i]}</option>)}</select></Field>}
    {f.every !== 'manual' && <Field label={t('Uhrzeit')}><select className="input" value={f.hour} onChange={(e) => set({ hour: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, i) => <option key={i} value={i}>{hourText(i)}</option>)}</select></Field>}
    <Field label={t('Gelöschtes und Geändertes aufheben')} hint={t('So lange kannst du etwas aus dem Backup retten, das du am Original gelöscht hast')}><select className="input" value={f.keepDays} onChange={(e) => set({ keepDays: Number(e.target.value) })}>{KEEP.map(([k, it]) => <option key={k} value={k}>{it}</option>)}</select></Field>
    <div className="row"><div className="grow"><h3>{t('Monatlich auf Schäden prüfen')}</h3><p className="small dim">{t('Liest Originale und Kopien einmal ganz. Das kann bei vielen Fotos Stunden dauern.')}</p></div><Toggle on={f.verify} label={t('Monatlich auf Schäden prüfen')} onChange={(verify) => set({ verify })} /></div>
    {!d.config.encrypt && <div className="row"><div className="grow"><h3>{t('Verschlüsseln')}</h3><p className="small dim">{t('Geht die Platte verloren, kann niemand die Fotos ansehen. Das Passwort legst du nach dem Speichern fest.')}</p></div><Toggle on={safe} label={t('Verschlüsseln')} onChange={setSafe} /></div>}
    <Button className="primary wide" disabled={!f.path || !f.what.length} onClick={() => attempt(async () => { await nido.patch('/api/photo-backup', f); onClose(safe); }, t('Gespeichert'))}>{safe ? t('Speichern und weiter') : t('Speichern')}</Button>
    <p className="small dim">{t('Das Backup enthält auch Konten, Alben und Einstellungen.')}</p>
  </div></Sheet>;
}

/** Passwort fürs Backup festlegen, danach einmalig den Ersatzcode zeigen */
function Lock({ on: now, files, onClose }: { on: boolean; files: number; onClose: () => void }) {
  // Die Karte dahinter lädt neu, sobald das Passwort sitzt. Das Fenster bleibt bei dem, womit es aufging.
  const [on] = useState(now), [pw, setPw] = useState(''), [again, setAgain] = useState(''), [code, setCode] = useState(''), [kept, setKept] = useState(false), extra = useNido().snap!.settings.backupPath;
  const note = t('Ersatzcode für das Nido-Backup\n\n{0}\n\nDamit lässt sich das Backup öffnen, wenn das Passwort weg ist. Nicht auf der Backup-Platte aufbewahren.\n', code);
  const save = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([note], { type: 'text/plain' })); a.download = t('Nido-Ersatzcode.txt'); a.click(); URL.revokeObjectURL(a.href); };
  if (code) return <Sheet title={t('Dein Ersatzcode')} onClose={() => { if (kept) onClose(); }}><div className="stack">
    <p>{t('Schreib dir den Code auf oder speichere ihn, aber nicht auf der Backup-Platte. Nido zeigt ihn nur dieses eine Mal.')}</p>
    <p className="num code" style={{ fontSize: 22, fontWeight: 650, letterSpacing: '.04em', lineHeight: 1.6 }}>{code}</p>
    <Button onClick={save}>{t('Als Datei speichern')}</Button>
    <p className="small dim">{t('Sind Passwort und Code weg und ist auch der Server kaputt, kann niemand das Backup öffnen, auch Nido nicht.')}</p>
    <label className="row"><input type="checkbox" checked={kept} onChange={(e) => setKept(e.target.checked)} /><span className="grow">{t('Ich habe den Code sicher aufbewahrt')}</span></label>
    <Button className="primary wide" disabled={!kept} onClick={() => attempt(async () => { if (!on && files) await nido.post('/api/photo-backup/run', {}); onClose(); })}>{!on && files ? t('Jetzt alles verschlüsseln') : t('Fertig')}</Button></div></Sheet>;
  return <Sheet title={on ? t('Neues Backup-Passwort') : t('Backup verschlüsseln')} onClose={onClose}><form className="stack" onSubmit={(e) => { e.preventDefault(); void attempt(async () => { setCode((await nido.post<{ code: string }>('/api/photo-backup/encrypt', { password: pw })).code); }); }}>
    <p className="small dim">{on ? t('Das alte Passwort und der alte Ersatzcode gelten danach nicht mehr. Die Dateien müssen nicht neu verschlüsselt werden.') : t('Fotos, Dateien, ihre Namen und deine Alben sind dann nur mit diesem Passwort lesbar. Im Alltag brauchst du es nicht, der Server merkt sich den Schlüssel.')}</p>
    <Field label="Backup-Passwort" hint={t('Mindestens 10 Zeichen, am besten mehrere Wörter. Nimm nicht das Passwort deines Kontos.')}><input className="input" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
    <Field label={t('Noch einmal')}><input className="input" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></Field>
    {again && pw !== again && <p className="small err">{t('Die Passwörter sind nicht gleich.')}</p>}
    {!on && files > 0 && <p className="small dim">{t('Was schon auf der Platte liegt, stellt Nido um. Auf USB-Sticks und SSDs können Reste alter Dateien auslesbar bleiben. Soll auch das sicher weg, lösche die Platte vorher ganz und richte das Backup neu ein.')}</p>}
    {extra && <p className="small">{t('Die tägliche Sicherung der Einstellungen in „{0}“ bleibt unverschlüsselt. Sie enthält Konten und Alben, keine Fotos.', extra)}</p>}
    <button className="btn primary wide" disabled={pw.trim().length < 10 || pw !== again}>{on ? t('Passwort ändern') : t('Verschlüsseln')}</button></form></Sheet>;
}
