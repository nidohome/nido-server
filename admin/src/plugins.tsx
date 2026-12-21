import { useState } from 'react';
import { Puzzle, Upload } from 'lucide-react';
import type { DiscoveredDevice, PluginInfo, PluginManifest, StorageSource } from '@nido/shared';
import { Button, Confirm, Field, Sheet, Toggle, attempt, nido, toast, useFetch, useNido } from '@nido/ui';

const PERM: Record<string, string> = { network: 'Netzwerk', 'storage:read': 'Dateien lesen', 'storage:write': 'Dateien schreiben', bluetooth: 'Bluetooth' };
type Act = { name: string; title: string; button: string; text: string; fields: Array<[string, string, string?]>; adds?: boolean };
/** Was sich bei den mitgelieferten Erweiterungen von Hand anstoßen lässt */
const ACTIONS: Record<string, Act[]> = {
  bluetooth: [{ name: 'pair', title: 'Hue-Lampen per Bluetooth', button: 'Lampen koppeln', text: 'Die Lampe muss nah am Server sein, meist im selben Raum. Mach sie vorher in der Hue-App sichtbar (Einstellungen, Sprachassistenten, Amazon Alexa oder Google Home) oder schalte sie aus und wieder ein. Die Suche dauert etwa 10 Sekunden.', fields: [], adds: true }],
  hue: [{ name: 'pair', title: 'Hue Bridge koppeln', button: 'Bridge koppeln', text: 'Drück zuerst den runden Knopf auf der Bridge und tippe dann innerhalb von 30 Sekunden auf Koppeln.', fields: [] }],
  matter: [{ name: 'commission', title: 'Matter-Gerät koppeln', button: 'Gerät koppeln', text: 'Der Code steht auf dem Gerät oder in der Anleitung: 11 oder 21 Ziffern, oder der Text unter dem QR-Code (MT:…).', fields: [['code', 'Matter-Code', 'MT:… oder 1234-567-8901']], adds: true }],
  wiz: [{ name: 'probe', title: 'WiZ per Adresse', button: 'Per IP hinzufügen', text: 'Falls die Suche eine Lampe nicht findet.', fields: [['ip', 'IP-Adresse', '192.168.178.40']], adds: true }],
  shelly: [{ name: 'probe', title: 'Shelly per Adresse', button: 'Per IP hinzufügen', text: 'Falls die Suche ein Gerät nicht findet.', fields: [['ip', 'IP-Adresse', '192.168.178.41']], adds: true }],
  nas: [{ name: 'create', title: 'NAS hinzufügen', button: 'NAS hinzufügen', text: 'Mit der MAC-Adresse kann Nido das NAS aufwecken. Sie steht in der Oberfläche des NAS unter Netzwerk.', fields: [['name', 'Name', 'NAS'], ['ip', 'IP-Adresse', '192.168.178.20'], ['mac', 'MAC-Adresse', '00:11:32:aa:bb:cc']], adds: true }],
  webhook: [{ name: 'create', title: 'Eigenes Gerät', button: 'Gerät anlegen', text: 'Nido ruft beim Ein- und Ausschalten je eine Adresse auf.', fields: [['name', 'Name'], ['onUrl', 'Adresse für An', 'http://…'], ['offUrl', 'Adresse für Aus', 'http://…']], adds: true }]
};

