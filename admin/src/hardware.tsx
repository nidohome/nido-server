import { t, tr, locale } from '@nido/ui';
import { useEffect, useState } from 'react';
import { HardDrive, Link2, Radar, Server, Thermometer } from 'lucide-react';
import type { DiskInfo, FleetDevice, Hardware, PhotoBackup, PoolInfo } from '@nido/shared';
import { Button, Confirm, Field, Sheet, Toggle, attempt, nido, size, useFetch, useNido, when } from '@nido/ui';

const LEVEL: Record<string, string> = { raid0: 'RAID 0', raid1: 'RAID 1', raid5: 'RAID 5', raid6: 'RAID 6', raid10: 'RAID 10', raidz1: 'RAID-Z1', raidz2: 'RAID-Z2', raidz3: 'RAID-Z3', mirror: t('Spiegel'), shr1: 'SHR', shr2: 'SHR-2', linear: t('Verbund'), single: t('Einzeln') };
const TECH: Record<string, string> = { mdraid: '', lvm: '', zfs: 'ZFS', btrfs: t('Btrfs'), disk: '', network: t('Netzwerk') };
const KIND: Record<DiskInfo['kind'], string> = { hdd: 'HDD', ssd: 'SSD', nvme: 'NVMe', usb: 'USB' };
const STATE: Record<PoolInfo['state'], [string, string]> = { ok: [t('Gesund'), 'ok'], checking: [t('Wird geprüft'), 'warm'], rebuilding: [t('Wird wiederhergestellt'), 'warm'], degraded: [t('Ohne Reserve'), 'bad'], failed: [t('Ausgefallen'), 'bad'] };
const VIA: Record<FleetDevice['via'], string> = { self: t('Dieses Gerät'), link: t('Verknüpft'), paired: t('Gekoppelt'), found: t('Gefunden'), demo: t('Beispiel') };
const hours = (m: number) => (m < 90 ? t('in etwa {0} Minuten', Math.max(1, Math.round(m))) : m < 48 * 60 ? t('in etwa {0} Stunden', Math.round(m / 60)) : t('in etwa {0} Tagen', Math.round(m / 1440)));
const safe = (p: PoolInfo) => (p.tech === 'network' ? t('Liegt auf einem anderen Gerät') : p.missing > 0 && p.tolerates - p.missing <= 0 ? t('Gerade ohne Reserve') : p.tolerates === 0 ? (p.disks.length > 1 ? t('Fällt eine Platte aus, ist alles weg') : t('Keine Reserve')) : (p.tolerates === 1 ? t('Übersteht eine ausgefallene Platte') : t('Übersteht {0} ausgefallene Platten', p.tolerates)));

