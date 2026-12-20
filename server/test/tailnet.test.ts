import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { isLocalIp } from '../src/core/util.ts';
import { App, server, setup, until } from './helpers.ts';

// Nachgebautes Tailscale: Der Stand liegt in einer Datei, die der Test ändert
const bin = mkdtempSync(join(tmpdir(), 'ts-')), state = join(bin, 'state.json'), log = join(bin, 'log');
const put = (v: object) => writeFileSync(state, JSON.stringify(v)), calls = () => (existsSync(log) ? readFileSync(log, 'utf8') : '');
let s: Awaited<ReturnType<typeof server>>, admin: App, ben: App;
const st = () => admin.ok('GET', '/api/tailnet'), skip = process.platform === 'win32';
before(async () => {
  if (skip) return;
  writeFileSync(join(bin, 'tailscaled'), `#!/bin/sh\necho "daemon $@" >> ${log}\n[ -f ${bin}/kaputt ] && { echo "open /dev/net/tun: operation not permitted" >&2; exit 1; }\ntrap 'echo ende >> ${log}; exit 0' TERM\nwhile :; do sleep 0.05; done\n`);
  writeFileSync(join(bin, 'tailscale'), `#!/bin/sh\ncase "$3" in status) cat ${state};; *) echo "cli $3 $4 $5 $6 $7" >> ${log};; esac\n`);
  for (const f of ['tailscale', 'tailscaled']) chmodSync(join(bin, f), 0o755);
  process.env.NIDO_TAILSCALE = bin; put({ BackendState: 'NeedsLogin' });
  s = await server(undefined, { httpsPort: 18443 }); admin = await setup(s.base); await admin.ok('POST', '/api/users', { name: 'Ben', role: 'member', password: 'ben-passwort' }); ben = await new App(s.base).login('Ben', 'ben-passwort');
});
after(async () => { if (!skip) await s.clean(); delete process.env.NIDO_TAILSCALE; rmSync(bin, { recursive: true, force: true }); });

test('Zugriff über Tailscale gilt als unterwegs, auch über IPv6', () => {
  for (const ip of ['100.64.0.1', '100.101.102.103', '100.127.255.254', 'fd7a:115c:a1e0::53', '::ffff:100.90.1.2']) assert.equal(isLocalIp(ip), false, ip);
  for (const ip of ['192.168.178.5', '10.0.0.3', 'fd12:3456::1', '127.0.0.1']) assert.equal(isLocalIp(ip), true, ip);
  assert.equal(isLocalIp('100.63.0.1'), false); assert.equal(isLocalIp('100.128.0.1'), false);
});
test('Aus, bis es jemand einschaltet. Nur Admins', { skip }, async () => {
  assert.equal((await st()).state, 'off'); assert.equal(calls(), ''); assert.equal((await ben.req('GET', '/api/tailnet')).status, 403); assert.equal((await ben.req('PATCH', '/api/tailnet', { on: true })).status, 403);
  const r = await ben.ok('GET', '/api/reach'); assert.deepEqual(r.away, []); assert.ok(r.home.every((u: string) => /^https:\/\/[\d.]+:18443$/.test(u)));
});
test('Einschalten, anmelden, verbunden', { skip }, async () => {
  await admin.ok('PATCH', '/api/tailnet', { on: true }); assert.equal((await st()).state, 'starting');
  await until(() => calls().includes('cli up') && calls().includes('daemon'), 5000, 'up'); assert.match(calls(), /--tun=nido-ts/); assert.ok(!calls().includes('userspace')); assert.match(calls(), /--hostname=nido-testhaus --accept-dns=false --accept-routes=false --netfilter-mode=off/);
  put({ BackendState: 'NeedsLogin', AuthURL: 'https://login.tailscale.com/a/abc123' }); let x = await st(); assert.equal(x.state, 'login'); assert.equal(x.authUrl, 'https://login.tailscale.com/a/abc123'); assert.match(x.qr, /<svg/); assert.deepEqual((await ben.ok('GET', '/api/reach')).away, []);
  // Nur echte Anmeldeadressen kommen als Link in die Verwaltung
  put({ BackendState: 'NeedsLogin', AuthURL: 'javascript:alert(1)' }); assert.equal((await st()).authUrl, '');
  put({ BackendState: 'NeedsMachineAuth' }); assert.equal((await st()).state, 'approve');
  const exp = Date.now() + 10 * 86400000; put({ BackendState: 'Running', Self: { TailscaleIPs: ['fd7a:115c:a1e0::9', '100.90.1.2'], DNSName: 'nido-testhaus.tail1.ts.net.', KeyExpiry: new Date(exp).toISOString() } });
  x = await st(); assert.deepEqual([x.state, x.ip, x.name, x.expiresAt], ['online', '100.90.1.2', 'nido-testhaus.tail1.ts.net', exp]); assert.deepEqual((await ben.ok('GET', '/api/reach')).away, ['https://100.90.1.2:18443']);
  const told = async () => (await admin.ok('GET', '/api/snapshot')).notifications.filter((n: any) => n.text.includes('läuft am')).length; await s.tailnet.remind(); await s.tailnet.remind(); assert.equal(await told(), 1);
});
test('Nach Neustart wieder da, Ausschalten beendet es wirklich', { skip }, async () => {
  const n = calls().split('daemon').length; await s.stop(); assert.match(calls(), /ende/); Object.assign(s, await server(s.dir, { httpsPort: 18443 })); admin = await new App(s.base).login('Anna', 'sehr-geheim-1');
  await until(() => calls().split('daemon').length > n, 5000, 'startet wieder'); await until(async () => (await st()).state === 'online', 5000, 'online');
  await admin.ok('POST', '/api/tailnet/logout', {}); assert.match(calls(), /cli logout/); assert.equal((await st()).state, 'off'); assert.deepEqual((await admin.ok('GET', '/api/reach')).away, []);
});
test('Fehlende Rechte erklärt Nido verständlich', { skip }, async () => {
  writeFileSync(join(bin, 'kaputt'), ''); await admin.ok('PATCH', '/api/tailnet', { on: true }); await until(async () => (await st()).state === 'error', 5000, 'Fehler'); assert.match((await st()).error, /net\/tun/); await admin.ok('PATCH', '/api/tailnet', { on: false }); assert.equal((await st()).state, 'off');
});
