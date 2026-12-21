import type { Automation, AutomationAction, Condition, DeviceState, NidoDevice, Trigger } from '@nido/shared';
import { sunAltitude, sunTimes } from '@nido/shared/sun';
import type { Hub } from './hub.ts';
import { bad, errText, notFound, num, obj, oneOf, str, uid } from '../core/util.ts';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const KEYS = ['on', 'brightness', 'position', 'temperature', 'humidity', 'battery', 'powerW', 'locked', 'open', 'motion', 'water', 'targetTemp'] as const;

/** „Wenn … dann …“. Läuft im Server, also auch wenn kein Handy und kein Tablet an ist. */
export class Automations {
  private hub: Hub; private timer: NodeJS.Timeout; private lastMinute: string;
  private running = new Set<string>();
  private recent = new Map<string, number[]>();
  now: () => Date;

  constructor(hub: Hub, now: () => Date = () => new Date()) {
    this.hub = hub; this.now = now;
    this.lastMinute = minuteKey(now());
    this.timer = setInterval(() => this.tick(), 1000);
    hub.onState = (d, before, wasOnline) => this.deviceChanged(d, before, wasOnline);
    hub.onPresence = (event) => this.fire((t) => t.type === 'presence' && t.event === event);
  }
  stop() { clearInterval(this.timer); }

  tick() {
    const now = this.now(), key = minuteKey(now);
    if (key === this.lastMinute) return;
    this.lastMinute = key;
    const hm = hhmm(now), day = now.getDay(), s = this.hub.settings(), sun = sunTimes(now, s.lat, s.lon);
    this.fire((t) => {
      if (t.type === 'time') return t.at === hm && (!t.days?.length || t.days.includes(day));
      if (t.type !== 'sun') return false;
      const base = sun[t.event];
      return base !== null && minuteKey(new Date(base.getTime() + (t.offsetMin || 0) * 60000)) === key;
    });
  }
  private deviceChanged(d: NidoDevice, before: DeviceState, wasOnline: boolean) {
    this.fire((t) => {
      if (t.type === 'online') return t.deviceId === d.id && wasOnline !== d.online && d.online === t.online;
      // Nur beim Übergang auslösen, nicht bei jeder Meldung, die den Wert schon hat
      return t.type === 'device' && t.deviceId === d.id && compare(d.state[t.key], t.op, t.value) && !compare(before[t.key], t.op, t.value);
    });
  }
  private fire(match: (t: Trigger) => boolean) {
    for (const a of this.hub.automations()) if (a.enabled && a.triggers.some(match) && a.conditions.every((c) => this.holds(c))) void this.run(a);
  }
  holds(c: Condition): boolean {
    if (c.type === 'time') { const n = hhmm(this.now()); return c.from <= c.to ? n >= c.from && n < c.to : n >= c.from || n < c.to; }
    if (c.type === 'sun') { const s = this.hub.settings(); return sunAltitude(this.now(), s.lat, s.lon) > -0.833 === (c.is === 'up'); }
    if (c.type === 'presence') return this.hub.anyoneHome() === (c.is === 'home');
    const d = this.hub.allDevices().find((x) => x.id === c.deviceId);
    return d !== undefined && compare(d.state[c.key], c.op, c.value);
  }

  async run(a: Automation) {
    if (this.running.has(a.id)) return;
    // Schleifenschutz: zwei Automationen können sich sonst gegenseitig endlos auslösen
    const t = Date.now(), runs = (this.recent.get(a.id) || []).filter((x) => t - x < 60000);
    if (runs.length >= 10) return this.disable(a, 'Angehalten: mehr als 10 Auslösungen pro Minute');
    this.recent.set(a.id, [...runs, t]);
    this.running.add(a.id);
    const errors: string[] = [];
    try {
      for (const x of a.actions) {
        try {
          if (x.type === 'delay') await new Promise((r) => setTimeout(r, x.seconds * 1000));
          else if (x.type === 'notify') this.hub.notify('info', x.text);
          else if (x.type === 'scene') await this.hub.runScene(x.sceneId);
          else await this.hub.send(this.hub.device(x.deviceId), this.hub.safeCommand(x.deviceId, x.command));
        } catch (e) { errors.push(errText(e)); }
      }
    } finally { this.running.delete(a.id); }
    const cur = this.hub.automations().find((x) => x.id === a.id);
    if (cur) this.hub.db.put('automation', { ...cur, lastRun: t, lastResult: errors.join(' · ') || 'ok' });
    this.hub.audit('Automation', 'Automation', `${a.name}${errors.length ? ` (Fehler: ${errors.join(', ')})` : ''}`);
    this.hub.emit({ type: 'changed', what: 'automations' });
  }
  private disable(a: Automation, why: string) {
    this.hub.db.put('automation', { ...a, enabled: false, lastResult: why });
    this.hub.notify('warn', `Automation „${a.name}“: ${why}`);
    this.hub.emit({ type: 'changed', what: 'automations' });
  }

