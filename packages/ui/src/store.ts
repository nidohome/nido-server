import { onFormat, setHomeFormat } from './format';
import { homeLang, lang, loadServerWords, t, tr } from './lang';
import { useSyncExternalStore } from 'react';
import type { DeviceCommand, DeviceState, HomeInfo, NidoDevice, ServerEvent, Snapshot } from '@nido/shared';
import { NidoError, nido } from '@nido/shared/client';
import { kelvinToHex } from '@nido/shared/color';
import { applyTheme } from './theme';
import { showLocal } from './push';

export type Status = 'loading' | 'server' | 'setup' | 'login' | 'ready' | 'offline';
export interface Toast { id: number; text: string; bad: boolean }
interface State { status: Status; online: boolean; info: HomeInfo | null; snap: Snapshot | null; toasts: Toast[]; note: string }

let state: State = { status: 'loading', online: false, info: null, snap: null, toasts: [], note: '' };
const listeners = new Set<() => void>();
const set = (p: Partial<State>) => { state = { ...state, ...p }; listeners.forEach((f) => f()); };

/** Installierte App (Android/iOS/Windows)? Dann kennt sie den Server noch nicht. */
export const isNative = () => location.protocol === 'file:' || Boolean((window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());

// Anderes Format gewählt: alles neu zeichnen, was Uhrzeit oder Datum zeigt
onFormat(() => set({}));

let toastId = 0;
export function toast(text: string, bad = false) {
  const id = ++toastId;
  set({ toasts: [...state.toasts.slice(-2), { id, text, bad }] });
  setTimeout(() => set({ toasts: state.toasts.filter((it) => it.id !== id) }), bad ? 5000 : 2800);
}
/** Führt etwas aus und zeigt Fehler verständlich an. Gibt true zurück, wenn es geklappt hat. */
export async function attempt(fn: () => Promise<unknown>, done?: string) {
  try { await fn(); if (done) toast(done); return true; }
  catch (e) { toast(e instanceof Error ? tr(e.message) : t('Das hat nicht geklappt'), true); return false; }
}

// ---- Zustand anzeigen, bevor das Gerät geantwortet hat; bei Fehler springt es zurück ----
const overlay = new Map<string, DeviceState>();
const flights = new Map<string, { next: DeviceCommand | null }>();
const preview = (c: DeviceCommand): DeviceState => ({
  ...(c.on !== undefined ? { on: c.on } : {}), ...(c.brightness !== undefined ? { brightness: c.brightness, on: true } : {}),
  ...(c.color ? { color: c.color, colorMode: 'color' as const, on: true } : {}), ...(c.kelvin ? { kelvin: c.kelvin, color: kelvinToHex(c.kelvin), colorMode: 'temp' as const, on: true } : {}),
  ...(c.position !== undefined ? { position: c.position } : {}), ...(c.targetTemp !== undefined ? { targetTemp: c.targetTemp } : {})
});
let raw: Snapshot | null = null;
// Meldungen kommen auf Deutsch vom Server und werden hier in die Sprache des Geräts gebracht
const said = (r: Snapshot): Snapshot => (lang === 'de' ? r : { ...r, notifications: r.notifications.map((n) => ({ ...n, text: tr(n.text) })) });
const render = () => { if (raw) { setHomeFormat(raw.settings.clock, raw.settings.dateStyle); const r = said(raw); set({ snap: overlay.size ? { ...r, devices: r.devices.map((d) => { const o = overlay.get(d.id); return o ? { ...d, state: { ...d.state, ...o } } : d; }) } : r }); } };

/** Regler schicken viele Werte. Immer nur ein Befehl je Gerät ist unterwegs, danach folgt der neueste Stand. */
export async function control(id: string, command: DeviceCommand): Promise<boolean> {
  overlay.set(id, { ...overlay.get(id), ...preview(command) }); render();
  const f = flights.get(id);
  if (f) {
    const n: DeviceCommand = { ...f.next, ...command };
    if (command.color) delete n.kelvin; if (command.kelvin) delete n.color;
    if (command.on === false) { delete n.brightness; delete n.color; delete n.kelvin; }
    f.next = n;
    return true;
  }
  const me: { next: DeviceCommand | null } = { next: command }; flights.set(id, me);
  let ok = true;
  while (me.next) {
    const c = me.next; me.next = null;
    try { await nido.command(id, c); ok = true; } catch (e) { ok = false; if (!me.next) toast(e instanceof Error ? e.message : t('Das Gerät antwortet nicht'), true); }
  }
  flights.delete(id); overlay.delete(id); render();
  return ok;
}
/** Türen: nie vorab anzeigen. Liefert 'pin', wenn der Server eine PIN verlangt. */
export async function lockCommand(id: string, lock: 'lock' | 'unlock' | 'latch', pin?: string): Promise<'ok' | 'pin' | string> {
  try { await nido.command(id, { lock }, pin); return 'ok'; }
  catch (e) { return e instanceof NidoError && e.needsPin && !pin ? 'pin' : e instanceof Error ? e.message : t('Das Schloss antwortet nicht'); }
}

const extra = new Set<(ev: ServerEvent) => void>();
export function onEvent(fn: (ev: ServerEvent) => void) { extra.add(fn); return () => { extra.delete(fn); }; }
nido.onState((online) => set({ online }));
nido.on((ev) => {
  if (ev.type === 'snapshot') { raw = ev.data; render(); if (state.status !== 'ready') set({ status: 'ready' }); }
  else if (ev.type === 'device' && raw) {
    const has = raw.devices.some((d) => d.id === ev.data.id);
    raw = { ...raw, devices: has ? raw.devices.map((d): NidoDevice => (d.id === ev.data.id ? ev.data : d)) : [...raw.devices, ev.data] }; render();
  } else if (ev.type === 'device-removed' && raw) { raw = { ...raw, devices: raw.devices.filter((d) => d.id !== ev.id) }; render(); }
  else if (ev.type === 'notification' && raw) { raw = { ...raw, notifications: [ev.data, ...raw.notifications] }; render(); toast(tr(ev.data.text), ev.data.level !== 'info'); showLocal({ ...ev.data, text: tr(ev.data.text) }); }
  else if (ev.type === 'bye') { raw = null; set({ status: 'login', snap: null, note: ev.reason }); }
  extra.forEach((f) => f(ev));
});

let bootTimer: ReturnType<typeof setTimeout> | undefined;
export async function boot() {
  clearTimeout(bootTimer);
  const pair = /#pair=([A-Z0-9]+)/i.exec(location.hash)?.[1];
  if (pair) history.replaceState(null, '', location.pathname + location.search);
  if (isNative() && !nido.base) { set({ status: 'server' }); return; }
  try {
    const info = await nido.info(); set({ info }); applyTheme(info.theme); homeLang(info.lang); await loadServerWords();
    if (!info.setupDone) { set({ status: 'setup' }); return; }
    if (pair) { try { await nido.claim(pair); } catch (e) { set({ status: 'login', note: (e as Error).message }); return; } }
    raw = await nido.get<Snapshot>('/api/snapshot'); await nido.ensureMediaKey(); render(); set({ status: 'ready' }); nido.connect();
  } catch (e) {
    if (e instanceof NidoError && e.status === 401) set({ status: 'login' });
    else { if (!state.snap) set({ status: 'offline' }); bootTimer = setTimeout(boot, 4000); }
  }
}
export async function signIn(fn: () => Promise<unknown>) { await fn(); set({ note: '' }); await boot(); }
export async function signOut() { await nido.logout().catch(() => {}); raw = null; set({ status: 'login', snap: null, note: '' }); }
export async function pickServer(address: string) {
  let a = address.trim().replace(/\/+$/, ''); if (!/^https?:\/\//i.test(a)) a = `http://${a}`;
  if (!/:\d+$/.test(a) && a.startsWith('http://')) a += ':8080';
  const i = await fetch(`${a}/api/info`, { headers: { 'X-Nido': '1' }, signal: AbortSignal.timeout(5000) }).then((r) => r.json() as Promise<HomeInfo>).catch(() => null);
  if (!i?.protocol) throw new Error(t('Dort antwortet kein Nido Server'));
  nido.setServer(a); await boot();
}
export function forgetServer() { nido.disconnect(); nido.token = ''; nido.setServer(''); raw = null; set({ status: 'server', snap: null }); }
/** Sucht den Server in den üblichen Heimnetzen. Es werden nur Adressen im eigenen Netz gefragt. */
export async function findServer(): Promise<string[]> {
  const found: string[] = [], all = ['nido.local', ...['192.168.178', '192.168.0', '192.168.1', '192.168.2', '10.0.0'].flatMap((n) => Array.from({ length: 254 }, (_, i) => `${n}.${i + 1}`))];
  let next = 0; const end = Date.now() + 20000;
  await Promise.all(Array.from({ length: 60 }, async () => {
    while (next < all.length && !found.length && Date.now() < end) {
      const h = all[next++];
      try { const r = await fetch(`http://${h}:8080/api/info`, { headers: { 'X-Nido': '1' }, signal: AbortSignal.timeout(1200) }); if (((await r.json()) as HomeInfo).protocol) found.push(`http://${h}:8080`); } catch {}
    }
  }));
  return found;
}

export function useNido() { return useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, () => state); }
export const getNido = () => state;
