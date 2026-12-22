import { t, clockText } from '@nido/ui';
import { useState } from 'react';
import { Pencil, Play, Plus, Trash2, Workflow, X } from 'lucide-react';
import type { Automation, AutomationAction, Condition, DeviceCommand, DeviceState, NidoDevice, Snapshot, Trigger } from '@nido/shared';
import { Button, Empty, Field, Sheet, Toggle, attempt, nido, useNido, when } from '@nido/ui';

const DAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const KEYS: Array<[keyof DeviceState, string, 'bool' | 'num', string?]> = [['on', t('an'), 'bool'], ['open', t('offen'), 'bool'], ['motion', t('Bewegung'), 'bool'], ['water', t('Wasser'), 'bool'], ['locked', t('verschlossen'), 'bool'], ['temperature', t('Temperatur'), 'num', '°'], ['humidity', t('Luftfeuchte'), 'num', '%'], ['powerW', t('Leistung'), 'num', 'W'], ['battery', t('Batterie'), 'num', '%']];
const BOOL: Partial<Record<keyof DeviceState, [string, string]>> = { on: [t('geht an'), t('geht aus')], open: [t('geht auf'), t('geht zu')], motion: [t('sieht Bewegung'), t('sieht keine Bewegung mehr')], water: [t('meldet Wasser'), t('ist wieder trocken')], locked: [t('wird abgeschlossen'), t('wird aufgeschlossen')] };
const keysOf = (d?: NidoDevice) => KEYS.filter(([k]) => d && d.state[k] !== undefined);
const dev = (s: Snapshot, id: string) => s.devices.find((d) => d.id === id)?.name || t('Entferntes Gerät');

export function describe(s: Snapshot, x: Trigger | Condition | AutomationAction): string {
  if ('is' in x) return x.type === 'sun' ? (x.is === 'up' ? t('die Sonne scheint') : t('es dunkel ist')) : x.is === 'home' ? t('jemand zu Hause ist') : t('niemand zu Hause ist');
  switch (x.type) {
    case 'time': return 'at' in x ? t('um {0}', clockText(x.at)) + (x.days?.length && x.days.length < 7 ? ` (${[...x.days].sort((a, b) => (a || 7) - (b || 7)).map((d) => DAYS[d]).join(', ')})` : '') : t('es zwischen {0} und {1} ist', clockText(x.from), clockText(x.to));
    case 'sun': return `${x.event === 'sunset' ? t('Sonnenuntergang') : t('Sonnenaufgang')}${x.offsetMin ? (x.offsetMin < 0 ? t(' {0} Min. vorher', -x.offsetMin) : t(' {0} Min. danach', x.offsetMin)) : ''}`;
    case 'presence': return x.event === 'first-home' ? t('jemand kommt nach Hause') : t('alle sind weg');
    case 'online': return `${dev(s, x.deviceId)} ${x.online ? t('ist wieder erreichbar') : t('ist nicht mehr erreichbar')}`;
    case 'scene': return t('Szene „{0}“', s.scenes.find((c) => c.id === x.sceneId)?.name || t('gelöscht'));
    case 'delay': return x.seconds >= 60 ? t('{0} Min. warten', Math.round(x.seconds / 6) / 10) : t('{0} Sek. warten', x.seconds);
    case 'notify': return t('Meldung „{0}“', x.text);
    case 'device': {
      if ('command' in x) { const c = x.command; const d = dev(s, x.deviceId); return c.on === false ? t('{0} aus', d) : c.brightness ? t('{0} auf {1} %', d, c.brightness) : c.position !== undefined ? t('{0} auf {1} % öffnen', d, c.position) : c.targetTemp ? t('{0} auf {1}°', d, c.targetTemp) : c.lock === 'lock' ? t('{0} abschließen', d) : t('{0} an', d); }
      const k = KEYS.find((q) => q[0] === x.key); return k?.[2] === 'num' ? (x.op === '>' ? t('{0}: {1} über {2} {3}', dev(s, x.deviceId), k[1], x.value, k[3]) : t('{0}: {1} unter {2} {3}', dev(s, x.deviceId), k[1], x.value, k[3])) : `${dev(s, x.deviceId)} ${BOOL[x.key]?.[x.value ? 0 : 1] || ''}`;
    }
  }
}

