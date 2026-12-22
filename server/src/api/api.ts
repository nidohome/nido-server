import { promises as fs } from 'node:fs';
import type { Texts } from '../core/i18n.ts';
import { MODELS, machine as aiMachine, type Engine } from '../ai/engine.ts';
import type { Assistant, Brain } from '../ai/assistant.ts';
import { langOf } from '../core/i18n.ts';
import { isLang, pickLang } from '@nido/shared/i18n';
import { isClock, isDateStyle } from '@nido/shared/format';
import { dirname, join, resolve } from 'node:path';
import QRCode from 'qrcode';
import type { PhotoBackupConfig, AuditEntry, DeviceCommand, DiscoveredDevice, HomeInfo, HomeSettings, NidoUser, Role, StorageSource } from '@nido/shared';
import { PROTOCOL_VERSION } from '@nido/shared';
import type { Automations } from '../home/automations.ts';
import type { Backups } from '../core/backup.ts';
import { type Config, VERSION } from '../core/config.ts';
import type { Connect } from '../network/connect.ts';
import { type Ctx, type Router, cookieName, isRemote } from './http.ts';
import type { Hub } from '../home/hub.ts';
import type { Link } from '../network/link.ts';
import { lanAddresses } from '../network/mdns.ts';
import type { Media } from '../storage/media.ts';
import type { Mirror } from '../storage/mirror.ts';
import type { Direct } from '../network/direct.ts';
import type { Funnel } from '../network/funnel.ts';
import type { Tailnet } from '../network/tailnet.ts';
import type { Takeout } from '../storage/takeout.ts';
import { PARTS, type PartKind, type Photos } from '../storage/photos.ts';
import type { PhotoLinks } from '../storage/links.ts';
import type { Passwords } from '../storage/passwords.ts';
import { type Storage, sendFile, sendStatic } from '../storage/storage.ts';
import type { Fleet, Machine } from '../storage/fleet.ts';
import type { Themes } from '../core/themes.ts';
import type { Updates } from '../core/updates.ts';
import { ICON, type Push, SERVICE_WORKER } from '../core/push.ts';
import { readFile } from 'node:fs/promises';
import { HttpError, bad, errText, forbidden, isLocalIp, notFound, num, obj, oneOf, optStr, str, strList } from '../core/util.ts';

export interface Services { cfg: Config; hub: Hub; auto: Automations; storage: Storage; passwords: Passwords; photos: Photos; links: PhotoLinks; media: Media; connect: Connect; backups: Backups; link: Link; mirror: Mirror | null; takeout: Takeout; tailnet: Tailnet; funnel: Funnel; direct: Direct; machine: Machine; fleet: Fleet; themes: Themes; updates: Updates; push: Push; texts: Texts; engine: Engine; assistant: Assistant; brain: () => Brain | null; restart: () => void }
const ROLES: Role[] = ['admin', 'member', 'guest', 'wall'];
const HOST = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\]|localhost|[\w-]+(\.local|\.fritz\.box|\.lan|\.home|\.home\.arpa)?)(:\d+)?$/i;
const hashList = (v: unknown) => { if (!Array.isArray(v) || v.length > 300000 || v.some((x) => typeof x !== 'string' || !/^[0-9a-f]{64}$/.test(x))) throw bad('Prüfsummen ist ungültig'); return [...new Set(v as string[])]; };
const bool = (v: unknown, name: string) => { if (typeof v !== 'boolean') throw bad(`${name} ist ungültig`); return v; };