/** Ein Schacht: Platte oder leer */
function Slot({ d, label }: { d?: DiskInfo; label: string }) {
  if (!d) return <div className="slot empty"><span className="small faint">{label}</span><span className="dim">{t('frei')}</span></div>;
  const tone = d.role === 'failed' ? 'bad' : d.role === 'spare' ? 'warm' : d.role === 'data' ? 'ok' : '';
  return <div className={`slot ${tone}`} title={d.id}><span className="small faint">{d.slot}</span><b className="num">{size(d.size)} <span className="small dim">{KIND[d.kind]}</span></b><span className="small dim clip">{d.model}</span>
    <span className="small dim">{d.role === 'failed' ? t('Ausgefallen') : d.role === 'spare' ? t('Reserve') : d.role === 'other' ? t('Nicht für Nido') : ''}{d.temp !== undefined && <span className={d.temp >= 55 ? 'err' : ''}><Thermometer size={12} style={{ verticalAlign: -1 }} />{d.temp} °C</span>}</span></div>;
}
function Pool({ p, disks }: { p: PoolInfo; disks: DiskInfo[] }) {
  const [text, tone] = STATE[p.state], where = p.disks.map((id) => disks.find((d) => d.id === id)?.slot || id).join(', ');
  return <div className="stack tight">
    <div className="row wrap"><div className="grow"><h3>{p.name}</h3><p className="small dim">{[p.tech === 'disk' || p.tech === 'network' ? '' : LEVEL[p.level], TECH[p.tech], where].filter(Boolean).join(' · ')}</p></div><span className={`badge ${tone}`}>{p.progress !== undefined && p.state !== 'ok' ? `${text} · ${Math.floor(p.progress)} %` : text}</span></div>
    {p.progress !== undefined && p.state !== 'ok' && <><div className="bar"><i style={{ width: `${p.progress}%` }} /></div><p className="small dim">{p.state === 'rebuilding' ? (p.missing ? t('Die neue Platte wird gerade beschrieben. ') : t('Der Verbund wird neu aufgebaut. ')) : t('Das NAS prüft, ob alle Daten noch stimmen. ')}{p.minutesLeft !== undefined && t('Fertig {0}. ', hours(p.minutesLeft))}{p.state === 'rebuilding' && p.folders.length ? t('Fotosuche und Foto-Backup warten so lange.') : ''}</p></>}
    {p.state === 'degraded' && <p className="small">{p.missing === 1 ? t('Eine Platte fehlt oder ist ausgefallen.') : t('{0} Platten fehlen.', p.missing)}{' '}{t('Deine Daten sind noch da, aber eine weitere Panne wäre zu viel. Tausche die Platte bald, das NAS baut den Verbund dann selbst wieder auf.')}</p>}
    {p.state === 'failed' && <p className="small err">{t('Zu viele Platten fehlen. Nido schreibt hier nichts mehr. Tausche jetzt keine weiteren Platten, sondern hol dir Hilfe oder spiel dein Backup zurück.')}</p>}
    {p.size > 0 && (p.free !== undefined ? <><div className="bar fill"><i style={{ width: `${Math.min(100, (1 - p.free / p.size) * 100)}%` }} /></div><p className="small dim num">{t('{0} von {1} frei', size(p.free), size(p.size))} · {safe(p)}</p></> : <p className="small dim num">{t('{0} nutzbar', size(p.size))} · {safe(p)}</p>)}
    {p.folders.length > 0 && <p className="small">{t('Hier liegt:')}{' '}{p.folders.join(', ')}</p>}
  </div>;
}