function Pick({ s, value, onChange, filter }: { s: Snapshot; value: string; onChange: (id: string) => void; filter: (d: NidoDevice) => boolean }) {
  return <select className="input" aria-label={t('Gerät')} value={value} onChange={(e) => onChange(e.target.value)}><option value="">{t('Gerät wählen …')}</option>{s.devices.filter(filter).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>;
}
type DevRule = { type: 'device'; deviceId: string; key: keyof DeviceState; op: '==' | '!=' | '>' | '<'; value: boolean | number | string };
function DeviceRule({ s, x, set }: { s: Snapshot; x: DevRule; set: (x: DevRule) => void }) {
  const d = s.devices.find((q) => q.id === x.deviceId), ks = keysOf(d), k = KEYS.find((q) => q[0] === x.key), first = (id: string) => { const n = keysOf(s.devices.find((q) => q.id === id))[0]; return { ...x, deviceId: id, key: n?.[0] || 'on', op: n?.[2] === 'num' ? ('>' as const) : ('==' as const), value: n?.[2] === 'num' ? 25 : true }; };
  return <><Pick s={s} value={x.deviceId} onChange={(id) => set(first(id))} filter={(q) => keysOf(q).length > 0} />
    {d && ks.length > 1 && <select className="input" aria-label={t('Wert')} value={x.key} onChange={(e) => { const n = KEYS.find((q) => q[0] === e.target.value)!; set({ ...x, key: n[0], op: n[2] === 'num' ? '>' : '==', value: n[2] === 'num' ? 25 : true }); }}>{ks.map((q) => <option key={q[0]} value={q[0]}>{q[1]}</option>)}</select>}
    {d && (k?.[2] === 'num' ? <div className="row"><select className="input" aria-label={t('Vergleich')} value={x.op} onChange={(e) => set({ ...x, op: e.target.value as '>' })}><option value=">">{t('über')}</option><option value="<">{t('unter')}</option></select><input className="input num" type="number" aria-label={t('Grenze')} value={String(x.value)} onChange={(e) => set({ ...x, value: Number(e.target.value) })} /><span className="dim">{k[3]}</span></div> : <select className="input" aria-label={t('Zustand')} value={String(x.value)} onChange={(e) => set({ ...x, value: e.target.value === 'true' })}><option value="true">{BOOL[x.key]?.[0]}</option><option value="false">{BOOL[x.key]?.[1]}</option></select>)}</>;
}

function TriggerEdit({ s, x, set }: { s: Snapshot; x: Trigger; set: (x: Trigger) => void }) {
  if (x.type === 'time') return <><input className="input num" type="time" aria-label={t('Uhrzeit')} value={x.at} onChange={(e) => set({ ...x, at: e.target.value })} /><div className="days">{[1, 2, 3, 4, 5, 6, 0].map((d) => { const all = !x.days?.length, on = all || x.days!.includes(d); return <button type="button" key={d} aria-pressed={on} onClick={() => { const cur = all ? [0, 1, 2, 3, 4, 5, 6] : x.days!, n = on ? cur.filter((q) => q !== d) : [...cur, d]; set({ ...x, days: n.length === 7 || !n.length ? undefined : n }); }}>{DAYS[d]}</button>; })}</div></>;
  if (x.type === 'sun') return <div className="row"><select className="input" aria-label={t('Sonne')} value={x.event} onChange={(e) => set({ ...x, event: e.target.value as 'sunset' })}><option value="sunset">{t('Sonnenuntergang')}</option><option value="sunrise">{t('Sonnenaufgang')}</option></select><select className="input" aria-label={t('Versatz')} value={x.offsetMin || 0} onChange={(e) => set({ ...x, offsetMin: Number(e.target.value) })}>{[...new Set([-60, -30, -15, 0, 15, 30, 60, x.offsetMin || 0])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m ? t('{0} Min. {1}', Math.abs(m), m < 0 ? 'vorher' : 'danach') : t('genau dann')}</option>)}</select></div>;
  if (x.type === 'device') return <DeviceRule s={s} x={x} set={set} />;
  if (x.type === 'online') return <><Pick s={s} value={x.deviceId} onChange={(deviceId) => set({ ...x, deviceId })} filter={() => true} /><select className="input" aria-label={t('Zustand')} value={String(x.online)} onChange={(e) => set({ ...x, online: e.target.value === 'true' })}><option value="false">{t('ist nicht mehr erreichbar')}</option><option value="true">{t('ist wieder erreichbar')}</option></select></>;
  return <select className="input" aria-label={t('Anwesenheit')} value={x.event} onChange={(e) => set({ ...x, event: e.target.value as 'all-away' })}><option value="all-away">{t('alle sind weg')}</option><option value="first-home">{t('jemand kommt nach Hause')}</option></select>;
}
function ConditionEdit({ s, x, set }: { s: Snapshot; x: Condition; set: (x: Condition) => void }) {
  if (x.type === 'time') return <div className="row"><input className="input num" type="time" aria-label={t('Von')} value={x.from} onChange={(e) => set({ ...x, from: e.target.value })} /><span className="dim">{t('bis')}</span><input className="input num" type="time" aria-label={t('Bis')} value={x.to} onChange={(e) => set({ ...x, to: e.target.value })} /></div>;
  if (x.type === 'sun') return <select className="input" aria-label={t('Sonne')} value={x.is} onChange={(e) => set({ ...x, is: e.target.value as 'up' })}><option value="down">{t('es ist dunkel')}</option><option value="up">{t('es ist hell')}</option></select>;
  if (x.type === 'device') return <DeviceRule s={s} x={x} set={set} />;
  return <select className="input" aria-label={t('Anwesenheit')} value={x.is} onChange={(e) => set({ ...x, is: e.target.value as 'home' })}><option value="home">{t('jemand ist zu Hause')}</option><option value="away">{t('niemand ist zu Hause')}</option></select>;
}
function ActionEdit({ s, x, set }: { s: Snapshot; x: AutomationAction; set: (x: AutomationAction) => void }) {
  if (x.type === 'scene') return <select className="input" aria-label={t('Szene')} value={x.sceneId} onChange={(e) => set({ ...x, sceneId: e.target.value })}><option value="">{t('Szene wählen …')}</option>{s.scenes.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}</select>;
  if (x.type === 'delay') return <select className="input" aria-label={t('Dauer')} value={x.seconds} onChange={(e) => set({ ...x, seconds: Number(e.target.value) })}>{[5, 10, 30, 60, 120, 300, 600, 900, 1800, 3600].map((n) => <option key={n} value={n}>{n < 60 ? t('{0} Sekunden', n) : t('{0} Minuten', n / 60)}</option>)}</select>;
  if (x.type === 'notify') return <input className="input" aria-label={t('Text')} maxLength={200} placeholder={t('Die Waschmaschine ist fertig')} value={x.text} onChange={(e) => set({ ...x, text: e.target.value })} />;
  const d = s.devices.find((q) => q.id === x.deviceId), c = x.command, cap = d?.capabilities || [], cmd = (n: DeviceCommand) => set({ ...x, command: n });
  return <><Pick s={s} value={x.deviceId} onChange={(id) => { const q = s.devices.find((y) => y.id === id); set({ ...x, deviceId: id, command: q?.capabilities.includes('on') ? { on: true } : q?.capabilities.includes('position') ? { position: 0 } : q?.capabilities.includes('lock') ? { lock: 'lock' } : q?.capabilities.includes('targetTemp') ? { targetTemp: 20 } : { wake: true } }); }} filter={(q) => q.capabilities.some((y) => y !== 'snapshot')} />
    {cap.includes('on') && <select className="input" aria-label={t('Schalten')} value={String(c.on !== false)} onChange={(e) => cmd(e.target.value === 'true' ? { on: true } : { on: false })}><option value="true">einschalten</option><option value="false">ausschalten</option></select>}
    {cap.includes('brightness') && c.on !== false && <label className="row"><span className="small dim">{t('Helligkeit')}</span><input className="grow" type="range" min={1} max={100} value={c.brightness || 100} onChange={(e) => cmd({ ...c, brightness: Number(e.target.value) })} /><span className="num small">{c.brightness || 100} %</span></label>}
    {cap.includes('position') && <label className="row"><span className="small dim">{t('Öffnung')}</span><input className="grow" type="range" min={0} max={100} step={5} value={c.position ?? 0} onChange={(e) => cmd({ position: Number(e.target.value) })} /><span className="num small">{c.position ?? 0} %</span></label>}
    {cap.includes('targetTemp') && <label className="row"><span className="small dim">{t('Temperatur')}</span><input className="grow" type="range" min={5} max={30} step={0.5} value={c.targetTemp ?? 20} onChange={(e) => cmd({ ...c, targetTemp: Number(e.target.value) })} /><span className="num small">{c.targetTemp ?? 20}°</span></label>}
    {cap.includes('lock') && <p className="small dim">{t('Abläufe dürfen Türen nur abschließen, nie öffnen.')}</p>}</>;
}

