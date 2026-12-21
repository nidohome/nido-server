import type { Automation, DeviceCommand, NidoDevice } from '@nido/shared';
import type { Lang } from '@nido/shared/i18n';
import type { Who } from '../core/auth.ts';
import type { Hub } from '../home/hub.ts';
import type { Automations } from '../home/automations.ts';
import { bad, errText } from '../core/util.ts';
import type { Completion, ToolCall } from './engine.ts';

/** Wer rechnet: das Modell hier oder eins auf einem gekoppelten Gerät */
export type Brain = (messages: object[], tools: object[]) => Promise<Completion>;
export interface AiAnswer { text: string; done: string[]; draft?: Automation }

const TOOLS = [
  { type: 'function', function: { name: 'control_device', description: 'Switch or adjust one device. Only set the fields that should change.', parameters: { type: 'object', properties: {
    device_id: { type: 'string' }, on: { type: 'boolean' }, brightness: { type: 'number', description: '1-100 %' }, color: { type: 'string', description: 'hex like #ff8800' },
    kelvin: { type: 'number', description: '2000 warm to 6500 cold' }, position: { type: 'number', description: 'blind/cover 0 closed to 100 open' }, target_temp: { type: 'number', description: '°C' },
    lock: { type: 'string', enum: ['lock', 'unlock'], description: 'lock or unlock a door lock. Nido itself decides what is allowed.' } }, required: ['device_id'] } } },
  { type: 'function', function: { name: 'run_scene', description: 'Run a saved scene.', parameters: { type: 'object', properties: { scene_id: { type: 'string' } }, required: ['scene_id'] } } },
  { type: 'function', function: { name: 'propose_automation', description: 'Prepare a new routine. It is NOT saved, the user confirms it afterwards.', parameters: { type: 'object', properties: {
    name: { type: 'string' }, triggers: { type: 'array', items: { type: 'object' } }, conditions: { type: 'array', items: { type: 'object' } }, actions: { type: 'array', items: { type: 'object' } } }, required: ['name', 'triggers', 'actions'] } } }
];

const ROUTINE_HELP = `Routine format:
triggers: {"type":"time","at":"HH:MM","days":[0-6, 0=Sunday]} | {"type":"sun","event":"sunrise"|"sunset","offsetMin":0} (offsetMin only if the user names minutes before (-) or after (+)) | {"type":"presence","event":"first-home"|"all-away"} | {"type":"device","deviceId":"…","key":"on"|"open"|"motion"|"water"|"locked"|"temperature"|"humidity","op":"=="|"!="|">"|"<","value":…}
conditions: {"type":"time","from":"HH:MM","to":"HH:MM"} | {"type":"sun","is":"up"|"down"} | {"type":"presence","is":"home"|"away"} | {"type":"device",…same as trigger}
actions: {"type":"device","deviceId":"…","command":{"on":true,"brightness":40}} | {"type":"scene","sceneId":"…"} | {"type":"delay","seconds":60} | {"type":"notify","text":"…"}`;

/** Bitten, eine Tür zu öffnen, beantwortet Nido selbst, ohne Modell: das kleine Modell erfindet sonst Gründe */
const OPEN_DOOR = /(?<!\p{L})(?:haus|garten|keller|terrassen|balkon|wohnungs|front|garage|garagen|hof|einfahrts|tür)?(?:tür|türe|tor|schloss|door|gate|lock)(?!\p{L}).{0,40}(?<!\p{L})(?:auf|öffne\p{L}*|entrieg\p{L}*|aufschließen|aufmachen|open|unlock)(?!\p{L})|(?<!\p{L})(?:öffne\p{L}*|entrieg\p{L}*|open|unlock)(?!\p{L}).{0,40}(?:haus|garten|keller|terrassen|balkon|wohnungs|front|garage|garagen|hof|einfahrts|tür)?(?:tür|türe|tor|schloss|door|gate|lock)(?!\p{L})/iu;

/** Will das Modell irgendwo eine Tür öffnen, direkt oder in einem Ablauf? Das macht Nido AI nie. */
function unlocks(call: ToolCall) {
  return /"lock"\s*:\s*"(unlock|latch)"/.test(call.function.arguments || '');
}

const state = (d: NidoDevice) => {
  const s = d.state, out: string[] = [];
  if (s.on !== undefined) out.push(s.on ? 'on' : 'off');
  if (s.brightness !== undefined && s.on) out.push(`${s.brightness}%`);
  if (s.position !== undefined) out.push(`position ${s.position}%`);
  if (s.temperature !== undefined) out.push(`${s.temperature}°C`);
  if (s.targetTemp !== undefined) out.push(`target ${s.targetTemp}°C`);
  if (s.locked !== undefined) out.push(s.locked ? 'locked' : 'unlocked');
  if (s.open !== undefined) out.push(s.open ? 'open' : 'closed');
  if (!d.online) out.push('offline');
  return out.join(', ');
};

/**
 * Nido AI fürs Zuhause: versteht Sätze, schaltet über die normalen Wege von Nido und legt Abläufe als Vorschlag an.
 * Es gelten dieselben Rechte wie in der App. Türen öffnen geht nie, abschließen schon.
 */
export class Assistant {
  private hub: Hub; private auto: Automations; private brain: () => Brain | null;
  constructor(hub: Hub, auto: Automations, brain: () => Brain | null) { this.hub = hub; this.auto = auto; this.brain = brain; }

