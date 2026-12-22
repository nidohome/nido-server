import type { Automation, Capability, DeviceCommand, DeviceState, DeviceType, DiscoveredDevice, HomeSettings, NidoDevice, NidoUser, Notification, Room, Scene, ServerEvent, Snapshot } from '@nido/shared';
import { kelvinToHex } from '@nido/shared/color';
import type { Auth, Who } from '../core/auth.ts';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import { Plugins } from './plugins.ts';
import { HttpError, bad, errText, forbidden, notFound, num, oneOf, str, uid } from '../core/util.ts';

export const TYPES: DeviceType[] = ['light', 'switch', 'plug', 'cover', 'lock', 'sensor', 'camera', 'climate', 'tv', 'vacuum', 'appliance', 'garden', 'energy', 'nas'];
const CAPS: Capability[] = ['on', 'brightness', 'color', 'kelvin', 'position', 'targetTemp', 'lock', 'latch', 'wake', 'snapshot'];

const DEFAULTS: HomeSettings = {
  theme: '', language: '', clock: '', dateStyle: '',
  homeName: 'Zuhause', city: 'Berlin', lat: 52.52, lon: 13.405, remoteLocks: false,
  storeEnabled: false, storeUrl: 'https://nidohome.org/store/catalog.json', backupPath: ''
};

export type Listener = (ev: ServerEvent, device?: NidoDevice) => void;

/** Kern: der einzige Ort, an dem Zustand, Logik und Rechte leben */
export class Hub {
  db: Db; auth: Auth; plugins: Plugins;
  private devices = new Map<string, NidoDevice>();
  private listeners = new Set<Listener>();
  private dirty = new Set<string>();
  private saveTimer: NodeJS.Timeout;
  /** Automationen hängen sich hier ein */
  onState: (d: NidoDevice, before: DeviceState, wasOnline: boolean) => void = () => {};
  /** Was dieser Server kann und womit er verknüpft ist */
  reach: () => Pick<Snapshot, 'modules' | 'services' | 'web' | 'link'> = () => ({ modules: ['home', 'storage'], services: [], web: [], link: null });
  onPresence: (event: 'first-home' | 'all-away') => void = () => {};

  constructor(cfg: Config, db: Db, auth: Auth) {
    this.db = db; this.auth = auth;
    for (const d of db.list<NidoDevice>('device')) this.devices.set(d.id, d);
    this.plugins = new Plugins(cfg, db, {
      devices: (i) => [...this.devices.values()].filter((d) => d.integration === i),
      state: (id, patch, online, error) => this.applyState(id, patch, online, error),
      address: (id, patch) => { const d = this.devices.get(id); if (d) { const n = { ...d, address: { ...d.address, ...patch } }; this.devices.set(id, n); this.dirty.add(id); } },
      changed: () => this.emit({ type: 'changed', what: 'plugins' }),
      notify: (t) => this.notify('warn', t)
    });
    // Zustände ändern sich oft; gespeichert wird gebündelt, das schont SD-Karten und NAS-Platten
    this.saveTimer = setInterval(() => this.flush(), 5000);
  }
  flush() {
    if (!this.dirty.size) return;
    this.db.tx(() => { for (const id of this.dirty) { const d = this.devices.get(id); if (d) this.db.put('device', d); } });
    this.dirty.clear();
  }
  close() { clearInterval(this.saveTimer); this.flush(); }