const NEW_T: Array<[string, () => Trigger]> = [[t('Uhrzeit'), () => ({ type: 'time', at: '07:00' })], [t('Sonne'), () => ({ type: 'sun', event: 'sunset', offsetMin: 0 })], [t('Gerät'), () => ({ type: 'device', deviceId: '', key: 'on', op: '==', value: true })], [t('Verbindung'), () => ({ type: 'online', deviceId: '', online: false })], [t('Anwesenheit'), () => ({ type: 'presence', event: 'all-away' })]];
const NEW_C: Array<[string, () => Condition]> = [[t('Zeitraum'), () => ({ type: 'time', from: '18:00', to: '23:00' })], [t('Dunkelheit'), () => ({ type: 'sun', is: 'down' })], [t('Gerät'), () => ({ type: 'device', deviceId: '', key: 'on', op: '==', value: true })], [t('Anwesenheit'), () => ({ type: 'presence', is: 'home' })]];
const NEW_A: Array<[string, () => AutomationAction]> = [[t('Gerät'), () => ({ type: 'device', deviceId: '', command: { on: true } })], [t('Szene'), () => ({ type: 'scene', sceneId: '' })], [t('Warten'), () => ({ type: 'delay', seconds: 60 })], [t('Meldung'), () => ({ type: 'notify', text: '' })]];

