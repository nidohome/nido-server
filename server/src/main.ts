import { X509Certificate } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { createServer as createTls } from 'node:https';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { routes } from './api/api.ts';
import { Auth } from './core/auth.ts';
import { Automations } from './home/automations.ts';
import { Backups, applyRestore } from './core/backup.ts';
import { type Config, VERSION, loadConfig, readArgs } from './core/config.ts';
import { Connect } from './network/connect.ts';
import { Db } from './core/db.ts';
import { Router } from './api/http.ts';
import { Hub } from './home/hub.ts';
import { Link } from './network/link.ts';
import { Live } from './api/live.ts';
import { announce, lanAddresses } from './network/mdns.ts';
import { Media } from './storage/media.ts';
import { Passwords } from './storage/passwords.ts';
import { Mirror } from './storage/mirror.ts';
import { Funnel } from './network/funnel.ts';
import { PhotoLinks } from './storage/links.ts';
import { Photos } from './storage/photos.ts';
import { Storage } from './storage/storage.ts';
import { Direct } from './network/direct.ts';
import { Fleet, Machine } from './storage/fleet.ts';
import { Themes } from './core/themes.ts';
import { Updates } from './core/updates.ts';
import { Push } from './core/push.ts';
import { Texts, langOf } from './core/i18n.ts';
import { Engine, type Completion } from './ai/engine.ts';
import { Assistant, type Brain } from './ai/assistant.ts';
import { type Lang, isLang, pickLang } from '@nido/shared/i18n';
import { Tailnet } from './network/tailnet.ts';
import { Takeout } from './storage/takeout.ts';
import { errText, uid } from './core/util.ts';

async function certificate(cfg: Config) {
  const dir = join(cfg.dataDir, 'tls'), k = join(dir, 'key.pem'), c = join(dir, 'cert.pem');
  if (!existsSync(k) || !existsSync(c)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const { generate } = (await import('selfsigned')).default;
    const alt = [{ type: 2, value: `${cfg.host}.local` }, { type: 2, value: 'localhost' }, ...['127.0.0.1', ...lanAddresses()].map((ip) => ({ type: 7, ip }))];
    const p = generate([{ name: 'commonName', value: `${cfg.host}.local` }], { days: 3650, keySize: 2048, algorithm: 'sha256', extensions: [{ name: 'basicConstraints', cA: false }, { name: 'subjectAltName', altNames: alt }] });
    writeFileSync(k, p.private, { mode: 0o600 }); writeFileSync(c, p.cert);
  }
  return { key: readFileSync(k), cert: readFileSync(c) };
}
const listen = (s: Server, port: number) => new Promise<number>((ok, fail) => { s.once('error', fail); s.listen(port, () => { s.off('error', fail); ok((s.address() as AddressInfo).port); }); });