  subscribe(l: Listener) { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  emit(ev: ServerEvent, device?: NidoDevice) { for (const l of this.listeners) l(ev, device); }

  settings(): HomeSettings {
    const s = { ...DEFAULTS, ...this.db.get<Partial<HomeSettings>>('settings', {}) };
    // Ältere Fassungen haben die Adresse nidohome.io mitgespeichert. Die gehört nicht zu Nido.
    return /^https?:\/\/nidohome\.io\//.test(s.storeUrl) ? { ...s, storeUrl: DEFAULTS.storeUrl } : s;
  }
  setSettings(patch: Partial<HomeSettings>) { this.db.set('settings', { ...this.settings(), ...patch }); this.emit({ type: 'changed', what: 'settings' }); }

  // ---- Rechte ----
  canSee(u: NidoUser, d: NidoDevice) { return u.role === 'admin' || u.role === 'member' || u.roomIds.includes(d.roomId); }
  view(u: NidoUser, d: NidoDevice): NidoDevice {
    if (u.role === 'admin') return d;
    const { address: _address, ...rest } = d;
    return rest;
  }
  snapshot(u: NidoUser): Snapshot {
    const limited = u.role === 'guest' || u.role === 'wall';
    const devices = [...this.devices.values()].filter((d) => this.canSee(u, d)), ids = new Set(devices.map((d) => d.id));
    const s = this.settings();
    return {
      ...this.reach(),
      me: u,
      devices: devices.map((d) => this.view(u, d)),
      rooms: this.rooms().filter((r) => !limited || u.roomIds.includes(r.id)),
      // Gäste sehen nur Szenen, die ausschließlich ihre Räume betreffen
      scenes: this.scenes().filter((x) => !limited || (x.actions.length > 0 && x.actions.every((a) => ids.has(a.deviceId)))),
      automations: limited ? [] : this.automations(),
      users: u.role === 'admin' ? this.auth.users() : limited ? [u] : this.auth.users().map((x) => ({ ...x, roomIds: [], expiresAt: undefined, hasPin: x.id === u.id && x.hasPin })),
      notifications: limited ? [] : this.notifications(),
      settings: u.role === 'admin' ? s : { ...s, backupPath: '', storeUrl: '' }
    };
  }

  // ---- Geräte ----
  allDevices() { return [...this.devices.values()]; }
  device(id: string) { const d = this.devices.get(id); if (!d) throw notFound('Gerät nicht gefunden'); return d; }
  addDevice(integration: string, f: DiscoveredDevice, roomId = '', name?: string): NidoDevice {
    if (!this.plugins.has(integration)) throw bad('Diese Integration gibt es nicht');
    const id = `${integration}:${str(f.key, 'Geräte-Schlüssel', 120)}`;
    if (this.devices.has(id)) throw bad('Dieses Gerät ist schon hinzugefügt');
    if (roomId && !this.rooms().some((r) => r.id === roomId)) throw bad('Raum nicht gefunden');
    const d: NidoDevice = {
      id, name: str(name || f.name, 'Name', 80), roomId, type: oneOf(f.type, TYPES, 'Geräteart'), brand: str(f.brand || integration, 'Marke', 60),
      model: f.model ? String(f.model).slice(0, 80) : undefined, integration,
      capabilities: (Array.isArray(f.capabilities) ? f.capabilities : []).filter((c) => CAPS.includes(c)),
      state: f.state && typeof f.state === 'object' ? f.state : {}, online: true, favorite: false, address: f.address || {}, updatedAt: Date.now()
    };
    this.devices.set(id, d); this.db.put('device', d);
    this.plugins.devicesChanged(integration);
    this.emit({ type: 'device', data: d }, d);
    return d;
  }
  updateDevice(id: string, b: { name?: string; roomId?: string; favorite?: boolean; address?: Record<string, unknown> }) {
    const before = this.device(id), d = { ...before };
    if (b.name !== undefined) d.name = str(b.name, 'Name', 80);
    if (b.roomId !== undefined) { if (b.roomId && !this.rooms().some((r) => r.id === b.roomId)) throw bad('Raum nicht gefunden'); d.roomId = b.roomId; }
    if (b.favorite !== undefined) d.favorite = Boolean(b.favorite);
    if (b.address) d.address = { ...d.address, ...b.address };
    this.devices.set(id, d); this.db.put('device', d);
    if (b.address) this.plugins.devicesChanged(d.integration);
    // Wer den alten Raum sehen durfte, den neuen aber nicht, muss das Gerät verlieren
    if (d.roomId !== before.roomId) this.emit({ type: 'device-removed', id }, before);
    this.emit({ type: 'device', data: d }, d);
    return d;
  }
  removeDevice(id: string) {
    const d = this.device(id);
    this.devices.delete(id); this.dirty.delete(id); this.db.drop('device', id);
    for (const s of this.scenes()) if (s.actions.some((a) => a.deviceId === id)) this.db.put('scene', { ...s, actions: s.actions.filter((a) => a.deviceId !== id) });
    this.plugins.devicesChanged(d.integration);
    this.emit({ type: 'device-removed', id }, d);
    this.emit({ type: 'changed', what: 'scenes' });
  }
  applyState(id: string, patch: DeviceState, online = true, error?: string) {
    const d = this.devices.get(id);
    if (!d) return;
    const changed = d.online !== online || d.error !== error || (Object.keys(patch) as Array<keyof DeviceState>).some((k) => d.state[k] !== patch[k]);
    if (!changed) return;
    const next: NidoDevice = { ...d, state: { ...d.state, ...patch }, online, error, updatedAt: Date.now() };
    this.devices.set(id, next); this.dirty.add(id);
    this.emit({ type: 'device', data: next }, next);
    this.onState(next, d.state, d.online);
  }

  checkCommand(d: NidoDevice, raw: DeviceCommand): DeviceCommand {
    const c: DeviceCommand = {}, has = (x: Capability) => d.capabilities.includes(x);
    const need = (x: Capability, what: string) => { if (!has(x)) throw bad(`„${d.name}“ kann ${what} nicht`); };
    if (raw.on !== undefined) { need('on', 'Ein/Aus'); c.on = Boolean(raw.on); }
    // „Aus“ gewinnt: Helligkeit oder Farbe in einem Aus-Befehl schalten nichts ein
    if (c.on !== false) {
      if (raw.brightness !== undefined) { need('brightness', 'Helligkeit'); c.brightness = Math.round(num(raw.brightness, 'Helligkeit', 1, 100)); c.on = true; }
      if (raw.color !== undefined) {
        need('color', 'Farbe');
        if (typeof raw.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(raw.color)) throw bad('Ungültige Farbe');
        c.color = raw.color.toLowerCase(); c.on = true;
      } else if (raw.kelvin !== undefined) { need('kelvin', 'Weißtöne'); c.kelvin = Math.round(num(raw.kelvin, 'Farbtemperatur', 1000, 10000)); c.on = true; }
    }
    if (raw.position !== undefined) { need('position', 'Position'); c.position = Math.round(num(raw.position, 'Position', 0, 100)); }
    if (raw.targetTemp !== undefined) { need('targetTemp', 'Temperatur'); c.targetTemp = Math.round(num(raw.targetTemp, 'Temperatur', 5, 35) * 2) / 2; }
    if (raw.lock !== undefined) { c.lock = oneOf(raw.lock, ['lock', 'unlock', 'latch'] as const, 'Schloss-Befehl'); need(c.lock === 'latch' ? 'latch' : 'lock', c.lock === 'latch' ? 'Öffnen' : 'Verriegeln'); }
    if (raw.wake) { need('wake', 'Aufwecken'); c.wake = true; }
    if (!Object.keys(c).length) throw bad('Leerer Befehl');
    return c;
  }
  /** Schickt den Befehl los. Der Zustand ändert sich erst, wenn das Gerät geantwortet hat. */
  async send(d: NidoDevice, c: DeviceCommand) {
    try {
      const reported = await this.plugins.command(d, c);
      const p: DeviceState = {};
      if (c.on !== undefined) p.on = c.on;
      if (c.brightness !== undefined) p.brightness = c.brightness;
      if (c.color) { p.color = c.color; p.colorMode = 'color'; }
      if (c.kelvin) { p.kelvin = c.kelvin; p.color = kelvinToHex(c.kelvin); p.colorMode = 'temp'; }
      if (c.position !== undefined) p.position = c.position;
      if (c.targetTemp !== undefined) p.targetTemp = c.targetTemp;
      if (c.lock) p.locked = c.lock === 'lock';
      this.applyState(d.id, { ...p, ...(reported || {}) }, c.wake ? d.online : true);
    } catch (e) {
      const cur = this.devices.get(d.id);
      if (cur) this.applyState(d.id, {}, cur.online, errText(e));
      throw e instanceof HttpError ? e : new HttpError(502, errText(e));
    }
  }
  async command(who: Who, deviceId: string, raw: DeviceCommand, pin?: string) {
    const d = this.device(deviceId);
    if (!this.canSee(who.user, d)) throw notFound('Gerät nicht gefunden');
    const c = this.checkCommand(d, raw || {});
    if (c.lock === 'unlock' || c.lock === 'latch') {
      if (who.remote && !this.settings().remoteLocks) throw forbidden('Türen öffnen von unterwegs ist ausgeschaltet');
      try {
        // Am Wand-Tablet tippt eine Person aus dem Haushalt ihre eigene PIN ein
        if (who.user.role === 'wall') await this.auth.checkAnyPin(['admin', 'member'], pin, who.sessionId);
        else await this.auth.checkPin(who.user.id, pin);
      }
      catch (e) { if (pin) this.audit(who, 'Tür', `Abgelehnte PIN bei „${d.name}“`); throw e; }
    }
    await this.send(d, c);
    this.audit(who, 'Gerät', `${d.name}: ${describe(c)}`);
  }

  // ---- Räume, Szenen ----
  rooms() { return this.db.list<Room>('room'); }
  saveRoom(b: Partial<Room>, id?: string) {
    const old = id ? this.rooms().find((r) => r.id === id) : undefined;
    if (id && !old) throw notFound('Raum nicht gefunden');
    const r: Room = { id: id || uid(), name: str(b.name ?? old?.name, 'Name', 60), icon: str(b.icon ?? old?.icon ?? 'sofa', 'Symbol', 40), accent: b.accent ?? old?.accent };
    if (r.accent && !/^#[0-9a-f]{6}$/i.test(r.accent)) throw bad('Ungültige Farbe');
    this.db.put('room', r); this.emit({ type: 'changed', what: 'rooms' });
    return r;
  }
  deleteRoom(id: string) {
    if (!this.db.drop('room', id)) throw notFound('Raum nicht gefunden');
    for (const d of this.allDevices()) if (d.roomId === id) this.updateDevice(d.id, { roomId: '' });
    this.emit({ type: 'changed', what: 'rooms' });
  }
  scenes() { return this.db.list<Scene>('scene'); }
  saveScene(b: Partial<Scene>, id?: string) {
    const old = id ? this.scenes().find((s) => s.id === id) : undefined;
    if (id && !old) throw notFound('Szene nicht gefunden');
    const actions = b.actions ?? old?.actions ?? [];
    if (!Array.isArray(actions) || actions.length > 200) throw bad('Ungültige Szene');
    const s: Scene = {
      id: id || uid(), name: str(b.name ?? old?.name, 'Name', 60), icon: str(b.icon ?? old?.icon ?? 'sparkles', 'Symbol', 40), accent: str(b.accent ?? old?.accent ?? '#ffb367', 'Farbe', 9),
      actions: actions.map((a) => ({ deviceId: a.deviceId, command: this.safeCommand(a.deviceId, a.command) }))
    };
    this.db.put('scene', s); this.emit({ type: 'changed', what: 'scenes' });
    return s;
  }
  /** Szenen und Automationen dürfen abschließen, aber nie eine Tür öffnen: dafür gibt es die PIN */
  safeCommand(deviceId: string, c: DeviceCommand) {
    const out = this.checkCommand(this.device(deviceId), c || {});
    if (out.lock && out.lock !== 'lock') throw bad('Szenen und Automationen dürfen Türen nur abschließen, nicht öffnen');
    return out;
  }
  deleteScene(id: string) { if (!this.db.drop('scene', id)) throw notFound('Szene nicht gefunden'); this.emit({ type: 'changed', what: 'scenes' }); }
  async runScene(id: string, who?: Who) {
    const s = this.scenes().find((x) => x.id === id);
    if (!s) throw notFound('Szene nicht gefunden');
    const acts = s.actions.filter((a) => this.devices.has(a.deviceId));
    if (who && acts.some((a) => !this.canSee(who.user, this.device(a.deviceId)))) throw forbidden();
    const r = await Promise.allSettled(acts.map(async (a) => this.send(this.device(a.deviceId), this.safeCommand(a.deviceId, a.command))));
    if (who) this.audit(who, 'Szene', s.name);
    const failed = acts.filter((_, i) => r[i].status === 'rejected').map((a) => this.devices.get(a.deviceId)?.name);
    if (failed.length) throw new HttpError(502, `Nicht erreicht: ${failed.join(', ')}`);
  }
  automations() { return this.db.list<Automation>('automation'); }

  // ---- Anwesenheit ----
  private atHome() { return this.auth.users().some((u) => (u.role === 'admin' || u.role === 'member') && u.home); }
  anyoneHome() { return this.atHome(); }
  async setHome(userId: string, home: boolean) {
    const before = this.atHome();
    await this.auth.updateUser(userId, { home });
    const after = this.atHome();
    this.emit({ type: 'changed', what: 'users' });
    if (before !== after) this.onPresence(after ? 'first-home' : 'all-away');
  }

  // ---- Protokoll und Hinweise ----
  audit(who: Who | string, action: string, detail: string) {
    const sys = typeof who === 'string';
    this.db.run('INSERT INTO audit (at, user, action, detail, remote) VALUES (?,?,?,?,?)', Date.now(), sys ? who : who.user.name, action, detail.slice(0, 500), !sys && who.remote ? 1 : 0);
  }
  notify(level: Notification['level'], text: string) {
    const at = Date.now(), t = text.slice(0, 300);
    const r = this.db.run('INSERT INTO notifications (at, level, text) VALUES (?,?,?)', at, level, t);
    this.emit({ type: 'notification', data: { id: Number(r.lastInsertRowid), at, level, text: t } });
  }
  notifications() { return this.db.all<Notification>('SELECT * FROM notifications ORDER BY id DESC LIMIT 50').map((n) => ({ ...n })); }
}

function describe(c: DeviceCommand) {
  const p: string[] = [];
  if (c.lock) p.push({ lock: 'abgeschlossen', unlock: 'aufgeschlossen', latch: 'geöffnet' }[c.lock]);
  if (c.on !== undefined) p.push(c.on ? 'an' : 'aus');
  if (c.brightness !== undefined) p.push(`${c.brightness} %`);
  if (c.color) p.push(c.color);
  if (c.kelvin) p.push(`${c.kelvin} K`);
  if (c.position !== undefined) p.push(`Position ${c.position} %`);
  if (c.targetTemp !== undefined) p.push(`${c.targetTemp} °C`);
  if (c.wake) p.push('aufgeweckt');
  return p.join(', ');
}