function Part<T>({ title, hint, list, set, make, render }: { title: string; hint?: string; list: T[]; set: (l: T[]) => void; make: Array<[string, () => T]>; render: (x: T, set: (x: T) => void) => React.ReactNode }) {
  return <section className="part"><h3>{title}</h3>{hint && <p className="small dim">{hint}</p>}
    {list.map((x, i) => <div key={i} className="rule"><div className="stack tight grow">{render(x, (n) => set(list.map((q, j) => (j === i ? n : q))))}</div><button type="button" className="icon-btn" aria-label={t('Entfernen')} onClick={() => set(list.filter((_, j) => j !== i))}><X size={17} /></button></div>)}
    <div className="row wrap" style={{ gap: 8 }}>{make.map(([n, f]) => <button type="button" key={n} className="chip" onClick={() => set([...list, f()])}><Plus size={15} />{n}</button>)}</div></section>;
}
const ready = (x: object) => (!('deviceId' in x) || Boolean(x.deviceId)) && (!('sceneId' in x) || Boolean(x.sceneId)) && (!('text' in x) || Boolean(x.text)) && (!('at' in x) || Boolean(x.at));

function Editor({ a, onClose }: { a: Automation | null; onClose: () => void }) {
  const s = useNido().snap!, [name, setName] = useState(a?.name || ''), [it, setT] = useState<Trigger[]>(a?.triggers || []), [c, setC] = useState<Condition[]>(a?.conditions || []), [x, setX] = useState<AutomationAction[]>(a?.actions || []), ok = name.trim() && it.length && x.length && [...it, ...c, ...x].every(ready);
  const save = () => attempt(async () => { const body = { name, enabled: a?.enabled ?? true, triggers: it, conditions: c, actions: x }; if (a) await nido.patch(`/api/automations/${a.id}`, body); else await nido.post('/api/automations', body); onClose(); }, t('Ablauf gespeichert'));
  return <Sheet title={a ? t('Ablauf ändern') : t('Neuer Ablauf')} onClose={onClose}><div className="stack">
    <Field label={t('Name')}><input className="input" value={name} maxLength={60} placeholder={t('Licht am Abend')} onChange={(e) => setName(e.target.value)} /></Field>
    <Part title={t('Wenn')} hint={it.length > 1 ? t('Eins davon reicht') : undefined} list={it} set={setT} make={NEW_T} render={(q, set) => <TriggerEdit s={s} x={q} set={set} />} />
    <Part title={t('Aber nur, wenn')} hint={c.length > 1 ? t('Alle müssen stimmen') : c.length ? undefined : t('Ohne Bedingung läuft es immer')} list={c} set={setC} make={NEW_C} render={(q, set) => <ConditionEdit s={s} x={q} set={set} />} />
    <Part title={t('Dann')} hint={x.length > 1 ? t('Der Reihe nach') : undefined} list={x} set={setX} make={NEW_A} render={(q, set) => <ActionEdit s={s} x={q} set={set} />} />
    <Button className="primary wide" disabled={!ok} onClick={save}>{t('Speichern')}</Button>
    {a && <Button className="danger wide" onClick={() => attempt(async () => { await nido.del(`/api/automations/${a.id}`); onClose(); }, t('Ablauf gelöscht'))}><Trash2 size={17} />{t('Löschen')}</Button>}
  </div></Sheet>;
}

