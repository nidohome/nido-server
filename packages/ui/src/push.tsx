import { t } from './lang';
import { useEffect, useState } from 'react';
import { Bell, BellOff, Send, Trash2 } from 'lucide-react';
import type { Notification, PushDevice } from '@nido/shared';
import { nido } from '@nido/shared/client';
import { attempt, isNative } from './store';

type Level = Notification['level'];
const KEY = 'nido.push';
const LEVELS: Array<[Level, string, string]> = [['alarm', t('Alarm'), t('Türen, Rauch, Wasser')], ['warn', t('Wichtig'), t('Platten, Backups, Geräte offline')], ['info', t('Alles andere'), t('Updates, fertige Aufgaben')]];

/** Kann dieses Gerät Push-Mitteilungen bekommen, auch wenn Nido zu ist? */
export function pushSupport(): { ok: boolean; why: string } {
  if (isNative() && !('serviceWorker' in navigator)) return { ok: false, why: t('In dieser App meldet Nido sich, solange sie läuft. Mitteilungen bei geschlossener App gehen über den Browser oder die Web-App auf dem Home-Bildschirm.') };
  if (!window.isSecureContext) return { ok: false, why: t('Push geht nur über eine sichere Verbindung. Öffne Nido über https, zum Beispiel per Tailscale oder auf diesem Gerät über localhost.') };
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    const ios = /iPhone|iPad/.test(navigator.userAgent);
    return { ok: false, why: ios ? t('Auf dem iPhone: Nido in Safari öffnen, Teilen, „Zum Home-Bildschirm“. Von dort aus geöffnet kann Nido Mitteilungen schicken.') : t('Dieser Browser kann keine Push-Mitteilungen.') };
  }
  return { ok: true, why: '' };
}
const mine = () => localStorage.getItem(KEY) || '';
const deviceName = () => { const u = navigator.userAgent; return /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? t('Android') : /Electron/.test(u) ? t('Nido Desktop') : /Mac/.test(u) ? t('Mac') : /Windows/.test(u) ? 'Windows-PC' : t('Browser'); };

export async function enablePush(levels: Level[] = ['warn', 'alarm']) {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error(t('Mitteilungen sind in den Einstellungen des Browsers gesperrt'));
  const { key } = await nido.get<{ key: string }>('/api/push');
  const reg = await navigator.serviceWorker.register(nido.url('/api/push/sw.js'), { scope: '/' });
  await navigator.serviceWorker.ready;
  const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw }));
  const { id } = await nido.post<{ id: string }>('/api/push', { subscription: sub.toJSON(), name: deviceName(), levels });
  localStorage.setItem(KEY, id);
  return id;
}
export async function disablePush(id = mine()) {
  if (id) await nido.del(`/api/push/${id}`);
  if (id === mine()) { localStorage.removeItem(KEY); const reg = await navigator.serviceWorker?.getRegistration('/'); await (await reg?.pushManager.getSubscription())?.unsubscribe(); }
}
/** Mitteilung im System, solange Nido offen, aber nicht im Vordergrund ist. Für Geräte ohne Push, etwa die Desktop-App. */
export function showLocal(n: Notification) {
  if (!('Notification' in window) || Notification.permission !== 'granted' || !document.hidden || mine()) return;
  try { new Notification(n.level === 'alarm' ? t('Nido: Achtung') : t('Nido'), { body: n.text, tag: `n${n.id}` }); } catch {}
}

/** Karte „Mitteilungen“ für Verwaltung und Dashboard */
export function PushCard() {
  const [list, setList] = useState<PushDevice[] | null>(null), [busy, setBusy] = useState(false), sup = pushSupport(), id = mine();
  const load = () => nido.get<{ devices: PushDevice[] }>('/api/push').then((r) => setList(r.devices), () => setList([]));
  useEffect(() => { void load(); }, []);
  const here = list?.find((d) => d.id === id);
  const go = (fn: () => Promise<unknown>, done: string) => { setBusy(true); void attempt(fn, done).finally(() => { setBusy(false); void load(); }); };
  const local = !sup.ok && 'Notification' in window && window.isSecureContext !== false;
  return <section className="card stack" style={{ marginTop: 0 }}>
    <div className="row"><Bell size={20} style={{ color: 'var(--accent)' }} /><h2 className="grow">{t('Mitteilungen')}</h2>
      {sup.ok && (here ? <button className="btn small" disabled={busy} onClick={() => go(() => disablePush(), t('Dieses Gerät bekommt keine Mitteilungen mehr'))}><BellOff size={15} />{t('Aus')}</button>
        : <button className="btn small primary" disabled={busy} onClick={() => go(() => enablePush(), t('Mitteilungen sind an'))}>{t('Auf diesem Gerät an')}</button>)}
      {local && Notification.permission !== 'granted' && <button className="btn small" onClick={() => void Notification.requestPermission().then(() => setList((l) => l && [...l]))}>{t('Erlauben')}</button>}</div>
    <p className="small dim">{sup.ok ? t('Nido meldet sich auch, wenn es geschlossen ist, direkt über den Push-Dienst deines Browsers, ohne Umweg über einen Server von uns. Der Inhalt ist verschlüsselt.') : sup.why}</p>
    {list && list.length > 0 && <div className="list">{list.map((d) => <div key={d.id} className="stack tight">
      <div className="row"><div className="grow"><h3>{d.name}{d.id === id ? t(' (dieses Gerät)') : ''}</h3></div>
        <button className="icon-btn" aria-label={t('Probe senden')} onClick={() => go(() => nido.post(`/api/push/${d.id}/test`, {}), t('Probe geschickt'))}><Send size={16} /></button>
        <button className="icon-btn" aria-label={t('Entfernen')} onClick={() => go(() => disablePush(d.id), t('Entfernt'))}><Trash2 size={16} /></button></div>
      <div className="row wrap" style={{ gap: 8 }}>{LEVELS.map(([l, name, hint]) => <button key={l} type="button" className="chip" title={hint} aria-pressed={d.levels.includes(l)} onClick={() => go(() => nido.patch(`/api/push/${d.id}`, { levels: d.levels.includes(l) ? d.levels.filter((x) => x !== l) : [...d.levels, l] }), t('Gespeichert'))}>{name}</button>)}</div>
    </div>)}</div>}
  </section>;
}