function ActionSheet({ p, a, onClose }: { p: PluginInfo; a: Act; onClose: () => void }) {
  const rooms = useNido().snap!.rooms, sources = useFetch<StorageSource[]>(p.id === 'nas' ? '/api/storage' : null), [v, setV] = useState<Record<string, string>>({}), [room, setRoom] = useState('');
  const go = () => attempt(async () => {
    const { result } = await nido.post<{ result: unknown }>(`/api/plugins/${p.id}/action/${a.name}`, v);
    if (a.adds) { const l = (Array.isArray(result) ? result : [result]) as DiscoveredDevice[]; for (const d of l) await nido.post('/api/devices', { integration: p.id, device: d, roomId: room, name: v.name || d.name }); toast(l.length === 1 ? `${v.name || l[0].name} hinzugefügt` : `${l.length} Geräte hinzugefügt`); } else toast('Gekoppelt. Jetzt kannst du nach Geräten suchen.');
    onClose();
  });
  return <Sheet title={a.title} onClose={onClose}><div className="stack"><p className="dim">{a.text}</p>
    {a.fields.map(([k, label, ph]) => <Field key={k} label={label}><input className="input" value={v[k] || ''} placeholder={ph} autoComplete="off" onChange={(e) => setV({ ...v, [k]: e.target.value })} /></Field>)}
    {sources.data && sources.data.length > 0 && <Field label="Speicherplatz anzeigen von"><select className="input" value={v.sourceId || ''} onChange={(e) => setV({ ...v, sourceId: e.target.value })}><option value="">Nicht anzeigen</option>{sources.data.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>}
    {a.adds && <Field label="Raum"><select className="input" value={room} onChange={(e) => setRoom(e.target.value)}><option value="">Ohne Raum</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>}
    <Button className="primary wide" busyText="Einen Moment …" onClick={go}>{a.adds ? 'Hinzufügen' : 'Koppeln'}</Button></div></Sheet>;
}

function ConfigSheet({ p, onClose }: { p: PluginInfo; onClose: () => void }) {
  const [v, setV] = useState<Record<string, unknown>>(() => Object.fromEntries((p.config || []).map((f) => [f.key, p.values?.[f.key] ?? f.default ?? (f.type === 'boolean' ? false : '')])));
  return <Sheet title={p.name} onClose={onClose}><div className="stack">
    {p.config!.map((f) => f.type === 'boolean' ? <div key={f.key} className="row"><span className="grow">{f.label}</span><Toggle on={Boolean(v[f.key])} label={f.label} onChange={(x) => setV({ ...v, [f.key]: x })} /></div> : <Field key={f.key} label={f.label} hint={f.hint}><input className="input" type={f.type} autoComplete="off" value={String(v[f.key] ?? '')} onChange={(e) => setV({ ...v, [f.key]: f.type === 'number' ? Number(e.target.value) : e.target.value })} /></Field>)}
    <Button className="primary wide" onClick={() => attempt(async () => { await nido.patch(`/api/plugins/${p.id}`, { values: v }); onClose(); }, 'Gespeichert')}>Speichern</Button></div></Sheet>;
}

type Pkg = { manifest: PluginManifest; raw: unknown };
type StoreEntry = { id: string; name: string; version: string; author: string; description?: string; permissions?: string[]; installedVersion?: string };
export function Plugins() {
  const { data, error, refresh } = useFetch<PluginInfo[]>('/api/plugins', ['plugins']), settings = useNido().snap!.settings, store = useFetch<StoreEntry[]>(settings.storeEnabled ? '/api/store' : null);
  const [conf, setConf] = useState<PluginInfo | null>(null), [act, setAct] = useState<[PluginInfo, Act] | null>(null), [pkg, setPkg] = useState<Pkg | null>(null), [del, setDel] = useState<PluginInfo | null>(null), [inst, setInst] = useState<StoreEntry | null>(null);
  const pick = (f?: File) => f && attempt(async () => { let raw: unknown; try { raw = JSON.parse(await f.text()); } catch { throw new Error('Das ist kein Nido-Plugin'); } const r = await nido.post<{ manifest: PluginManifest }>('/api/plugins/inspect', raw); setPkg({ manifest: r.manifest, raw }); });
  const status = (p: PluginInfo) => !p.enabled ? <span className="badge">Aus</span> : p.status === 'running' ? <span className="badge ok">Läuft</span> : p.status === 'crashed' ? <span className="badge bad">Fehler</span> : <span className="badge warm">Startet</span>;
  const perms = (l: string[] = []) => l.length ? `Darf nutzen: ${l.map((x) => PERM[x] || x).join(', ')}` : 'Braucht keine Rechte';
  return <><div className="head"><p className="dim">Jede Erweiterung läuft für sich. Stürzt eine ab, läuft der Rest weiter.</p><label className="btn"><Upload size={18} />Datei installieren<input type="file" accept=".json,.nido" hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} /></label></div>
    {error && <p className="err">{error}</p>}
    <div className="cards">{data?.map((p) => <article key={p.id} className="card stack tight"><div className="row"><div className="grow"><h2 className="clip">{p.name}</h2></div>{status(p)}<Toggle on={p.enabled} label={p.name} onChange={(on) => void attempt(async () => { await nido.patch(`/api/plugins/${p.id}`, { enabled: on }); refresh(); })} /></div>
      <p className="small dim">{p.description}</p>{p.enabled && p.error && <p className="small err">{p.error}</p>}<p className="small faint">{perms(p.permissions)} · {p.version}{!p.builtin && ` · ${p.author}`}</p>
      <div className="row wrap" style={{ marginTop: 'auto', paddingTop: 8, gap: 8 }}>{p.enabled && ACTIONS[p.id]?.map((a) => <button key={a.name} className="btn small" onClick={() => setAct([p, a])}>{a.button}</button>)}{Boolean(p.config?.length) && <button className="btn small" onClick={() => setConf(p)}>Einstellen</button>}{!p.builtin && <button className="btn small danger" onClick={() => setDel(p)}>Entfernen</button>}</div></article>)}</div>
    <section><div className="sec"><h2>Store</h2><Toggle on={settings.storeEnabled} label="Store" onChange={(storeEnabled) => void attempt(() => nido.patch('/api/settings', { storeEnabled }))} /></div>
      {!settings.storeEnabled ? <p className="dim">Aus. Nido fragt dann nie im Internet nach neuen Erweiterungen.</p> : store.error ? <p className="dim">{store.error}</p> : <div className="card list">{store.data?.map((e) => <div key={e.id} className="row"><Puzzle size={20} /><div className="grow"><h3>{e.name}</h3><p className="small dim">{e.description} · {e.author}</p></div>{e.installedVersion === e.version ? <span className="badge ok">Installiert</span> : <button className="btn small" onClick={() => setInst(e)}>{e.installedVersion ? `Auf ${e.version}` : 'Installieren'}</button>}</div>) || <p className="dim">Lädt …</p>}</div>}</section>
    {conf && <ConfigSheet p={conf} onClose={() => { setConf(null); refresh(); }} />}{act && <ActionSheet p={act[0]} a={act[1]} onClose={() => setAct(null)} />}
    {pkg && <Confirm title={`${pkg.manifest.name} installieren?`} text={`Von ${pkg.manifest.author}, Version ${pkg.manifest.version}. ${perms(pkg.manifest.permissions)}. Installiere nur, was du kennst: Den Netzwerkzugriff kann Nido bei Erweiterungen nicht sperren.`} yes="Installieren" onClose={() => setPkg(null)} onYes={() => void attempt(async () => { await nido.post('/api/plugins/install', pkg.raw); refresh(); }, 'Installiert')} />}
    {inst && <Confirm title={`${inst.name} installieren?`} text={`Von ${inst.author}. ${perms(inst.permissions)}.`} yes="Installieren" onClose={() => setInst(null)} onYes={() => void attempt(async () => { await nido.post(`/api/store/${inst.id}/install`, {}); refresh(); store.refresh(); }, 'Installiert')} />}
    {del && <Confirm title={`${del.name} entfernen?`} text="Ihre Geräte sind danach nicht mehr erreichbar." yes="Entfernen" onClose={() => setDel(null)} onYes={() => void attempt(async () => { await nido.del(`/api/plugins/${del.id}`); refresh(); }, 'Entfernt')} />}</>;
}