export function Automations() {
  const s = useNido().snap!, [ed, setEd] = useState<Automation | null | undefined>();
  return <><div className="head"><p className="dim">{t('Abläufe laufen auf dem Server, auch wenn keine App offen ist.')}</p><button className="btn primary" onClick={() => setEd(null)}><Plus size={18} />{t('Neuer Ablauf')}</button></div>
    {s.automations.length ? <div className="stack">{s.automations.map((a) => <article key={a.id} className="card"><div className="row"><div className="grow"><h2 className="clip">{a.name}</h2></div><Toggle on={a.enabled} label={a.name} onChange={(v) => void attempt(() => nido.patch(`/api/automations/${a.id}`, { enabled: v }))} /></div>
      <dl className="flow"><dt>{t('Wenn')}</dt><dd>{a.triggers.map((it) => describe(s, it)).join(' oder ')}</dd>{a.conditions.length > 0 && <><dt>{t('Nur wenn')}</dt><dd>{a.conditions.map((c) => describe(s, c)).join(' und ')}</dd></>}<dt>{t('Dann')}</dt><dd>{a.actions.map((x) => describe(s, x)).join(', dann ')}</dd></dl>
      <div className="row"><span className="grow small dim">{a.lastRun ? t('Zuletzt {0}{1}', when(a.lastRun), a.lastResult ? `: ${a.lastResult}` : '') : t('Noch nicht gelaufen')}</span><Button className="small" onClick={() => attempt(() => nido.post(`/api/automations/${a.id}/run`, {}), t('Gestartet'))}><Play size={15} />{t('Testen')}</Button><button className="btn small" onClick={() => setEd(a)}><Pencil size={15} />{t('Ändern')}</button></div></article>)}</div>
      : <Empty icon={<Workflow size={40} />} title={t('Noch kein Ablauf')} text={t('Zum Beispiel: Wenn die Sonne untergeht und jemand zu Hause ist, dann geht das Licht im Wohnzimmer an.')} />}
    {ed !== undefined && <Editor a={ed} onClose={() => setEd(undefined)} />}</>;
}