function DeviceCard({ x, onPair }: { x: FleetDevice; onPair: (address: string) => void }) {
  const h = x.hardware, [edit, setEdit] = useState(false), [drop, setDrop] = useState(false);
  const bays = h ? Array.from({ length: h.bays }, (_, i) => h.disks.find((d) => d.bay === i + 1)) : [], extra = h?.disks.filter((d) => d.bay && d.bay > h.bays) || [];
  const m2 = h ? Array.from({ length: h.m2 }, (_, i) => h.disks.filter((d) => d.kind === 'nvme')[i]) : [], usb = h?.disks.filter((d) => d.kind === 'usb') || [];
  const Icon = h?.kind === 'nas' ? HardDrive : Server, bad = h?.pools.filter((p) => p.state === 'degraded' || p.state === 'failed').length || 0;
  return <article className="card stack">
    <div className="row"><Icon size={22} style={{ color: 'var(--accent)', flex: 'none' }} /><div className="grow" style={{ minWidth: 0 }}><h2 className="clip">{x.name}</h2><p className="small dim clip">{[h && [h.vendor, h.model].filter(Boolean).join(' '), x.address.replace(/^https?:\/\//, '')].filter(Boolean).join(' · ')}</p></div>
      {!x.online ? <span className="badge bad">{t('Nicht erreichbar')}</span> : bad ? <span className="badge bad">{t('Achtung')}</span> : <span className={`badge${x.via === 'self' ? ' warm' : ''}`}>{x.demo && x.via !== 'demo' ? t('Beispiel') : VIA[x.via]}</span>}</div>
    {x.via === 'found' && <><p className="small dim">{t('Läuft im selben Heimnetz. Koppel es, dann siehst du hier seine Platten und RAID. Dateien bleiben dort, wo sie sind.')}</p><Button className="small" style={{ alignSelf: "start" }} disabled={x.demo} onClick={() => onPair(x.address)}><Link2 size={15} />{t('Koppeln')}</Button></>}
    {!x.online && x.error && <p className="small dim">{tr(x.error)}{x.seenAt ? t('. Zuletzt gesehen {0}.', when(x.seenAt)) : ''}</p>}
    {h && !h.supported && <p className="small dim">{t('Platten und RAID liest Nido unter Linux aus: auf dem NAS, im Docker-Container oder mit Nido OS. Dieses Gerät läuft mit einem anderen System, darum siehst du hier nur die Ordner.')}</p>}
    {h && h.supported && <>
      {bays.length + extra.length + m2.length + usb.length > 0 && <div className="slots">
        {(bays.length > 0 || extra.length > 0) && <div className="slot-group">{bays.map((d, i) => <Slot key={i} d={d} label={t('Schacht {0}', i + 1)} />)}{extra.map((d) => <Slot key={d.id} d={d} label={d.slot} />)}</div>}
        {(m2.length > 0 || usb.length > 0) && <div className="slot-group">{m2.map((d, i) => <Slot key={i} d={d} label={`M.2 ${i + 1}`} />)}{usb.map((d) => <Slot key={d.id} d={d} label="USB" />)}</div>}
      </div>}
      <p className="small faint">{h.bays === 0 ? t('Keine Schächte erkannt.') : (h.bays === 1 ? t('1 Schacht') : t('{0} Schächte', h.bays)) + (h.baysKnown ? '' : t(', gezählt'))}{h.bays > 0 && t(', {0} frei', bays.filter((d) => !d).length)}{!h.baysKnown && x.via === 'self' && <> · <button className="link" style={{ color: 'var(--accent)' }} onClick={() => setEdit(true)}>{t('Anzahl eintragen')}</button></>}</p>
      {h.pools.length ? <div className="list">{h.pools.map((p) => <Pool key={p.id} p={p} disks={h.disks} />)}</div> : <p className="small dim">{t('Kein Speicherverbund gefunden.')}</p>}
    </>}
    {(x.via === 'self' || x.via === 'paired') && <div className="row wrap" style={{ gap: 8 }}>{x.via === 'self' && <button className="btn small" onClick={() => setEdit(true)}>{t('Ändern')}</button>}{x.via === 'paired' && <button className="btn small" onClick={() => setDrop(true)}>{t('Entkoppeln')}</button>}</div>}
    {edit && h && <DeviceSheet h={h} onClose={() => setEdit(false)} />}
    {drop && <Confirm title={`${x.name} entkoppeln?`} text={t('Du siehst seine Platten dann nicht mehr. Auf dem Gerät selbst ändert sich nichts.')} yes={t('Entkoppeln')} onClose={() => setDrop(false)} onYes={() => void attempt(() => nido.del(`/api/fleet/${x.id}`), t('Entkoppelt'))} />}
  </article>;
}
function DeviceSheet({ h, onClose }: { h: Hardware; onClose: () => void }) {
  const [name, setName] = useState(h.name), [bays, setBays] = useState(String(h.bays));
  return <Sheet title={t('Dieses Gerät')} onClose={onClose}><div className="stack">
    <Field label={t('Name')} hint={t('So heißt es in der Liste, auch auf anderen Nido-Geräten')}><input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></Field>
    <Field label={t('Schächte für Platten')} hint={h.baysKnown ? t('Stimmt die Zahl nicht? Dann trag die richtige ein. 0 heißt: wieder selbst erkennen.') : t('Nido kennt dieses Modell nicht und zählt nur die eingebauten Platten. Trag ein, wie viele Platten hineinpassen, dann siehst du auch freie Schächte.')}><input className="input num" type="number" min={0} max={60} value={bays} onChange={(e) => setBays(e.target.value)} /></Field>
    <Button className="primary wide" onClick={() => attempt(async () => { await nido.patch('/api/hardware', { name: name.trim(), bays: Number(bays) || 0 }); onClose(); }, t('Gespeichert'))}>{t('Speichern')}</Button>
  </div></Sheet>;
}
function PairSheet({ address, onClose }: { address: string; onClose: () => void }) {
  const [a, setA] = useState(address), [code, setCode] = useState('');
  return <Sheet title={t('Gerät koppeln')} onClose={onClose}><div className="stack">
    <p className="dim">{t('Öffne auf dem anderen Gerät die Verwaltung, dort')}{' '}<b>{t('Speicher')}</b>{' '}{t('und dann')}{' '}<b>{t('Code anzeigen')}</b>. Der Code gilt 10 Minuten. Danach siehst du hier seine Platten und RAID, an Dateien kommt dieses Gerät dadurch nicht.</p>
    <Field label={t('Adresse des anderen Geräts')} hint={t('Zum Beispiel 192.168.178.20:8080')}><input className="input" value={a} onChange={(e) => setA(e.target.value)} /></Field>
    <Field label={t('Code')}><input className="input num" value={code} maxLength={12} autoCapitalize="characters" onChange={(e) => setCode(e.target.value)} /></Field>
    <Button className="primary wide" busyText={t('Kopple …')} disabled={!a.trim() || code.trim().length < 6} onClick={() => attempt(async () => { await nido.post('/api/fleet/pair', { address: a.trim(), code: code.trim() }); onClose(); }, t('Gekoppelt'))}>{t('Koppeln')}</Button>
  </div></Sheet>;
}
function CodeSheet({ onClose }: { onClose: () => void }) {
  const [c, setC] = useState<{ code: string; until: number } | null>(null);
  useEffect(() => { void attempt(async () => setC(await nido.post('/api/fleet/code', {}))); }, []);
  return <Sheet title={t('Code für ein anderes Nido')} onClose={onClose}><div className="stack">
    <p className="dim">{t('Gib diesen Code auf dem anderen Nido-Gerät unter')}{' '}<b>{t('Speicher')}</b> → <b>{t('Gerät koppeln')}</b>{' '}{t('ein. Es darf dann sehen, welche Platten hier stecken und wie es dem RAID geht. Dateien sieht es nicht.')}</p>
    <p className="num" style={{ fontSize: 34, letterSpacing: '0.12em', textAlign: 'center' }}>{c ? `${c.code.slice(0, 4)} ${c.code.slice(4)}` : '…'}</p>
    {c && <p className="small dim" style={{ textAlign: 'center' }}>{t('Gültig bis')}{' '}{new Date(c.until).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</p>}
  </div></Sheet>;
}

/** Alle Nido-Geräte mit Platten, Schächten und RAID. Oben auf der Seite „Speicher“. */
export function Fleet() {
  const s = useNido().snap!, [demo, setDemo] = useState(() => localStorage.getItem('nido.fleetDemo') === '1'), { data, error } = useFetch<{ devices: FleetDevice[]; viewers: Array<{ id: string; name: string; at: number }> }>(`/api/fleet${demo ? '?demo=1' : ''}`, ['hardware', 'storage']);
  const pb = useFetch<PhotoBackup>(s.modules.includes('storage') ? '/api/photo-backup' : null, ['backup']), [pair, setPair] = useState<string | null>(null), [code, setCode] = useState(false), [revoke, setRevoke] = useState<{ id: string; name: string } | null>(null);
  const list = data?.devices || [], pools = list.flatMap((d) => (d.online ? d.hardware?.pools || [] : [])).filter((p) => p.tech !== 'network'), raid = pools.some((p) => p.tolerates > 0);
  const total = pools.reduce((a, p) => a + p.size, 0), free = pools.reduce((a, p) => a + (p.free ?? 0), 0), alarm = pools.filter((p) => p.state === 'degraded' || p.state === 'failed').length, busy = pools.filter((p) => p.state === 'rebuilding' || p.state === 'checking').length;
  return <section style={{ marginTop: 0 }}>
    <div className="head"><p className="dim">{t('Alle Nido-Geräte in deinem Zuhause, mit ihren Platten und RAID. Darunter die Ordner, die Photos, Files und Media zeigen.')}</p><button className="btn" onClick={() => setCode(true)}>{t('Code anzeigen')}</button><button className="btn" onClick={() => setPair('')}><Link2 size={17} />{t('Gerät koppeln')}</button></div>
    {error && <p className="err">{/gibt es nicht/.test(error) ? t('Der Server läuft noch mit einer älteren Fassung. Starte ihn neu, dann erscheinen hier die Geräte.') : error}</p>}
    {list.length > 0 && <div className="stats"><div><b className="num">{list.filter((d) => d.via !== 'found').length}</b><span>{list.filter((d) => d.via !== 'found').length === 1 ? t('Gerät') : t('Geräte')}</span></div>{total > 0 && <div><b className="num">{size(total)}</b><span>{free ? t('nutzbar, {0} frei', size(free)) : t('nutzbar')}</span></div>}<div><b className="num">{alarm || busy || pools.length}</b><span>{alarm ? (alarm === 1 ? t('Verbund braucht Hilfe') : t('Verbünde brauchen Hilfe')) : busy ? (busy === 1 ? t('Verbund wird gerade bearbeitet') : t('Verbünde werden gerade bearbeitet')) : pools.length === 1 ? t('Speicher, gesund') : t('Speicher, alle gesund')}</span></div></div>}
    <div className="row" style={{ marginBottom: 12 }}><Radar size={17} className="dim" /><span className="grow small dim">{t('Beispielgeräte zeigen, so sieht es mit mehreren NAS und RAID aus')}</span><Toggle on={demo} label={t('Beispielgeräte zeigen')} onChange={(v) => { setDemo(v); localStorage.setItem('nido.fleetDemo', v ? '1' : '0'); }} /></div>
    {data && <div className="fleet">{list.map((x) => <DeviceCard key={x.id} x={x} onPair={setPair} />)}</div>}
    {raid && pb.data && pb.data.config.choice !== 'on' && <p className="card small" style={{ marginTop: 12 }}>{t('RAID schützt vor einer kaputten Platte, aber nicht vor versehentlich Gelöschtem, Blitz oder Diebstahl. Richte unter')}{' '}<a href="#backups" style={{ color: 'var(--accent)' }}>{t('Sicherungen')}</a>{' '}{t('eine zweite Kopie ein, am besten auf einem anderen Gerät.')}</p>}
    {data && data.viewers.length > 0 && <details style={{ marginTop: 12 }}><summary className="small dim">{t('Diese Geräte sehen die Platten hier ({0})', data.viewers.length)}</summary><div className="card list" style={{ marginTop: 8 }}>{data.viewers.map((v) => <div key={v.id} className="row"><div className="grow"><h3>{v.name}</h3><p className="small dim">gekoppelt {when(v.at)}</p></div><button className="btn small danger" onClick={() => setRevoke(v)}>{t('Entziehen')}</button></div>)}</div></details>}
    {pair !== null && <PairSheet address={pair} onClose={() => setPair(null)} />}{code && <CodeSheet onClose={() => setCode(false)} />}
    {revoke && <Confirm title={t('{0} den Einblick entziehen?', revoke.name)} text={t('Das Gerät sieht die Platten hier dann nicht mehr. Du kannst es später neu koppeln.')} yes={t('Entziehen')} onClose={() => setRevoke(null)} onYes={() => void attempt(() => nido.del(`/api/fleet/viewers/${revoke.id}`), t('Entzogen'))} />}
  </section>;
}