export async function startNido(over: Partial<Config> = {}) {
  const cfg = loadConfig(over);
  const restored = applyRestore(cfg.dataDir), db = new Db(cfg.dataDir), auth = new Auth(db), hub = new Hub(cfg, db, auth), auto = new Automations(hub);
  // Nach dem Zurückspielen fehlt, was danach dazukam. Für die Apps darf das nicht wie „gelöscht“ aussehen.
  if (restored) db.set('photos.epoch', uid());
  const storage = new Storage(cfg, db), photos = new Photos(cfg, hub, storage), media = new Media(db, storage), connect = new Connect(cfg, db), backups = new Backups(cfg, db), link = new Link(cfg, db, hub), mirror = cfg.storage ? new Mirror(cfg, db, hub, storage, photos) : null, takeout = new Takeout(db, hub, storage, photos), tailnet = new Tailnet(cfg, db, hub), direct = new Direct(cfg, db), passwords = new Passwords(db);
  // Platten und RAID dieses Geräts. Läuft eine Wiederherstellung, warten Fotosuche und Foto-Backup.
  const machine = new Machine(db, hub, storage, () => (['nido', 'nido-speicher'].includes(cfg.host) ? (cfg.home ? 'Nido Server' : 'Nido Speicher') : cfg.host), () => (mirror?.config.choice === 'on' && mirror.config.path ? [{ name: 'Foto-Backup', path: mirror.config.path }] : []));
  const fleet = new Fleet(cfg, db, hub, link, machine), paused = photos.paused, themes = new Themes(cfg.themesDir, cfg.dataDir);
  photos.paused = () => paused() || machine.busy();
  if (mirror) mirror.busy = () => machine.busy();
  // Der Server bringt nur die Verwaltung mit. Die anderen Web-Apps gibt es, wenn sie unter web/ liegen oder NIDO_WEB auf sie zeigt.
  const web = [...['photos', 'files', 'media', ...(cfg.home ? ['control'] : [])].map((n) => ({ prefix: `/${n}/`, dir: join(cfg.webDir, n) })), ...(cfg.home ? [{ prefix: '/', dir: join(cfg.webDir, 'dashboard') }] : [])]
    .filter((a) => cfg.webDir && existsSync(join(a.dir, 'index.html')));
  hub.reach = () => ({ modules: [...(cfg.home ? ['home' as const] : []), ...(cfg.storage ? ['storage' as const] : [])], services: [...(cfg.home ? ['devices', 'connect'] : []), ...(cfg.storage || link.joined ? ['photos', 'files', 'media'] : []), 'passwords'], web: web.map((a) => a.prefix), link: link.state() });
  const router = new Router(auth, cfg, link, [{ prefix: '/admin/', dir: join(cfg.root, 'admin/dist') }, ...web]);
  router.translate = (req, text) => texts.tr(langOf(req.headers, homeLang()), text);
  const live = new Live(hub, link), servers: Server[] = [];

  let closing: Promise<void> | null = null;
  const stop = () => (closing ??= (async () => {
    clearInterval(hourly); clearInterval(nasTimer); engine.close(); quiet?.(); machine.stop(); fleet.stop(); updates.stop(); auto.stop(); link.close(); live.close();
    for (const s of servers) { s.close(); s.closeAllConnections(); }
    await takeout.close(); await mirror?.close(); await hub.plugins.stopAll(); await connect.stop(); await funnel.close(); await tailnet.close(); await direct.close(); hub.close(); db.close();
  })());
  // Docker und Nido OS starten den Dienst nach dem Beenden von selbst neu
  const restart = () => { void stop().then(() => process.exit(0)); };
  // Nach einem Update aus dem Quellcode startet der Starter (deploy/*.cmd) Nido mit Code 75 neu
  const updates = new Updates(cfg, db, hub, () => { hub.flush(); backups.create(true, hub.settings().backupPath); }, () => { void stop().then(() => process.exit(75)); });
  const push = new Push(db, cfg.dataDir);
  // Nido AI: rechnet hier oder auf einem gekoppelten Gerät, das mehr kann. Die Befehle fürs Zuhause bleiben immer hier.
  const engine = new Engine(db, cfg.dataDir);
  engine.onChange = () => hub.emit({ type: 'changed', what: 'ai' });
  const brain = (): Brain | null => {
    const target = db.get<string>('ai.target', '');
    if (target === 'off') return null;
    if (!target) return engine.ready() ? (m, t) => engine.complete(m as never, t) : null;
    return async (m, t) => (await fleet.ask(target, 'POST', '/api/ai/complete', { messages: m, tools: t }, 200000)) as Completion;
  };
  const assistant = new Assistant(hub, auto, brain);
  // Sprachen: Server und Erweiterungen. Fehler gehen in der Sprache der Anfrage zurück, Mitteilungen in der des Handys.
  const texts = new Texts(cfg.root, () => hub.plugins.dirs()), homeLang = (): Lang => pickLang(hub.settings().language);
  push.tr = (l, text) => texts.tr(isLang(l) ? l : homeLang(), text);
  // Jede Meldung auch aufs Handy, an Mitglieder und Admins, die sie auf diesem Gerät haben wollen
  hub.subscribe((ev) => { if (ev.type === 'notification') void push.notify(ev.data, (id) => ['admin', 'member'].includes(auth.user(id)?.role || '')).catch(() => {}); });
  const links = new PhotoLinks(db, auth, photos), funnel = new Funnel(db, tailnet);
  routes(router, { cfg, hub, passwords, links, auto, storage, photos, media, connect, backups, link, mirror, takeout, tailnet, funnel, direct, machine, fleet, themes, updates, push, texts, engine, assistant, brain, restart });

  const http = createServer((q, s) => void router.handle(q, s));
  // Große Videos über langsames WLAN brauchen länger als die üblichen 5 Minuten
  http.requestTimeout = 0; http.headersTimeout = 20000;
  live.attach(http); servers.push(http);
  cfg.port = await listen(http, cfg.port);
  if (cfg.httpsPort > 0) try {
    const pair = await certificate(cfg), tls = createTls(pair, (q, s) => void router.handle(q, s)) as unknown as Server;
    tls.requestTimeout = 0; live.attach(tls); servers.push(tls);
    cfg.httpsPort = await listen(tls, cfg.httpsPort);
    cfg.certId = new X509Certificate(pair.cert).fingerprint256.replaceAll(':', '').toLowerCase();
    await direct.init(pair, (q, s) => void router.handle(q, s));
  } catch (e) { console.warn('HTTPS nicht verfügbar:', errText(e)); }

  const quiet = cfg.mdns ? announce(cfg.port, cfg.host, () => hub.settings().homeName, machine.id) : null;
  machine.start(); fleet.start(); void engine.start();
  if (cfg.home) { hub.plugins.startAll(); void connect.start(); link.start(); } else auto.stop();
  tailnet.start(); if (cfg.storage) funnel.init((q, s) => void router.handle(q, s));
  const chores = async () => {
    await tailnet.remind().catch(() => {}); await direct.look().catch(() => {});
    try { if (auth.setupDone) { hub.flush(); backups.create(false, hub.settings().backupPath); } } catch (e) { hub.notify('warn', errText(e)); }
    db.run('DELETE FROM audit WHERE at < ?', Date.now() - 180 * 86400000);
    db.run('DELETE FROM shares WHERE expires < ?', Date.now()); links.clean();
    db.run('DELETE FROM notifications WHERE at < ?', Date.now() - 30 * 86400000);
    if (!cfg.storage) return;
    await storage.purgeOld().catch(() => {}); await photos.purgeOld();
    await photos.scan(); await media.scan();
  };
  /** NAS-Kachel: Platz kommt von der verbundenen Speicherquelle */
  const nasSpace = async () => {
    for (const d of hub.allDevices()) {
      const src = d.type === 'nas' && storage.sources().find((x) => x.id === d.address?.sourceId), f = src && d.online ? await statfs(src.path).catch(() => null) : null;
      if (f) hub.applyState(d.id, { storageTotal: f.blocks * f.bsize, storageUsed: (f.blocks - f.bfree) * f.bsize }, d.online, d.error);
    }
  };
  // Beim Beenden kann so eine Arbeit noch unterwegs sein, dann ist die Datenbank schon zu
  const quietly = (job: () => Promise<void>) => job().catch((e) => { if (!closing) console.warn('Aufräumen:', errText(e)); });
  const nasTimer = setInterval(() => void quietly(nasSpace), 60000);
  const hourly = setInterval(() => void quietly(chores), 3600000);
  void quietly(chores).then(() => { if (closing) return; mirror?.tick(); if (cfg.storage) void takeout.resume(); });
  return { cfg, db, auth, hub, auto, storage, photos, media, connect, backups, link, mirror, takeout, tailnet, direct, machine, fleet, stop };
}

if (import.meta.main) {
  readArgs(process.argv.slice(2));
  const n = await startNido(), name = n.cfg.home && n.cfg.storage ? 'Nido Server' : n.cfg.home ? 'Nido Home' : 'Nido Speicher';
  console.log(`\n  ${name} ${VERSION} läuft\n\n  Hier am Gerät:  http://localhost:${n.cfg.port}\n  Im Heimnetz:    http://${n.cfg.host}.local:${n.cfg.port}${lanAddresses().map((a) => `\n                  http://${a}:${n.cfg.port}`).join('')}\n  Daten:          ${n.cfg.dataDir}\n`);
  const bye = () => { void n.stop().then(() => process.exit(0)); };
  process.on('SIGINT', bye); process.on('SIGTERM', bye);
}