  async ask(who: Who, raw: string, lang: Lang): Promise<AiAnswer> {
    const text = raw.trim().slice(0, 500), brain = this.brain();
    if (!text) throw bad('Was soll Nido tun?');
    if (!brain) throw bad('Nido AI ist noch nicht eingerichtet. Das geht in der Verwaltung unter „Nido AI“.');
    const snap = this.hub.snapshot(who.user), rooms = new Map(snap.rooms.map((r) => [r.id, r.name]));
    const now = new Date();
    const system = `You are Nido, the assistant of a private smart home. Answer in ${lang === 'en' ? 'English' : 'German (du, simple words)'}, short, one or two sentences.
Use the tools to act. Never invent device or scene ids, use only the ones listed. Only add details the user asked for. Do not invent times, offsets or extra devices.
Only switch a device whose type fits the request (a light request needs type light). If none fits, switch nothing and say which devices exist in that room.
If the user wants something to happen automatically or regularly, call propose_automation. Say that the routine still needs to be confirmed.
It is ${now.toLocaleString('de-DE', { weekday: 'long', hour: '2-digit', minute: '2-digit' })} (day ${now.getDay()}).
Rooms: ${snap.rooms.map((r) => r.name).join(', ') || 'none'}
Devices (id | name | type | room | state):
${snap.devices.map((d) => `${d.id} | ${d.name} | ${d.type} | ${rooms.get(d.roomId) || '-'} | ${state(d)}`).join('\n') || 'none'}
Scenes (id | name): ${snap.scenes.map((s) => `${s.id} | ${s.name}`).join('; ') || 'none'}
${ROUTINE_HELP}`;
    const messages: Array<Record<string, unknown>> = [{ role: 'system', content: system }, { role: 'user', content: text }];
    const done: string[] = []; let draft: Automation | undefined;
    const noDoor = { text: lang === 'en' ? 'For safety I don’t open doors. Please use the app with your PIN.' : 'Türen öffne ich aus Sicherheitsgründen nicht. Nimm dafür bitte die App mit deiner PIN.', done };
    if (OPEN_DOOR.test(text)) return noDoor;
    for (let round = 0; round < 4; round++) {
      const r = await brain(messages, TOOLS);
      if (!r.tool_calls.length) return { text: r.content || (done.length ? done.join(', ') : '…'), done, ...(draft ? { draft } : {}) };
      messages.push({ role: 'assistant', content: r.content || '', tool_calls: r.tool_calls });
      for (const call of r.tool_calls) {
        if (unlocks(call)) return noDoor;
        const result = await this.run(who, call, text).then((x) => { if (x.done) done.push(x.done); if (x.draft) draft = x.draft; return x.result; }, (e) => `Error: ${errText(e)}`);
        messages.push({ role: 'tool', tool_call_id: call.id, content: result });
      }
    }
    return { text: done.join(', ') || '…', done, ...(draft ? { draft } : {}) };
  }

  private async run(who: Who, call: ToolCall, asked: string): Promise<{ result: string; done?: string; draft?: Automation }> {
    let a: Record<string, unknown>;
    try { a = JSON.parse(call.function.arguments || '{}'); } catch { return { result: 'Error: arguments are not valid JSON' }; }
    if (call.function.name === 'control_device') {
      const d = this.hub.snapshot(who.user).devices.find((x) => x.id === a.device_id);
      if (!d) return { result: 'Error: unknown device_id' };
      const c: DeviceCommand = {};
      if (typeof a.on === 'boolean') c.on = a.on;
      if (typeof a.brightness === 'number') c.brightness = Math.round(Math.min(100, Math.max(1, a.brightness)));
      if (typeof a.color === 'string' && /^#[0-9a-f]{6}$/i.test(a.color)) c.color = a.color;
      if (typeof a.kelvin === 'number') c.kelvin = Math.round(a.kelvin);
      if (typeof a.position === 'number') c.position = Math.round(Math.min(100, Math.max(0, a.position)));
      if (typeof a.target_temp === 'number') c.targetTemp = a.target_temp;
      if (a.lock === 'lock') c.lock = 'lock';
      if (!Object.keys(c).length) return { result: 'Error: nothing to change' };
      // Kleine Modelle nehmen sonst irgendein Gerät im Raum, etwa die Kaffeemaschine für „Licht in der Küche“
      if (/licht|lampe|leuchte|light|lamp/i.test(asked) && d.type !== 'light' && d.type !== 'switch') return { result: `Error: ${d.name} is not a light. Do not switch it. Tell the user there is no light there.` };
      await this.hub.command(who, d.id, c);
      return { result: 'ok', done: d.name };
    }
    if (call.function.name === 'run_scene') {
      const s = this.hub.snapshot(who.user).scenes.find((x) => x.id === a.scene_id);
      if (!s) return { result: 'Error: unknown scene_id' };
      await this.hub.runScene(s.id, who);
      return { result: 'ok', done: s.name };
    }
    if (call.function.name === 'propose_automation') {
      // Kleine Modelle erfinden gern „30 Minuten vorher“: Versatz nur, wenn die Person Minuten oder vorher/nachher sagt
      const said = /\d|vor|nach|früh|spät|before|after|early|late/i.test(asked);
      const triggers = Array.isArray(a.triggers) ? a.triggers.map((t: Record<string, unknown>) => (t && t.type === 'sun' && !said ? { ...t, offsetMin: 0 } : t)) : a.triggers;
      const draft = this.auto.save({ name: a.name, triggers, conditions: a.conditions ?? [], actions: a.actions, enabled: true }, undefined, true);
      return { result: 'ok, shown to the user for confirmation', draft };
    }
    return { result: 'Error: unknown tool' };
  }
}
