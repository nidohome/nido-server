import { t, locale } from '@nido/ui';
import { useState } from 'react';
import { MonitorSmartphone, QrCode, UserPlus } from 'lucide-react';
import type { NidoSession, NidoUser, Role } from '@nido/shared';
import { Avatar, Button, Confirm, Field, Sheet, attempt, nido, useFetch, useNido, when } from '@nido/ui';

export const ROLE: Record<Role, string> = { admin: t('Admin'), member: t('Mitglied'), guest: t('Gast'), wall: t('Wand-Gerät') };
const HINT: Record<Role, string> = { admin: t('Darf alles, auch Nutzer und Geräte verwalten.'), member: t('Steuert das Haus, hat eigene Fotos und Dateien.'), guest: t('Nur die gewählten Räume, keine Fotos und Dateien.'), wall: t('Festes Tablet für die gewählten Räume, ohne Einstellungen.') };
type Pair = { code: string; url: string; qr: string };

export function PairSheet({ pair, name, onClose }: { pair: Pair; name: string; onClose: () => void }) {
  return <Sheet title={`${name} verbinden`} onClose={onClose}><div className="stack" style={{ textAlign: 'center' }}><p className="dim">{t('Mit der Kamera scannen. Der Code gilt einmal und läuft nach wenigen Minuten ab.')}</p><div className="qr" dangerouslySetInnerHTML={{ __html: pair.qr }} /><p className="num" style={{ fontSize: 30, letterSpacing: '.18em', fontWeight: 600 }}>{pair.code}</p><p className="small faint" style={{ wordBreak: 'break-all' }}>{pair.url}</p></div></Sheet>;
}
function RoomPick({ ids, set }: { ids: string[]; set: (x: string[]) => void }) {
  const rooms = useNido().snap!.rooms;
  return <fieldset className="rooms"><legend className="small dim">{t('Erlaubte Räume')}</legend>{rooms.map((r) => <button type="button" key={r.id} className="chip" aria-pressed={ids.includes(r.id)} onClick={() => set(ids.includes(r.id) ? ids.filter((x) => x !== r.id) : [...ids, r.id])}>{r.name}</button>)}{!rooms.length && <p className="small dim">{t('Lege zuerst Räume an.')}</p>}</fieldset>;
}
const local = (it: number) => new Date(it - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);

function UserSheet({ u, onClose }: { u: NidoUser | null; onClose: (p?: [Pair, string]) => void }) {
  const me = useNido().snap!.me, [f, setF] = useState({ name: u?.name || '', role: (u?.role || 'member') as Role, password: '', roomIds: u?.roomIds || [], until: u?.expiresAt ? local(u.expiresAt) : '' }), [del, setDel] = useState(false), limited = f.role === 'guest' || f.role === 'wall';
  const save = () => attempt(async () => {
    const body = { name: f.name, role: f.role, roomIds: limited ? f.roomIds : [], expiresAt: f.role === 'guest' && f.until ? new Date(f.until).getTime() : null, ...(f.password ? { password: f.password } : {}) };
    if (u) { await nido.patch(`/api/users/${u.id}`, body); onClose(); return; }
    if (f.role === 'wall') { onClose([await nido.post<Pair>('/api/pair', { wall: { name: f.name, roomIds: f.roomIds } }), f.name]); return; }
    const n = await nido.post<NidoUser>('/api/users', body); onClose([await nido.post<Pair>('/api/pair', { userId: n.id }), n.name]);
  }, u ? t('Gespeichert') : undefined);
  return <Sheet title={u ? u.name : t('Jemanden einladen')} onClose={() => onClose()}><div className="stack">
    <Field label={t('Name')}><input className="input" value={f.name} maxLength={40} placeholder={f.role === 'wall' ? t('Tablet im Flur') : ''} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
    {u?.role !== 'wall' && <Field label={t('Rolle')} hint={HINT[f.role]}><select className="input" value={f.role} disabled={u?.id === me.id} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>{(['admin', 'member', 'guest', ...(u ? [] : ['wall'])] as Role[]).map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}</select></Field>}
    {f.role !== 'wall' && <Field label={u ? t('Neues Passwort (leer lassen, um es zu behalten)') : 'Start-Passwort'} hint={t('Mindestens 8 Zeichen. Kann die Person später ändern.')}><input className="input" type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>}
    {limited && <RoomPick ids={f.roomIds} set={(roomIds) => setF({ ...f, roomIds })} />}
    {f.role === 'guest' && <Field label={t('Zugang endet am')} hint={t('Leer lassen für unbegrenzt')}><input className="input" type="datetime-local" min={local(Date.now())} value={f.until} onChange={(e) => setF({ ...f, until: e.target.value })} /></Field>}
    <Button className="primary wide" disabled={!f.name.trim() || (!u && f.role !== 'wall' && f.password.length < 8)} onClick={save}>{u ? t('Speichern') : t('Weiter zum QR-Code')}</Button>
    {u && u.id !== me.id && <button className="btn danger wide" onClick={() => setDel(true)}>{ROLE[u.role]} entfernen</button>}
    {del && u && <Confirm title={`${u.name} entfernen?`} text={t('Alle Geräte dieser Person werden sofort abgemeldet. Dateien und Fotos bleiben auf dem Server liegen.')} yes={t('Entfernen')} onClose={() => setDel(false)} onYes={() => void attempt(async () => { await nido.del(`/api/users/${u.id}`); onClose(); }, t('Entfernt'))} />}
  </div></Sheet>;
}