  /** check = nur prüfen, nicht speichern. So kann Nido AI einen Vorschlag zeigen, der sich sicher speichern lässt. */
  save(raw: unknown, id?: string, check = false): Automation {
    const b = obj(raw), old = id ? this.hub.automations().find((a) => a.id === id) : undefined;
    if (id && !old) throw notFound('Automation nicht gefunden');
    const list = (v: unknown, name: string, min: number) => {
      if (!Array.isArray(v) || v.length < min || v.length > 50) throw bad(`${name} fehlt oder ist zu lang`);
      return v.map(obj);
    };
    const dev = (x: Record<string, unknown>) => this.hub.device(str(x.deviceId, 'Gerät')).id;
    const cmp = (x: Record<string, unknown>) => {
      if (!['boolean', 'number', 'string'].includes(typeof x.value)) throw bad('Vergleichswert fehlt');
      return { deviceId: dev(x), key: oneOf(x.key, KEYS, 'Wert'), op: oneOf(x.op, ['==', '!=', '>', '<'] as const, 'Vergleich'), value: x.value as boolean | number | string };
    };
    const time = (v: unknown) => { const s = str(v, 'Uhrzeit', 5); if (!TIME.test(s)) throw bad('Uhrzeit bitte als HH:MM'); return s; };
    const a: Automation = {
      id: id || uid(), name: str(b.name ?? old?.name, 'Name', 80), enabled: b.enabled === undefined ? (old?.enabled ?? true) : Boolean(b.enabled),
      triggers: list(b.triggers ?? old?.triggers, 'Auslöser', 1).map((x): Trigger => {
        switch (x.type) {
          case 'time': return { type: 'time', at: time(x.at), days: Array.isArray(x.days) ? x.days.map((d) => num(d, 'Wochentag', 0, 6)) : undefined };
          case 'sun': return { type: 'sun', event: oneOf(x.event, ['sunrise', 'sunset'] as const, 'Sonne'), offsetMin: x.offsetMin === undefined ? 0 : num(x.offsetMin, 'Versatz', -720, 720) };
          case 'online': return { type: 'online', deviceId: dev(x), online: Boolean(x.online) };
          case 'presence': return { type: 'presence', event: oneOf(x.event, ['first-home', 'all-away'] as const, 'Anwesenheit') };
          case 'device': return { type: 'device', ...cmp(x) };
          default: throw bad('Unbekannter Auslöser');
        }
      }),
      conditions: list(b.conditions ?? old?.conditions ?? [], 'Bedingungen', 0).map((x): Condition => {
        switch (x.type) {
          case 'time': return { type: 'time', from: time(x.from), to: time(x.to) };
          case 'sun': return { type: 'sun', is: oneOf(x.is, ['up', 'down'] as const, 'Sonne') };
          case 'presence': return { type: 'presence', is: oneOf(x.is, ['home', 'away'] as const, 'Anwesenheit') };
          case 'device': return { type: 'device', ...cmp(x) };
          default: throw bad('Unbekannte Bedingung');
        }
      }),
      actions: list(b.actions ?? old?.actions, 'Aktionen', 1).map((x): AutomationAction => {
        switch (x.type) {
          case 'device': { const deviceId = dev(x); return { type: 'device', deviceId, command: this.hub.safeCommand(deviceId, x.command as object) }; }
          case 'scene': {
            const sceneId = str(x.sceneId, 'Szene');
            if (!this.hub.scenes().some((s) => s.id === sceneId)) throw bad('Szene nicht gefunden');
            return { type: 'scene', sceneId };
          }
          case 'delay': return { type: 'delay', seconds: num(x.seconds, 'Wartezeit', 1, 3600) };
          case 'notify': return { type: 'notify', text: str(x.text, 'Text', 200) };
          default: throw bad('Unbekannte Aktion');
        }
      }),
      lastRun: old?.lastRun, lastResult: old?.lastResult
    };
    if (check) return a;
    this.hub.db.put('automation', a);
    this.hub.emit({ type: 'changed', what: 'automations' });
    return a;
  }
  remove(id: string) {
    if (!this.hub.db.drop('automation', id)) throw notFound('Automation nicht gefunden');
    this.hub.emit({ type: 'changed', what: 'automations' });
  }
}

export function compare(v: unknown, op: string, want: unknown) {
  if (v === undefined || v === null) return false;
  if (op === '==') return v === want;
  if (op === '!=') return v !== want;
  return op === '>' ? Number(v) > Number(want) : Number(v) < Number(want);
}
const p2 = (n: number) => String(n).padStart(2, '0');
const hhmm = (d: Date) => `${p2(d.getHours())}:${p2(d.getMinutes())}`;
const minuteKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()} ${hhmm(d)}`;