export function routes(r: Router, s: Services) {
  const { passwords, cfg, hub, auto, storage, photos, links, media, connect, backups, link, mirror, takeout, tailnet, funnel, direct, machine, fleet, themes, updates, push } = s, { auth, plugins } = hub;

  const start = (c: Ctx, user: NidoUser, body: Record<string, unknown>, kind?: 'wall') => {
    const name = optStr(body.deviceName, 'Gerätename', 60) || 'Gerät', app = body.wantToken === true;
    const { token } = auth.openSession(user.id, name, kind || (app ? 'app' : 'browser'));
    if (!app) c.res.setHeader('Set-Cookie', `${cookieName(c.secure)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000${c.secure ? '; Secure' : ''}`);
    return { user, token: app ? token : undefined };
  };

  // ---- Einrichten und Anmelden ----
  const activeTheme = () => { const id = hub.settings().theme; if (!id || !themes.has(id)) return null; const m = themes.get(id).manifest; return { id, version: m.version, css: m.css, appearance: m.appearance }; };
  // Texte des Servers und aller Erweiterungen in einer Sprache, für Meldungen, Fehler und Erweiterungen in den Apps
  r.add('open', 'GET /api/i18n/:lang', (c) => { const l = c.params[0]; if (!isLang(l)) throw notFound('Diese Sprache gibt es nicht'); return s.texts.dict(l); });
  r.add('open', 'GET /api/info', (): HomeInfo => ({ theme: activeTheme(), lang: hub.settings().language, ai: Boolean(cfg.home && s.brain()), homeName: auth.setupDone ? hub.settings().homeName : 'Nido', version: VERSION, protocol: PROTOCOL_VERSION, setupDone: auth.setupDone, httpsPort: cfg.httpsPort, modules: hub.reach().modules, services: hub.reach().services, demo: cfg.demo }));
  let settingUp = false;
  r.add('open', 'POST /api/setup', async (c) => {
    if (auth.setupDone || settingUp) throw forbidden('Nido ist schon eingerichtet');
    if (isRemote(c.req) || !HOST.test(c.req.headers.host || '')) throw forbidden('Die Einrichtung geht nur im eigenen Heimnetz');
    settingUp = true;
    try {
      const b = await c.json();
      const name = str(b.name, 'Name', 40), password = str(b.password, 'Passwort', 200, 8), pin = optStr(b.pin, 'PIN', 10), homeName = str(b.homeName, 'Name des Zuhauses', 60);
      const city = optStr(b.city, 'Ort', 80), lat = b.lat === undefined ? undefined : num(b.lat, 'Breite', -90, 90), lon = b.lon === undefined ? undefined : num(b.lon, 'Länge', -180, 180);
      const user = await auth.createUser({ name, password, role: 'admin', pin });
      hub.setSettings({ homeName, ...(city ? { city } : {}), ...(lat !== undefined && lon !== undefined ? { lat, lon } : {}) });
      if (cfg.home) for (const id of ['wiz', 'hue', 'govee', 'shelly', 'nas', ...(cfg.demo ? ['demo'] : [])]) if (plugins.has(id)) await plugins.enable(id, true);
      const out = start(c, user, b);
      hub.audit(user.name, 'Einrichtung', `„${homeName}“ eingerichtet`);
      return out;
    } finally { settingUp = false; }
  });
  r.add('open', 'POST /api/login', async (c) => {
    const b = await c.json(), name = str(b.name, 'Name', 40);
    let user: NidoUser;
    try { user = await auth.login(name, str(b.password, 'Passwort', 200), c.ip); }
    catch (e) { hub.audit(name, 'Anmeldung', `Fehlgeschlagen von ${c.ip}`); throw e; }
    const out = start(c, user, b);
    hub.audit({ user, sessionId: '', remote: c.who.remote, ip: c.ip }, 'Anmeldung', optStr(b.deviceName, 'Gerätename', 60) || 'Gerät');
    return out;
  });
  r.add('open', 'POST /api/pair/claim', async (c) => {
    const b = await c.json(), p = auth.claim(str(b.code, 'Code', 40), c.ip), out = start(c, p.user, b, p.wall ? 'wall' : undefined);
    hub.audit({ user: p.user, sessionId: '', remote: c.who.remote, ip: c.ip }, 'Gerät gekoppelt', optStr(b.deviceName, 'Gerätename', 60) || 'Gerät');
    return out;
  });
  r.add('any', 'POST /api/logout', (c) => { c.res.setHeader('Set-Cookie', `${cookieName(c.secure)}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`); auth.closeSession(c.who.sessionId); });
  r.add('any', 'POST /api/media-key', (c) => auth.mediaKey(c.who.sessionId));

  // ---- Eigenes Profil ----
  r.add('any', 'PATCH /api/me', async (c) => {
    const b = await c.json(), u = c.who.user;
    if (u.role === 'wall' || u.role === 'guest') throw forbidden();
    if (b.home !== undefined) await hub.setHome(u.id, bool(b.home, 'Anwesenheit'));
    if (b.password !== undefined || b.pin !== undefined) {
      await auth.checkPassword(u.id, str(b.oldPassword, 'Aktuelles Passwort', 200));
      const password = b.password === undefined ? undefined : str(b.password, 'Passwort', 200, 8);
      await auth.updateUser(u.id, { password, pin: b.pin === undefined ? undefined : b.pin === null ? null : str(b.pin, 'PIN', 10) });
      // Neues Passwort: alle anderen Geräte müssen sich neu anmelden
      if (password) auth.closeOthers(u.id, c.who.sessionId);
      hub.audit(c.who, 'Profil', password ? 'Passwort geändert' : 'PIN geändert');
      hub.emit({ type: 'changed', what: 'users' });
    }
  });
  r.add('any', 'POST /api/wall/unlock', async (c) => {
    const b = await c.json(), u = await auth.checkAnyPin(['admin'], optStr(b.pin, 'PIN', 10), c.who.sessionId);
    hub.audit(u.name, 'Wand-Modus', `„${c.who.user.name}“ entsperrt`);
  });
  // ---- Nido Passwords: nur verschlüsselte Pakete, siehe storage/passwords.ts ----
  r.add('member', 'GET /api/passwords', (c) => passwords.get(c.who.user.id));
  r.add('member', 'POST /api/passwords', async (c) => { const out = passwords.create(c.who.user.id, await c.json()); hub.audit(c.who, 'Passwords', 'Tresor angelegt'); return out; });
  r.add('member', 'PATCH /api/passwords', async (c) => { const out = passwords.change(c.who.user.id, await c.json()); hub.audit(c.who, 'Passwords', 'Hauptpasswort oder Rettungscode geändert'); return out; });
  /** Ohne Nachweis aus dem Tresor geht das nur mit dem Nido-Passwort: der Ausweg, wenn Hauptpasswort und Rettungscode weg sind */
  r.add('member', 'POST /api/passwords/remove', async (c) => {
    await auth.checkPassword(c.who.user.id, str((await c.json()).password, 'Passwort', 200));
    passwords.remove(c.who.user.id); hub.audit(c.who, 'Passwords', 'Tresor gelöscht');
  });
  r.add('member', 'GET /api/passwords/items', (c) => passwords.items(c.who.user.id, c.q('vault'), Math.max(0, Math.floor(Number(c.q('since')) || 0))));
  r.add('member', 'PUT /api/passwords/items', async (c) => passwords.save(c.who.user.id, await c.json(8e6)));

  r.add('member', 'GET /api/sessions', (c) => auth.sessions(c.who.sessionId, c.who.user.role === 'admin' && c.q('all') ? undefined : c.who.user.id));
  r.add('member', 'DELETE /api/sessions/:id', (c) => {
    const owner = auth.sessionOwner(c.params[0]);
    if (!owner || (owner !== c.who.user.id && c.who.user.role !== 'admin')) throw notFound('Gerät nicht gefunden');
    auth.closeSession(c.params[0]);
    hub.audit(c.who, 'Gerät abgemeldet', auth.user(owner)?.name || '');
  });
  /** QR-Code: ohne Angabe für ein eigenes Gerät, mit userId (nur Admin) für jemand anderen, mit wall für ein Wand-Tablet */
  r.add('member', 'POST /api/pair', async (c) => {
    const b = await c.json(), admin = c.who.user.role === 'admin';
    let userId = c.who.user.id, wall = false;
    if (b.wall !== undefined) {
      if (!admin) throw forbidden();
      if (!cfg.home) throw bad('Wand-Tablets verbindest du mit Nido Home');
      const w = obj(b.wall);
      const u = await auth.createUser({ name: str(w.name, 'Name', 40), role: 'wall', roomIds: strList(w.roomIds, 'Räume') });
      userId = u.id; wall = true;
      hub.emit({ type: 'changed', what: 'users' });
    } else if (b.userId !== undefined && b.userId !== userId) {
      if (!admin) throw forbidden();
      userId = str(b.userId, 'Benutzer');
      const u = auth.user(userId);
      if (!u) throw notFound('Benutzer nicht gefunden');
      wall = u.role === 'wall';
    }
    const p = auth.startPairing(userId, wall), host = c.req.headers.host || '';
    // Am Server selbst geöffnet hilft „localhost“ keinem Handy weiter
    const base = `${c.secure ? 'https' : 'http'}://${/^(localhost|127\.)/.test(host) ? `${lanAddresses()[0] || `${cfg.host}.local`}:${host.split(':')[1] || cfg.port}` : host}`;
    const url = `${base}${wall ? '/' : hub.reach().web.find((x) => x === (cfg.home ? '/control/' : '/photos/')) || '/'}#pair=${p.code}${cfg.certId ? `&cert=${cfg.certId}` : ''}`;
    return { ...p, url, qr: await QRCode.toString(url, { type: 'svg', margin: 1 }) };
  });

  // ---- Benutzer ----
  r.add('admin', 'POST /api/users', async (c) => {
    const b = await c.json(), role = oneOf(b.role, ROLES, 'Rolle');
    const u = await auth.createUser({ name: str(b.name, 'Name', 40), role, password: role === 'wall' ? undefined : str(b.password, 'Passwort', 200, 8), pin: optStr(b.pin, 'PIN', 10), roomIds: b.roomIds === undefined ? [] : strList(b.roomIds, 'Räume'), expiresAt: b.expiresAt ? num(b.expiresAt, 'Ablauf', Date.now(), Date.now() + 5 * 31536e6) : undefined });
    hub.audit(c.who, 'Benutzer', `„${u.name}“ angelegt (${role})`); hub.emit({ type: 'changed', what: 'users' });
    return u;
  });
  r.add('admin', 'PATCH /api/users/:id', async (c) => {
    const b = await c.json(), id = c.params[0];
    const u = await auth.updateUser(id, { name: optStr(b.name, 'Name', 40), role: b.role === undefined ? undefined : oneOf(b.role, ROLES, 'Rolle'), password: b.password ? str(b.password, 'Passwort', 200, 8) : undefined, pin: b.pin === undefined ? undefined : b.pin === null ? null : str(b.pin, 'PIN', 10), roomIds: b.roomIds === undefined ? undefined : strList(b.roomIds, 'Räume'), expiresAt: b.expiresAt === undefined ? undefined : b.expiresAt === null ? null : num(b.expiresAt, 'Ablauf', 0, 1e14) });
    if (b.password) auth.closeOthers(id, c.who.sessionId);
    hub.audit(c.who, 'Benutzer', `„${u.name}“ geändert`); hub.emit({ type: 'changed', what: 'users' });
    return u;
  });
  r.add('admin', 'DELETE /api/users/:id', async (c) => {
    const id = c.params[0], u = auth.user(id);
    if (id === c.who.user.id) throw bad('Dich selbst kannst du nicht löschen');
    auth.deleteUser(id); await connect.removeUser(id);
    hub.audit(c.who, 'Benutzer', `„${u?.name}“ gelöscht`); hub.emit({ type: 'changed', what: 'users' });
  });

  // ---- Updates ----
  r.add('admin', 'GET /api/update', () => updates.status());
  r.add('admin', 'POST /api/update/check', () => updates.check());
  r.add('admin', 'POST /api/update/install', (c) => { const s = updates.install(); hub.audit(c.who, 'Update', `auf ${s.latest?.version} gestartet`); return s; });
  r.add('admin', 'PATCH /api/update', async (c) => {
    const b = obj(await c.json());
    updates.configure({ ...(b.check !== undefined ? { check: bool(b.check, 'Prüfen') } : {}), ...(b.auto !== undefined ? { auto: bool(b.auto, 'Automatisch') } : {}), ...(b.hour !== undefined ? { hour: num(b.hour, 'Uhrzeit', 0, 23) } : {}) });
    hub.audit(c.who, 'Update', 'Einstellungen geändert'); return updates.status();
  });

  // ---- Push-Mitteilungen ----
  const levels = (v: unknown) => strList(v ?? ['warn', 'alarm'], 'Stufen').map((x) => oneOf(x, ['info', 'warn', 'alarm'] as const, 'Stufe'));
  r.add('open', 'GET /api/push/sw.js', (c) => { c.res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Service-Worker-Allowed': '/', 'Cache-Control': 'no-cache' }); c.res.end(SERVICE_WORKER); });
  r.add('open', 'GET /api/push/icon.svg', (c) => { c.res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' }); c.res.end(ICON); });
  r.add('member', 'GET /api/push', (c) => ({ key: push.publicKey, devices: push.devices(c.who.user.id) }));
  r.add('member', 'POST /api/push', async (c) => { const b = obj(await c.json()); return { id: push.add(c.who.user.id, obj(b.subscription) as never, str(b.name ?? 'Gerät', 'Name', 60), levels(b.levels), langOf(c.req.headers, pickLang(hub.settings().language))) }; });
  r.add('member', 'PATCH /api/push/:id', async (c) => { push.update(c.who.user.id, c.params[0], levels(obj(await c.json()).levels)); });
  r.add('member', 'DELETE /api/push/:id', (c) => { push.remove(c.who.user.id, c.params[0]); });
  r.add('member', 'POST /api/push/:id/test', (c) => push.test(c.who.user.id, c.params[0]));

  // ---- Themes: Aussehen aller Nido-Oberflächen ----
  r.add('any', 'GET /api/themes', () => themes.all());
  // Ohne Anmeldung, damit auch die Anmeldeseite im gewählten Theme erscheint
  r.add('open', 'GET /api/themes/:id/files/:name', async (c) => {
    const f = themes.file(c.params[0], c.params[1]);
    c.res.writeHead(200, { 'Content-Type': f.type, 'Cache-Control': c.q('v') ? 'public, max-age=31536000, immutable' : 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'cross-origin', ...(f.type.startsWith('image/svg') ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:" } : {}) });
    c.res.end(await readFile(f.full));
  });
  r.add('admin', 'POST /api/themes', async (c) => { const m = themes.install(await c.json(40e6)); hub.audit(c.who, 'Aussehen', `Theme „${m.name}“ gespeichert`); hub.emit({ type: 'changed', what: 'settings' }); return m; });
  r.add('admin', 'GET /api/themes/:id/export', (c) => themes.export(c.params[0]));
  r.add('admin', 'DELETE /api/themes/:id', (c) => { const m = themes.get(c.params[0]).manifest; themes.remove(m.id); if (hub.settings().theme === m.id) hub.setSettings({ theme: '' }); hub.audit(c.who, 'Aussehen', `Theme „${m.name}“ entfernt`); hub.emit({ type: 'changed', what: 'settings' }); });

  // ---- Geräte, Räume, Szenen, Automationen ----
  r.add('any', 'GET /api/snapshot', (c) => hub.snapshot(c.who.user));
  r.add('admin', 'POST /api/discover', async () => {
    const have = new Set(hub.allDevices().map((d) => d.id));
    return (await plugins.discover()).map((d) => ({ ...d, added: have.has(`${d.integration}:${d.key}`) }));
  });
  r.add('admin', 'POST /api/devices', async (c) => {
    const b = await c.json(), d = hub.addDevice(str(b.integration, 'Integration', 40), obj(b.device) as unknown as DiscoveredDevice, optStr(b.roomId, 'Raum') || '', optStr(b.name, 'Name', 80));
    hub.audit(c.who, 'Gerät', `„${d.name}“ hinzugefügt`);
    return d;
  });
  r.add('member', 'PATCH /api/devices/:id', async (c) => {
    const b = await c.json();
    if (b.address !== undefined && c.who.user.role !== 'admin') throw forbidden();
    hub.updateDevice(c.params[0], { name: b.name as string, roomId: b.roomId as string, favorite: b.favorite as boolean, address: b.address === undefined ? undefined : obj(b.address) });
  });
  r.add('admin', 'DELETE /api/devices/:id', (c) => { const d = hub.device(c.params[0]); hub.removeDevice(d.id); hub.audit(c.who, 'Gerät', `„${d.name}“ entfernt`); });
  r.add('any', 'POST /api/devices/:id/command', async (c) => { const b = await c.json(); await hub.command(c.who, c.params[0], (b.command || {}) as DeviceCommand, optStr(b.pin, 'PIN', 10)); });
  r.add('admin', 'POST /api/rooms', async (c) => hub.saveRoom(await c.json()));
  r.add('admin', 'PATCH /api/rooms/:id', async (c) => hub.saveRoom(await c.json(), c.params[0]));
  r.add('admin', 'DELETE /api/rooms/:id', (c) => hub.deleteRoom(c.params[0]));
  r.add('member', 'POST /api/scenes', async (c) => hub.saveScene(await c.json()));
  r.add('member', 'PATCH /api/scenes/:id', async (c) => hub.saveScene(await c.json(), c.params[0]));
  r.add('member', 'DELETE /api/scenes/:id', (c) => hub.deleteScene(c.params[0]));
  r.add('any', 'POST /api/scenes/:id/run', (c) => hub.runScene(c.params[0], c.who));
  r.add('member', 'POST /api/automations', async (c) => { const a = auto.save(await c.json()); hub.audit(c.who, 'Automation', `„${a.name}“ angelegt`); return a; });
  r.add('member', 'PATCH /api/automations/:id', async (c) => { const a = auto.save(await c.json(), c.params[0]); hub.audit(c.who, 'Automation', `„${a.name}“ geändert`); return a; });
  r.add('member', 'DELETE /api/automations/:id', (c) => { auto.remove(c.params[0]); hub.audit(c.who, 'Automation', 'gelöscht'); });
  r.add('member', 'POST /api/automations/:id/run', async (c) => {
    const a = hub.automations().find((x) => x.id === c.params[0]);
    if (!a) throw notFound('Automation nicht gefunden');
    void auto.run(a);
  });

  // ---- Plugins ----
  const pkgMax = 30e6;
  r.add('admin', 'GET /api/plugins', () => plugins.list());
  r.add('admin', 'PATCH /api/plugins/:id', async (c) => {
    const b = await c.json();
    if (b.values !== undefined) await plugins.configure(c.params[0], obj(b.values));
    if (b.enabled !== undefined) { await plugins.enable(c.params[0], bool(b.enabled, 'Status')); hub.audit(c.who, 'Plugin', `${c.params[0]} ${b.enabled ? 'eingeschaltet' : 'ausgeschaltet'}`); }
    return plugins.list().find((p) => p.id === c.params[0]);
  });
  r.add('admin', 'POST /api/plugins/:id/action/:name', async (c) => ({ result: await plugins.action(c.params[0], c.params[1], await c.json()) ?? null }));
  r.add('admin', 'POST /api/plugins/inspect', async (c) => { const p = plugins.inspect(await c.json(pkgMax)); return { manifest: p.manifest, files: Object.keys(p.files) }; });
  r.add('admin', 'POST /api/plugins/install', async (c) => { s.texts.reset(); const m = await plugins.install(await c.json(pkgMax)); hub.audit(c.who, 'Plugin', `${m.name} ${m.version} installiert`); return m; });
  r.add('admin', 'DELETE /api/plugins/:id', async (c) => { s.texts.reset(); await plugins.uninstall(c.params[0]); hub.audit(c.who, 'Plugin', `${c.params[0]} entfernt`); });
  const storeUrl = () => { const x = hub.settings(); if (!x.storeEnabled) throw bad('Der Plugin-Store ist ausgeschaltet'); return x.storeUrl; };
  r.add('admin', 'GET /api/store', () => plugins.store(storeUrl()));
  r.add('admin', 'POST /api/store/:id/install', async (c) => { s.texts.reset(); const m = await plugins.installFromStore(storeUrl(), c.params[0]); hub.audit(c.who, 'Plugin', `${m.name} ${m.version} aus dem Store installiert`); return m; });


  // ---- Nido AI ----
  const aiInfo = () => ({ machine: aiMachine(), engine: s.engine.status() });
  r.add('admin', 'GET /api/ai', async () => {
    const devices = await Promise.all(fleet.paired().map(async (p) => {
      try { return { id: p.id, name: p.name, online: true, ...(await fleet.ask(p.id, 'GET', '/api/ai/info', undefined, 4000) as ReturnType<typeof aiInfo>) }; }
      catch (e) { return { id: p.id, name: p.name, online: false, error: errText(e) }; }
    }));
    return { ...aiInfo(), models: MODELS, target: hub.db.get<string>('ai.target', ''), devices };
  });
  r.add('admin', 'PATCH /api/ai', async (c) => {
    const b = obj(await c.json()), target = optStr(b.target, 'Gerät', 80) || '';
    if (target && target !== 'off' && !fleet.paired().some((p) => p.id === target)) throw notFound('Dieses Gerät ist nicht gekoppelt');
    hub.db.set('ai.target', target); hub.emit({ type: 'changed', what: 'ai' }); hub.audit(c.who, 'Nido AI', target ? (target === 'off' ? 'ausgeschaltet' : 'rechnet auf einem anderen Gerät') : 'rechnet auf diesem Gerät');
  });
  r.add('admin', 'POST /api/ai/engine', async (c) => { const m = str(obj(await c.json()).model, 'Modell', 40); s.engine.enable(m); hub.audit(c.who, 'Nido AI', `Modell ${m} eingerichtet`); });
  r.add('admin', 'DELETE /api/ai/engine', async (c) => { await s.engine.disable(); hub.audit(c.who, 'Nido AI', 'Modell angehalten'); });
  r.add('admin', 'DELETE /api/ai/models/:id', (c) => { s.engine.remove(c.params[0]); hub.audit(c.who, 'Nido AI', `Modell ${c.params[0]} gelöscht`); });
  // Gekoppelte Geräte fragen, was dieses Gerät kann, und lassen hier rechnen. Sie sehen dabei nichts vom Zuhause hier.
  r.add('open', 'GET /api/ai/info', (c) => { if (c.who.user?.role !== 'admin' && !fleet.trusted(c.req)) throw new HttpError(401, 'Bitte anmelden'); return aiInfo(); });
  r.add('open', 'POST /api/ai/complete', async (c) => {
    if (!fleet.trusted(c.req)) throw new HttpError(401, 'Bitte anmelden');
    const b = obj(await c.json(2e6));
    if (!Array.isArray(b.messages) || b.messages.length > 40) throw bad('Ungültige Anfrage');
    return s.engine.complete(b.messages as never, Array.isArray(b.tools) ? b.tools as object[] : []);
  });
  r.add('member', 'POST /api/ai/ask', async (c) => {
    if (!cfg.home) throw notFound('Nido AI fürs Zuhause gibt es nur in Nido Home');
    const b = obj(await c.json());
    return s.assistant.ask(c.who, str(b.text, 'Frage', 500), langOf(c.req.headers, pickLang(hub.settings().language)));
  });
  // ---- Einstellungen, Protokoll, Sicherungen ----
  r.add('admin', 'PATCH /api/settings', async (c) => {
    const b = await c.json(), p: Partial<HomeSettings> = {};
    if (b.homeName !== undefined) p.homeName = str(b.homeName, 'Name des Zuhauses', 60);
    if (b.city !== undefined) p.city = str(b.city, 'Ort', 80);
    if (b.lat !== undefined) p.lat = num(b.lat, 'Breite', -90, 90);
    if (b.lon !== undefined) p.lon = num(b.lon, 'Länge', -180, 180);
    if (b.remoteLocks !== undefined) p.remoteLocks = bool(b.remoteLocks, 'Türen von unterwegs');
    if (b.storeEnabled !== undefined) p.storeEnabled = bool(b.storeEnabled, 'Store');
    if (b.storeUrl !== undefined) { p.storeUrl = str(b.storeUrl, 'Store-Adresse', 300); if (!/^https?:\/\//.test(p.storeUrl)) throw bad('Die Store-Adresse muss mit https:// anfangen'); }
    if (b.backupPath !== undefined) p.backupPath = optStr(b.backupPath, 'Sicherungsordner', 500) || '';
    if (b.language !== undefined) { p.language = optStr(b.language, 'Sprache', 5) || ''; if (p.language && !isLang(p.language)) throw bad('Diese Sprache gibt es nicht'); }
    if (b.clock !== undefined) { if (!isClock(b.clock)) throw bad('Dieses Format gibt es nicht'); p.clock = b.clock; }
    if (b.dateStyle !== undefined) { if (!isDateStyle(b.dateStyle)) throw bad('Dieses Format gibt es nicht'); p.dateStyle = b.dateStyle; }
    if (b.theme !== undefined) { p.theme = optStr(b.theme, 'Theme', 40) || ''; if (p.theme && !themes.has(p.theme)) throw bad('Dieses Theme gibt es nicht'); }
    hub.setSettings(p);
    hub.audit(c.who, 'Einstellungen', Object.keys(p).join(', '));
  });
  r.add('admin', 'GET /api/audit', (c) => hub.db.all<{ id: number; at: number; user: string; action: string; detail: string; remote: number }>('SELECT * FROM audit WHERE id < ? ORDER BY id DESC LIMIT 100', Number(c.q('before')) || 1e15)
    .map((x): AuditEntry => ({ id: x.id, at: x.at, userName: x.user, action: x.action, detail: x.detail, remote: x.remote === 1 })));
  r.add('member', 'DELETE /api/notifications', () => { hub.db.run('DELETE FROM notifications'); hub.emit({ type: 'changed', what: 'settings' }); });
  r.add('admin', 'GET /api/backups', () => backups.list());
  r.add('admin', 'POST /api/backups', (c) => { hub.flush(); const name = backups.create(true, hub.settings().backupPath); hub.audit(c.who, 'Sicherung', name); return { name }; });
  r.add('admin', 'GET /api/backups/:name', (c) => sendFile(c.req, c.res, backups.file(c.params[0]), { download: true }));
  r.add('admin', 'POST /api/backups/:name/restore', async (c) => {
    const b = await c.json();
    await auth.checkPassword(c.who.user.id, str(b.password, 'Passwort', 200));
    backups.restore(c.params[0]); hub.audit(c.who, 'Sicherung', `${c.params[0]} wird eingespielt`);
    setTimeout(s.restart, 300);
  });

  // ---- Foto-Backup ----
  const mir = () => { if (!mirror) throw notFound('Fotos liegen nicht auf diesem Server'); return mirror; };
  r.add('admin', 'GET /api/photo-backup', () => mir().status());
  r.add('admin', 'PATCH /api/photo-backup', async (c) => {
    const b = await c.json(), p: Partial<PhotoBackupConfig> = {};
    if (b.choice !== undefined) p.choice = oneOf(b.choice, ['on', 'off'] as const, 'Auswahl');
    if (b.path !== undefined) p.path = resolve(str(b.path, 'Ordner', 500));
    if (b.what !== undefined) p.what = strList(b.what, 'Was gesichert wird');
    if (b.every !== undefined) p.every = oneOf(b.every, ['day', 'week', 'manual'] as const, 'Häufigkeit');
    if (b.weekday !== undefined) p.weekday = Math.floor(num(b.weekday, 'Wochentag', 0, 6));
    if (b.hour !== undefined) p.hour = Math.floor(num(b.hour, 'Uhrzeit', 0, 23));
    if (b.keepDays !== undefined) { p.keepDays = Math.floor(num(b.keepDays, 'Aufbewahrung', 0, 3650)); if (p.keepDays && p.keepDays < 7) throw bad('Gelöschtes sollte mindestens 7 Tage im Backup bleiben'); }
    if (b.verify !== undefined) p.verify = bool(b.verify, 'Prüfung');
    await mir().configure(p);
    hub.audit(c.who, 'Foto-Backup', p.choice === 'off' ? 'ausgeschaltet' : 'eingestellt');
  });
  /** Läuft im Hintergrund weiter, den Stand zeigt GET */
  const background = async (work: Promise<void>) => { const e = await Promise.race([work.then(() => null, (x: unknown) => x), new Promise<null>((ok) => setTimeout(ok, 400, null))]); work.catch(() => {}); if (e) throw e; };
  r.add('admin', 'POST /api/photo-backup/run', async (c) => { const b = await c.json(); await background(mir().run(b.accept === true)); });
  r.add('admin', 'POST /api/photo-backup/verify', () => background(mir().verifyNow()));
  r.add('admin', 'POST /api/photo-backup/restore', async (c) => { await background(mir().restore()); hub.audit(c.who, 'Foto-Backup', 'Fehlendes zurückgeholt'); });
  r.add('admin', 'POST /api/photo-backup/encrypt', async (c) => { const code = await mir().encrypt(str((await c.json()).password, 'Passwort', 200, 10)); hub.audit(c.who, 'Foto-Backup', 'Passwort fürs Backup festgelegt'); return { code }; });
  r.add('admin', 'POST /api/photo-backup/decrypt', async (c) => { await mir().decrypt(); hub.audit(c.who, 'Foto-Backup', 'Verschlüsselung ausgeschaltet'); });
  r.add('admin', 'POST /api/photo-backup/unlock', async (c) => { await mir().unlock(str((await c.json()).secret, 'Passwort', 200)); hub.audit(c.who, 'Foto-Backup', 'entsperrt'); });
  r.add('admin', 'POST /api/photo-backup/stop', () => { mir().stop(); });

  // ---- Speicher ----
  const readSource = (b: Record<string, unknown>, admin: string[]): Partial<StorageSource> => ({
    name: optStr(b.name, 'Name', 60), path: b.path === undefined ? undefined : resolve(str(b.path, 'Ordner', 500)), writable: b.writable === undefined ? undefined : bool(b.writable, 'Schreibrecht'),
    uses: b.uses === undefined ? undefined : strList(b.uses, 'Verwendung').map((x) => oneOf(x, ['photos', 'files', 'media'] as const, 'Verwendung')),
    access: b.access === undefined ? undefined : strList(b.access, 'Zugriff').filter((x) => x === '*' || admin.includes(x)), primary: b.primary === undefined ? undefined : bool(b.primary, 'Hauptspeicher')
  });
  const afterStorage = (c: Ctx, what: string) => { hub.audit(c.who, 'Speicher', what); hub.emit({ type: 'changed', what: 'storage' }); void photos.scan(); void media.scan(); };
  // Platten, Schächte und RAID. Gekoppelte Nido-Geräte und das verknüpfte Nido Home dürfen nur hier hinein, nicht an die Dateien.
  r.add('open', 'GET /api/hardware', (c) => { if (c.who.user?.role !== 'admin' && !link.trusted(c.req) && !fleet.trusted(c.req)) throw new HttpError(401, 'Bitte anmelden'); return machine.read(); });
  r.add('admin', 'PATCH /api/hardware', async (c) => { const b = obj(await c.json()); machine.set({ ...(b.bays !== undefined ? { bays: num(b.bays, 'Schächte', 0, 60) } : {}), ...(b.name !== undefined ? { name: optStr(b.name, 'Name', 60) || '' } : {}) }); hub.audit(c.who, 'Speicher', 'Gerät angepasst'); });
  r.add('admin', 'GET /api/fleet', (c) => fleet.list(c.q('demo') === '1' || cfg.demo));
  r.add('admin', 'POST /api/fleet/code', () => fleet.startCode());
  r.add('open', 'POST /api/fleet/claim', async (c) => { const b = obj(await c.json()); return fleet.claim(str(b.code, 'Code', 20), str(b.id, 'Kennung', 60), str(b.name, 'Name', 60), c.ip); });
  r.add('admin', 'POST /api/fleet/pair', async (c) => { const b = obj(await c.json()), x = await fleet.pair(str(b.address, 'Adresse', 200), str(b.code, 'Code', 20)); hub.audit(c.who, 'Speicher', `Mit „${x.name}“ gekoppelt`); return x; });
  r.add('admin', 'DELETE /api/fleet/:id', (c) => { fleet.unpair(c.params[0]); hub.audit(c.who, 'Speicher', 'Gerät entkoppelt'); });
  r.add('admin', 'DELETE /api/fleet/viewers/:id', (c) => { fleet.forget(c.params[0]); hub.audit(c.who, 'Speicher', 'Einblick für ein Gerät entzogen'); });
  r.add('admin', 'GET /api/storage', () => storage.withStatus());
  r.add('admin', 'POST /api/storage', async (c) => { const x = await storage.save(readSource(await c.json(), auth.users().map((u) => u.id))); afterStorage(c, `„${x.name}“ hinzugefügt`); return x; });
  r.add('admin', 'PATCH /api/storage/:id', async (c) => { const x = await storage.save(readSource(await c.json(), auth.users().map((u) => u.id)), c.params[0]); afterStorage(c, `„${x.name}“ geändert`); return x; });
  r.add('admin', 'POST /api/storage/:id/confirm', (c) => { const x = storage.confirm(c.params[0]); afterStorage(c, `„${x.name}“ als richtigen Ordner bestätigt`); });
  r.add('admin', 'DELETE /api/storage/:id', (c) => { storage.remove(c.params[0]); afterStorage(c, 'Quelle entfernt (Dateien bleiben)'); });
  /** Ordnerauswahl im Einrichtungs-Assistenten: nur Ordnernamen, nur für Admins */
  r.add('admin', 'GET /api/storage/browse', async (c) => {
    const win = process.platform === 'win32', p = c.q('path');
    if (!p && win) {
      const drives = await Promise.all([...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map(async (d) => ((await fs.stat(`${d}:\\`).catch(() => null)) ? `${d}:\\` : null)));
      return { path: '', parent: null, dirs: drives.filter((d) => d !== null).map((d) => ({ name: d, path: d })) };
    }
    const dir = resolve(p || '/'), up = dirname(dir);
    const items = await fs.readdir(dir, { withFileTypes: true }).catch(() => { throw bad('Diesen Ordner kann Nido nicht öffnen'); });
    return { path: dir, parent: up === dir ? (win ? '' : null) : up, dirs: items.filter((i) => i.isDirectory() && !i.name.startsWith('.') && !i.name.startsWith('$')).map((i) => ({ name: i.name, path: resolve(dir, i.name) })).sort((a, b) => a.name.localeCompare(b.name)) };
  });

  // ---- Nido Files ----
  r.add('member', 'GET /api/files', (c) => {
    const p = c.q('path');
    if (!p) return storage.roots(c.who.user).map((x) => ({ name: x.name, path: x.id, dir: true, size: 0, mtime: 0, writable: x.writable }));
    return storage.list(c.who.user, p);
  });
  r.add('member', 'GET /api/files/search', (c) => storage.search(c.who.user, str(c.q('q'), 'Suche', 100, 2)));
  r.add('member', 'GET /api/files/content', async (c) => { const f = storage.resolve(c.who.user, c.q('path')); await sendFile(c.req, c.res, f.full, { download: c.q('dl') === '1' }); }, true);
  r.add('member', 'PUT /api/files/content', (c) => storage.put(c.who.user, c.q('path'), c.q('name'), c.req));
  r.add('member', 'POST /api/files/mkdir', async (c) => { const b = await c.json(); await storage.mkdir(c.who.user, str(b.path, 'Ordner', 2000), str(b.name, 'Name')); });
  r.add('member', 'POST /api/files/move', async (c) => { const b = await c.json(); await storage.move(c.who.user, str(b.from, 'Quelle', 2000), str(b.to, 'Ziel', 2000), str(b.name, 'Name')); });
  r.add('member', 'DELETE /api/files', (c) => storage.trash(c.who.user, str(c.q('path'), 'Datei', 2000)));
  r.add('member', 'GET /api/files/trash', (c) => storage.trashList(c.who.user));
  r.add('member', 'POST /api/files/trash/:id/restore', (c) => storage.restore(c.who.user, c.params[0]));
  r.add('member', 'DELETE /api/files/trash/:id', (c) => storage.purge(c.who.user, c.params[0]));
  r.add('member', 'GET /api/shares', (c) => storage.shares(c.who.user));
  r.add('member', 'POST /api/shares', async (c) => {
    const b = await c.json(), x = await storage.share(c.who.user, str(b.path, 'Datei', 2000), num(b.hours, 'Dauer', 1, 24 * 90));
    hub.audit(c.who, 'Link geteilt', str(b.path, 'Datei', 2000));
    return x;
  });
  r.add('member', 'DELETE /api/shares/:id', (c) => storage.unshare(c.who.user, c.params[0]));
  r.add('open', 'GET /s/:token', async (c) => { const f = storage.openShare(c.params[0]); await sendFile(c.req, c.res, f.full, { name: f.name, download: c.q('dl') === '1' }); });

  // ---- Links für Leute ohne Konto ----
  /** Adresse, unter der Gäste den Link öffnen. Wer gerade über „localhost“ oder ein VPN arbeitet, braucht trotzdem eine Adresse, die bei anderen geht. */
  const guestAt = (c: Ctx) => {
    if (funnel.url) return { base: funnel.url, open: true };
    const host = (c.req.headers.host || '').toLowerCase(), name = host.replace(/:\d+$/, '');
    if (/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(name) && !/\.(local|localhost|home|lan|fritz\.box|ts\.net)$|^fritz\.box$/.test(name)) return { base: `${c.secure || c.req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${host}`, open: true };
    const ip = /^\d+(\.\d+){3}$/.test(name) && isLocalIp(name) && !name.startsWith('127.') ? name : lanAddresses()[0] || `${cfg.host}.local`;
    return { base: `http://${ip}:${cfg.port}`, open: false };
  };
  const withUrl = (c: Ctx, { token, ...rest }: ReturnType<PhotoLinks['list']>[number]) => { const g = guestAt(c); return { ...rest, url: `${g.base}/l/${token}`, local: !g.open }; };
  r.add('member', 'GET /api/photos/links', (c) => links.list(c.who.user).map((l) => withUrl(c, l)));
  r.add('member', 'POST /api/photos/links', async (c) => {
    const b = await c.json(), ids = b.ids === undefined ? undefined : b.ids;
    if (Array.isArray(ids) && ids.length > 500) throw bad('Für mehr als 500 Fotos lege bitte ein Album an und teile das');
    const l = await links.create(c.who.user, { name: str(b.name, 'Name', 80), album: optStr(b.albumId, 'Album', 60), ids: ids === undefined ? undefined : strList(ids, 'Auswahl'),
      password: b.password === undefined || b.password === '' ? undefined : str(b.password, 'Passwort', 200, 4), hours: num(b.hours, 'Dauer', 0, 24 * 366), download: bool(b.download, 'Herunterladen'),
      look: b.look === undefined ? true : bool(b.look, 'Ansehen'), upload: b.upload === undefined ? false : bool(b.upload, 'Hochladen'), limit: b.limit === undefined ? 5e9 : num(b.limit, 'Platz', 1e6, 1e12) });
    hub.audit(c.who, 'Foto-Link erstellt', l.name); return withUrl(c, l);
  });
  /** Diashow für den Fernseher: ihre Adresse, der QR-Code für Gäste und wo ein Fernseher seinen Code bekommt */
  r.add('member', 'POST /api/photos/links/:id/live', async (c) => { const { path, join } = links.livePath(c.who.user, c.params[0]), { base } = guestAt(c); return { url: base + path, join: base + join, qr: await QRCode.toString(base + join, { type: 'svg', margin: 1 }), tv: `${lanAddresses()[0] || `${cfg.host}.local`}:${cfg.port}/tv` }; });
  r.add('member', 'POST /api/photos/links/:id/tv', async (c) => { links.showOn(c.who.user, c.params[0], str((await c.json()).code, 'Code', 12)); hub.audit(c.who, 'Live-Album', 'auf einem Fernseher gestartet'); });
  r.add('member', 'DELETE /api/photos/links/:id', (c) => links.remove(c.who.user, c.params[0]));
  const page = (c: Ctx, file: string) => {
    c.res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"); c.res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    return sendStatic(c.req, c.res, join(import.meta.dirname, '../guest', file), false);
  };
  r.add('open', 'GET /l/-/:file', (c) => { if (!/^((guest|live)\.(js|css)|tv\.js)$/.test(c.params[0])) throw notFound(); return page(c, c.params[0]); });
  r.add('open', 'GET /l/:token', (c) => page(c, 'index.html'));
  r.add('open', 'GET /l/:token/live', (c) => page(c, 'live.html'));
  r.add('open', 'GET /l/:token/live/info', (c) => links.live(c.params[0], c.q('tv'), c.q('v'), !guestAt(c).open));
  r.add('open', 'GET /l/:token/live/qr.svg', async (c) => { const p = links.liveJoin(c.params[0], c.q('tv')); c.res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'" }).end(await QRCode.toString(guestAt(c).base + p, { type: 'svg', margin: 1 })); });
  // Fernseher verbinden. Nur zu Hause, von außen gibt es diese Seite nicht.
  const athome = (c: Ctx) => { if (c.who.remote) throw new HttpError(403, 'Das geht nur im WLAN deines Nido Servers'); };
  r.add('open', 'GET /tv', (c) => page(c, 'tv.html'));
  r.add('open', 'POST /tv/code', (c) => { athome(c); return links.newScreen(); });
  r.add('open', 'GET /tv/code', (c) => { athome(c); return links.screenPath(c.q('id')); });
  r.add('open', 'GET /l/:token/info', (c) => links.view(c.params[0], c.q('k')));
  r.add('open', 'POST /l/:token/open', async (c) => links.open(c.params[0], str((await c.json(2000)).password, 'Passwort', 200), c.ip));
  r.add('open', 'PUT /l/:token/upload', (c) => links.receive(c.params[0], c.q('k'), { name: c.q('name'), by: c.q('by'), takenAt: Number(c.q('takenAt')) || undefined }, c.req));
  r.add('open', 'GET /l/:token/p/:id/:size', async (c) => {
    const [token, id, size] = c.params, k = c.q('k');
    if (size === 'thumb' || size === 'preview') { await sendFile(c.req, c.res, links.image(token, k, id, size === 'preview', c.q('tv')), { cache: 'private, max-age=3600' }); return; }
    if (size !== 'file') throw notFound();
    const f = links.file(token, k, id, c.q('dl') === '1', c.q('tv')); await sendFile(c.req, c.res, f.full, { name: f.name, download: c.q('dl') === '1', cache: 'private, no-store' });
  });

  // ---- Nido Photos ----
  const ids = (b: Record<string, unknown>) => strList(b.ids, 'Auswahl');
  r.add('member', 'GET /api/photos', (c) => photos.list(c.who.user, { before: Number(c.q('before')) || undefined, limit: Number(c.q('limit')) || undefined, q: c.q('q').slice(0, 100), favorites: c.q('favorites') === '1', album: c.q('album') || undefined, trash: c.q('trash') === '1', kind: c.q('kind') }));
  r.add('member', 'GET /api/photos/space', async (c) => {
    const main = (await storage.withStatus()).find((s) => s.primary);
    return { ...photos.space(c.who.user), free: main?.online ? main.free : undefined, total: main?.online ? main.total : undefined };
  });
  r.add('member', 'GET /api/photos/places', (c) => photos.places(c.who.user));
  r.add('any', 'GET /api/photos/slideshow', (c) => photos.slideshow(c.who.user));
  r.add('member', 'GET /api/photos/progress', () => photos.progress);
  r.add('member', 'POST /api/photos/scan', () => { void photos.scan(); });
  r.add('member', 'POST /api/photos/have', async (c) => {
    const b = await c.json();
    const h = strList(b.hashes, 'Prüfsummen');
    return { have: photos.have(c.who.user, h), purged: photos.purged(c.who.user, h), parts: b.parts === undefined ? [] : photos.haveParts(c.who.user, strList(b.parts, 'Teile')) };
  });
  /** Nur was sich geändert hat, für Apps mit eigener Fotoliste */
  r.add('member', 'GET /api/photos/changes', (c) => photos.changes(c.who.user, c.q('epoch'), Math.max(0, Math.floor(Number(c.q('since')) || 0))));
  /** Vor dem Löschen auf dem Handy: Sind die Originale hier heil? `backup` sagt, ob es eine zweite Kopie gibt. */
  r.add('member', 'POST /api/photos/verify', async (c) => ({ safe: await photos.verify(c.who.user, hashList((await c.json()).hashes).slice(0, 200)), backup: mirror?.fresh ?? false }));
  r.add('member', 'PUT /api/photos/:id/poster', (c) => photos.poster(c.who.user, c.params[0], c.q('duration') ? num(Number(c.q('duration')), 'Länge', 0, 1e6) : undefined, c.req));
  r.add('member', 'PATCH /api/photos/:id', async (c) => { photos.describe(c.who.user, c.params[0], optStr((await c.json()).caption, 'Beschreibung', 2000)?.trim() || ''); });
  /** Alben und Favoriten mit einer App abgleichen */
  r.add('member', 'GET /api/photos/sync', (c) => photos.syncState(c.who.user));
  r.add('member', 'POST /api/photos/sync', async (c) => {
    const b = await c.json(40e6), f = obj(b.favorites);
    if (!Array.isArray(b.albums) || b.albums.length > 5000) throw bad('Alben ist ungültig');
    const albums = b.albums.map((x: unknown) => {
      const a = obj(x);
      return { id: optStr(a.id, 'Album', 60), key: str(a.key, 'Schlüssel', 60), name: optStr(a.name, 'Name', 80), mode: a.mode === undefined ? undefined : oneOf(a.mode, ['keep', 'move'] as const, 'Art'), cover: a.cover === undefined ? undefined : a.cover === '' ? '' : hashList([a.cover])[0], add: hashList(a.add), remove: hashList(a.remove) };
    });
    return photos.syncApply(c.who.user, { epoch: str(b.epoch, 'Stand', 60), favorites: { add: hashList(f.add), remove: hashList(f.remove) }, albums, deleted: strList(b.deleted, 'Gelöscht') });
  });
  r.add('member', 'POST /api/photos/unpurge', async (c) => { photos.unpurge(c.who.user, hashList((await c.json(40e6)).hashes)); });
  /** Was zu einem Foto gehört: Video eines Live Photos, RAW, bearbeitete Fassung */
  r.add('member', 'PUT /api/photos/parts/:kind', (c) => photos.uploadPart(c.who.user, oneOf(c.params[0], PARTS, 'Art'), c.q('of'), c.q('name'), c.req));
  r.add('member', 'PUT /api/photos', (c) => photos.upload(c.who.user, c.q('name'), Number(c.q('takenAt')) || undefined, c.req));
  r.add('member', 'POST /api/photos/favorite', async (c) => { const b = await c.json(); photos.favorite(c.who.user, ids(b), bool(b.on, 'Favorit')); });
  r.add('member', 'POST /api/photos/trash', async (c) => { const b = await c.json(); photos.trash(c.who.user, ids(b), bool(b.on, 'Papierkorb')); });
  r.add('member', 'POST /api/photos/purge', async (c) => photos.purge(c.who.user, ids(await c.json())));
  // Umzug aus Google Fotos
  r.add('member', 'GET /api/photos/import', (c) => takeout.status(c.who.user));
  r.add('member', 'PUT /api/photos/import/files', (c) => takeout.receive(c.who.user, c.q('name'), c.req));
  r.add('member', 'DELETE /api/photos/import/files', (c) => takeout.drop(c.who.user, c.q('name')));
  r.add('member', 'POST /api/photos/import', async (c) => {
    const b = await c.json(), p = optStr(b.path, 'Ordner', 500);
    await takeout.start(c.who.user, p ? resolve(p) : undefined, b.skipSame === undefined ? true : bool(b.skipSame, 'Doppelte'));
    hub.audit(c.who, 'Google Fotos', 'Import gestartet');
  });
  r.add('member', 'POST /api/photos/import/stop', (c) => { takeout.stop(c.who.user); });
  r.add('any', 'GET /api/photos/:id/:size', async (c) => {
    const [id, size] = c.params, u = c.who.user;
    if (size === 'original') { const f = photos.file(u, id); await sendFile(c.req, c.res, f.full, { name: f.name, download: c.q('dl') === '1', cache: 'private, max-age=3600' }); return; }
    if (PARTS.includes(size as PartKind)) { const f = photos.part(u, id, size as PartKind); await sendFile(c.req, c.res, f.full, { name: f.name, download: c.q('dl') === '1', cache: 'private, max-age=3600' }); return; }
    if (size !== 'thumb' && size !== 'preview') throw notFound();
    await sendFile(c.req, c.res, photos.thumb(u, id, size === 'preview'), { cache: 'private, max-age=86400' });
  }, true);
  r.add('member', 'GET /api/albums', (c) => photos.albums(c.who.user));
  r.add('member', 'POST /api/albums', async (c) => photos.createAlbum(c.who.user, str((await c.json()).name, 'Name', 80)));
  r.add('member', 'PATCH /api/albums/:id', async (c) => {
    const b = await c.json(), l = (k: string) => (b[k] === undefined ? undefined : strList(b[k], k));
    photos.updateAlbum(c.who.user, c.params[0], { name: optStr(b.name, 'Name', 80), sharedWith: l('sharedWith'), add: l('add'), remove: l('remove') });
  });
  r.add('member', 'GET /api/albums/people', (c) => photos.albumPeople(c.who.user));
  r.add('member', 'GET /api/albums/:id/photos', (c) => photos.albumPhotos(c.who.user, c.params[0]));
  r.add('member', 'POST /api/albums/:id/leave', (c) => photos.leaveAlbum(c.who.user, c.params[0]));
  r.add('member', 'POST /api/photos/conceal', async (c) => photos.conceal(c.who.user, ids(await c.json())));
  r.add('member', 'DELETE /api/albums/:id', (c) => photos.deleteAlbum(c.who.user, c.params[0]));

  // ---- Nido Media ----
  r.add('member', 'GET /api/media', (c) => media.list(c.who.user));
  r.add('member', 'POST /api/media/scan', () => media.scan());
  r.add('member', 'GET /api/media/:id/stream', (c) => sendFile(c.req, c.res, media.file(c.who.user, c.params[0])), true);
  r.add('member', 'POST /api/media/:id/progress', async (c) => media.setProgress(c.who.user, c.params[0], num((await c.json()).sec, 'Position', 0, 1e6)));

  // ---- Nido Home und Nido Speicher verknüpfen ----
  const fromHome = (c: Ctx) => { if (!link.trusted(c.req)) throw new HttpError(401, 'Keine Verknüpfung'); };
  r.add('admin', 'POST /api/link/code', () => ({ ...link.startCode(), addresses: lanAddresses().map((a) => `${a}:${cfg.port}`) }));
  r.add('admin', 'POST /api/link', async (c) => { const b = await c.json(); await link.join(str(b.address, 'Adresse', 200), str(b.code, 'Code', 40)); hub.audit(c.who, 'Verknüpfung', `Mit „${link.state()?.name}“ verbunden`); });
  r.add('admin', 'DELETE /api/link', async (c) => { await link.leave(); hub.audit(c.who, 'Verknüpfung', 'getrennt'); });
  r.add('open', 'POST /api/link/claim', async (c) => { const b = await c.json(); return link.claim(str(b.code, 'Code', 40), str(b.name, 'Name', 60), c.ip); });
  r.add('open', 'POST /api/link/users', async (c) => { fromHome(c); link.receiveUsers((await c.json()).users); });
  r.add('open', 'POST /api/link/drop', (c) => { fromHome(c); link.drop(); });

  // ---- Nido Connect ----
  // ---- Nido Connect ----
  r.add('admin', 'GET /api/direct', () => direct.status());
  r.add('admin', 'PATCH /api/direct', async (c) => {
    const b = await c.json(), on = b.on === undefined ? undefined : bool(b.on, 'Status');
    if (on && c.who.remote) throw new HttpError(403, 'Das geht nur von zu Hause');
    await direct.configure({ ...(on === undefined ? {} : { on }), ...(b.host === undefined ? {} : { host: optStr(b.host, 'Name', 200)?.trim() || '' }), ...(b.external === undefined ? {} : { external: Math.floor(num(b.external, 'Port', 1, 65535)) }) });
    hub.audit(c.who, 'Nido Connect', on === undefined ? 'eingestellt' : on ? 'eingeschaltet' : 'ausgeschaltet');
  });
  r.add('admin', 'POST /api/direct/open-port', async (c) => { if (c.who.remote) throw new HttpError(403, 'Das geht nur von zu Hause'); await direct.openPort(); hub.audit(c.who, 'Nido Connect', 'Port im Router freigegeben'); });
  /** Schlüssel für das anfragende Gerät. Nur verschlüsselt, nur zu Hause, nur für angemeldete Apps */
  r.add('member', 'POST /api/direct/key', async (c) => {
    if (c.who.remote || !c.secure) throw new HttpError(403, 'Den Schlüssel für unterwegs gibt es nur zu Hause');
    if (!direct.on) throw bad('Nido Connect ist ausgeschaltet');
    if (!hub.db.one("SELECT 1 FROM sessions WHERE id = ? AND kind = 'app'", c.who.sessionId)) throw forbidden('Den Schlüssel bekommen nur Apps');
    const k = await direct.issue(c.who.sessionId); hub.audit(c.who, 'Nido Connect', 'Gerät für unterwegs freigeschaltet'); return k;
  });
  // ---- Von unterwegs ohne Portfreigabe ----
  r.add('admin', 'GET /api/tailnet', () => tailnet.status());
  r.add('admin', 'PATCH /api/tailnet', async (c) => { const on = bool((await c.json()).on, 'Status'); await tailnet.set(on); hub.audit(c.who, 'Von unterwegs', `Tailscale ${on ? 'eingeschaltet' : 'ausgeschaltet'}`); });
  r.add('admin', 'POST /api/tailnet/logout', async (c) => { await tailnet.logout(); hub.audit(c.who, 'Von unterwegs', 'bei Tailscale abgemeldet'); });
  r.add('admin', 'GET /api/funnel', () => funnel.status());
  r.add('admin', 'PATCH /api/funnel', async (c) => {
    const on = bool((await c.json()).on, 'Status');
    if (!cfg.storage) throw bad('Foto-Links gibt es nur dort, wo die Fotos liegen');
    if (on && c.who.remote) throw new HttpError(403, 'Das geht nur von zu Hause');
    await funnel.set(on); hub.audit(c.who, 'Foto-Links von überall', on ? 'eingeschaltet' : 'ausgeschaltet');
  });
  /** Unter welchen Adressen eine App diesen Server erreicht, zu Hause und unterwegs. Das Zertifikat ist überall dasselbe. */
  r.add('member', 'GET /api/reach', async (c) => {
    const tail = await tailnet.address();
    const url = (h: string) => `https://${h}:${cfg.httpsPort}`;
    return { home: cfg.httpsPort > 0 ? [...lanAddresses(), ...(cfg.mdns ? [`${cfg.host}.local`] : [])].map(url) : [], away: cfg.httpsPort > 0 ? [...direct.addresses(), ...[tail, connect.address].filter(Boolean).map(url)] : [],
      // Braucht dieses Gerät noch seinen Schlüssel für Nido Connect?
      key: direct.on ? (direct.has(c.who.sessionId) ? 'have' : 'need') : 'off',
      ways: { connect: direct.on, tailscale: Boolean(tail), wireguard: Boolean(connect.address) }, admin: `http://${lanAddresses()[0] || `${cfg.host}.local`}:${cfg.port}/admin/#connect` };
  });
  r.add('admin', 'GET /api/connect', () => connect.status());
  r.add('admin', 'PATCH /api/connect', async (c) => {
    const b = await c.json(); await connect.configure(bool(b.enabled, 'Status'), optStr(b.host, 'Adresse', 200) || '', b.port === undefined ? cfg.wgPort : num(b.port, 'Port', 1024, 65535));
    hub.audit(c.who, 'Nido Connect', b.enabled ? 'eingeschaltet' : 'ausgeschaltet');
  });
  r.add('admin', 'POST /api/connect/peers', async (c) => {
    const b = await c.json(), name = str(b.name, 'Gerätename', 60), userId = optStr(b.userId, 'Benutzer') || c.who.user.id;
    if (!auth.user(userId)) throw notFound('Benutzer nicht gefunden');
    const x = await connect.addPeer(name, userId, oneOf(b.mode ?? 'nido', ['nido', 'lan', 'all'] as const, 'Tunnel'));
    hub.audit(c.who, 'Nido Connect', `„${name}“ gekoppelt`);
    return x;
  });
  r.add('admin', 'DELETE /api/connect/peers/:id', async (c) => { await connect.removePeer(c.params[0]); hub.audit(c.who, 'Nido Connect', 'Gerät entfernt'); });
  r.add('admin', 'GET /api/connect/check', () => connect.check());
  r.add('admin', 'POST /api/connect/open-port', async (c) => { if (c.who.remote) throw new HttpError(403, 'Das geht nur von zu Hause'); await connect.openPort(); hub.audit(c.who, 'Nido Connect', 'Port im Router freigegeben'); });
}