export function People() {
  const users = useNido().snap!.users, sessions = useFetch<NidoSession[]>('/api/sessions?all=1', ['users']), [ed, setEd] = useState<NidoUser | null | undefined>(), [pair, setPair] = useState<[Pair, string] | null>(null);
  const row = (u: NidoUser) => <div key={u.id} className="row"><Avatar user={u} /><button className="grow plain" onClick={() => setEd(u)}><h3 className="clip">{u.name}</h3><p className="small dim">{ROLE[u.role]}{u.expiresAt ? t(' · bis {0}', new Date(u.expiresAt).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })) : ''}{u.role !== 'wall' && u.home ? t(' · zu Hause') : ''}</p></button><button className="icon-btn" aria-label={t('{0}: Gerät verbinden', u.name)} onClick={() => void attempt(async () => setPair([await nido.post<Pair>('/api/pair', { userId: u.id }), u.name]))}><QrCode size={19} /></button></div>;
  const walls = users.filter((u) => u.role === 'wall');
  return <><div className="head"><p className="dim">{t('Jede Person hat ein eigenes Konto und eigene Rechte.')}</p><button className="btn primary" onClick={() => setEd(null)}><UserPlus size={18} />{t('Einladen')}</button></div>
    <div className="card list">{users.filter((u) => u.role !== 'wall').map(row)}</div>
    {walls.length > 0 && <section><div className="sec"><h2>Wand-Tablets</h2></div><div className="card list">{walls.map(row)}</div></section>}
    <section><div className="sec"><h2>{t('Angemeldete Geräte')}</h2></div><div className="card list">{sessions.data?.map((s) => <div key={s.id} className="row"><MonitorSmartphone size={20} className="dim" /><div className="grow"><h3 className="clip">{s.deviceName}</h3><p className="small dim">{s.userName} · {s.current ? t('dieses Gerät') : when(s.lastSeen)}</p></div>{!s.current && <Button className="small danger" onClick={() => attempt(async () => { await nido.del(`/api/sessions/${s.id}`); sessions.refresh(); }, t('Abgemeldet'))}>{t('Abmelden')}</Button>}</div>) || <p className="dim">{sessions.error || t('Lädt …')}</p>}</div></section>
    {ed !== undefined && <UserSheet u={ed} onClose={(p) => { setEd(undefined); if (p) setPair(p); }} />}{pair && <PairSheet pair={pair[0]} name={pair[1]} onClose={() => { setPair(null); sessions.refresh(); }} />}</>;
}
