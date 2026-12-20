import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import sharp from 'sharp';
import { App, server, setup, until } from './helpers.ts';

// Nachgebautes Tailscale: `funnel` schreibt, was in der Datei „sagt“ steht, und läuft weiter, bis es beendet wird
const bin = mkdtempSync(join(tmpdir(), 'fu-')), f = (n: string) => join(bin, n), log = () => (existsSync(f('log')) ? readFileSync(f('log'), 'utf8') : ''), skip = process.platform === 'win32';
let s: Awaited<ReturnType<typeof server>>, admin: App, ben: App, token = '', id = '';
const st = () => admin.ok('GET', '/api/funnel'), target = () => Number(/127\.0\.0\.1:(\d+)/.exec(log().trim().split('\n').filter((l) => l.startsWith('funnel')).pop() || '')?.[1]);
const ONLINE = 'Available on the internet:\n\nhttps://nido-testhaus.tail1.ts.net/\n|-- proxy http://127.0.0.1\n\nPress Ctrl+C to exit.\n';
/** Wie Tailscale: von diesem Gerät, mit der Adresse des Gasts im Kopf */
const ask = (method: string, path: string, body?: object, headers: Record<string, string> = {}) => new Promise<{ status: number; data: any }>((ok, no) => {
  const q = request({ port: target(), host: '127.0.0.1', method, path, headers: { Host: 'nido-testhaus.tail1.ts.net', 'X-Forwarded-For': '203.0.113.7', 'X-Nido': '1', ...(body ? { 'Content-Type': 'application/json', Origin: 'https://nido-testhaus.tail1.ts.net' } : {}), ...headers } }, (r) => { let t = ''; r.on('data', (b) => { t += b; }); r.on('end', () => { let data: any = t; try { data = JSON.parse(t); } catch {} ok({ status: r.statusCode!, data }); }); });
  q.on('error', no); q.end(body && JSON.stringify(body));
});
before(async () => {
  if (skip) return;
  writeFileSync(f('tailscaled'), '#!/bin/sh\ntrap "exit 0" TERM\nwhile :; do sleep 0.05; done\n');
  writeFileSync(f('tailscale'), `#!/bin/sh\nshift 2\ncase "$1" in status) cat ${f('state')};; serve) cat ${f('serve')};; funnel) echo "$@" >> ${f('log')}; trap 'echo ende >> ${f('log')}; exit 0' INT TERM; cat ${f('sagt')}; [ -f ${f('kaputt')} ] && exit 1; while :; do sleep 0.05; [ -f ${f('ja')} ] && { rm ${f('ja')}; printf '${ONLINE.replaceAll('\n', '\\n')}'; }; done;; esac\n`);
  for (const n of ['tailscale', 'tailscaled']) chmodSync(f(n), 0o755);
  writeFileSync(f('state'), JSON.stringify({ BackendState: 'Running', Self: { TailscaleIPs: ['100.90.1.2'], DNSName: 'nido-testhaus.tail1.ts.net.' } })); writeFileSync(f('serve'), '{}'); writeFileSync(f('sagt'), 'Funnel is not enabled on your tailnet.\nTo enable, visit:\n\n https://login.tailscale.com/f/funnel?node=abc123\n\n');
  process.env.NIDO_TAILSCALE = bin; s = await server(); admin = await setup(s.base); await admin.ok('POST', '/api/users', { name: 'Ben', role: 'member', password: 'ben-passwort' }); ben = await new App(s.base).login('Ben', 'ben-passwort');
  id = (await admin.ok('PUT', '/api/photos?name=a.jpg', new Uint8Array(await sharp({ create: { width: 300, height: 200, channels: 3, background: '#357' } }).jpeg().toBuffer()))).id;
  const l = await admin.ok('POST', '/api/photos/links', { name: 'Fest', ids: [id], password: 'geheim', hours: 24, download: true }); token = l.url.split('/l/')[1]; assert.equal(l.local, true);
});
after(async () => { if (!skip) await s.clean(); delete process.env.NIDO_TAILSCALE; rmSync(bin, { recursive: true, force: true }); });

test('Aus, bis ein Admin es einschaltet, und nur mit Tailscale', { skip }, async () => {
  assert.equal((await st()).state, 'off'); assert.equal((await ben.req('GET', '/api/funnel')).status, 403); assert.equal((await ben.req('PATCH', '/api/funnel', { on: true })).status, 403);
  assert.equal((await admin.req('PATCH', '/api/funnel', { on: true })).status, 400); assert.equal(log(), '');
  await admin.ok('PATCH', '/api/tailnet', { on: true }); await until(async () => (await admin.ok('GET', '/api/tailnet')).state === 'online', 5000, 'Tailscale');
});
test('Zustimmung bei Tailscale, dann öffentlich', { skip }, async () => {
  await admin.ok('PATCH', '/api/funnel', { on: true }); await until(async () => (await st()).state === 'approve', 5000, 'Zustimmung'); let x = await st(); assert.equal(x.authUrl, 'https://login.tailscale.com/f/funnel?node=abc123'); assert.equal(x.name, 'nido-testhaus.tail1.ts.net');
  assert.equal((await admin.ok('GET', '/api/photos/links'))[0].local, true, 'noch nicht öffentlich');
  writeFileSync(f('ja'), ''); await until(async () => (await st()).state === 'online', 5000, 'online'); x = await st(); assert.equal(x.url, 'https://nido-testhaus.tail1.ts.net'); assert.equal(x.authUrl, '');
  const l = (await admin.ok('GET', '/api/photos/links'))[0]; assert.equal(l.local, false); assert.equal(l.url, `https://nido-testhaus.tail1.ts.net/l/${token}`);
});
test('Am Gäste-Eingang gibt es nur die Gästeseite', { skip }, async () => {
  for (const p of ['/', '/admin/', '/photos/', '/api/info', '/api/login', '/tv', '/tv/code', '/l/-/tv.js', '/api/photos', `/api/photos/${id}/thumb`, '/s/abc', '/ws', '/l/', `/l/${token}/../../api/info`, `/l/${token}%2f..%2fapi`, '//api/info', `/l/${token}/p/${id}/original`]) assert.equal((await ask('GET', p, undefined, { Authorization: `Bearer ${admin.token}` })).status, 404, p);
  for (const [m, p] of [['POST', '/api/login'], ['POST', `/l/${token}/info`], ['DELETE', `/l/${token}`], ['PUT', `/l/${token}/open`], ['OPTIONS', `/l/${token}`]]) assert.equal((await ask(m, p, {})).status, 404, `${m} ${p}`);
  assert.equal((await ask('GET', `/l/${token}`)).status, 200); assert.equal((await ask('GET', '/l/-/guest.js')).status, 200); assert.deepEqual((await ask('GET', `/l/${token}/info`)).data, { locked: true });
  assert.equal((await ask('PUT', `/l/${token}/upload?name=a.jpg`, {})).status, 403, 'kommt an, ist aber nicht erlaubt');
  const { data } = await ask('POST', `/l/${token}/open`, { password: 'geheim' }); assert.equal((await ask('GET', `/l/${token}/info?k=${data.key}`)).data.name, 'Fest'); assert.equal((await ask('GET', `/l/${token}/p/${id}/preview?k=${data.key}`)).status, 200);
});
test('Raten: je Anschluss gebremst, insgesamt gedeckelt', { skip }, async () => {
  const guess = (ip: string, password = 'falsch') => ask('POST', `/l/${token}/open`, { password }, { 'X-Forwarded-For': ip }).then((r) => r.status);
  for (let i = 0; i < 5; i++) assert.equal(await guess('198.51.100.1'), 403); assert.equal(await guess('198.51.100.1', 'geheim'), 429); assert.equal(await guess('198.51.100.2', 'geheim'), 200, 'andere kommen weiter hinein');
  for (let i = 0; i < 5; i++) await guess(`2001:db8:1:2::${i}`); assert.equal(await guess('2001:db8:1:2::99', 'geheim'), 429, 'IPv6-Anschluss zählt zusammen');
  for (let i = 0; i < 25; i++) await guess(`192.0.2.${i}`); assert.equal(await guess('192.0.2.200', 'geheim'), 429);
});
test('Ausschalten schließt sofort, Neustart öffnet wieder, belegte Ports bleiben unberührt', { skip }, async () => {
  const port = target(); await admin.ok('PATCH', '/api/funnel', { on: false }); assert.match(log(), /ende/); await assert.rejects(fetch(`http://127.0.0.1:${port}/l/${token}`)); assert.equal((await admin.ok('GET', '/api/photos/links'))[0].local, true);
  writeFileSync(f('serve'), JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { 'nido-testhaus.tail1.ts.net:443': {} } })); writeFileSync(f('sagt'), ONLINE.replace('.net/', '.net:8443/'));
  await admin.ok('PATCH', '/api/funnel', { on: true }); await until(async () => (await st()).state === 'online', 5000, 'online'); assert.equal((await st()).url, 'https://nido-testhaus.tail1.ts.net:8443'); assert.match(log().trim().split('\n').pop()!, /--https=8443/);
  const ends = () => log().split('ende').length, n = ends(); await s.stop(); assert.equal(ends(), n + 1, 'mit Nido endet auch der Zugang');
});
test('Fehler erklärt Nido verständlich', { skip }, async () => {
  writeFileSync(f('kaputt'), ''); writeFileSync(f('sagt'), 'Access denied: serve config denied\n'); Object.assign(s, await server(s.dir)); admin = await new App(s.base).login('Anna', 'sehr-geheim-1');
  await admin.ok('PATCH', '/api/funnel', { on: false }); await until(async () => (await admin.ok('GET', '/api/tailnet')).state === 'online', 5000, 'Tailscale'); await admin.ok('PATCH', '/api/funnel', { on: true });
  await until(async () => (await st()).state === 'error', 5000, 'Fehler'); assert.match((await st()).error, /operator/); await admin.ok('PATCH', '/api/funnel', { on: false }); assert.equal((await st()).state, 'off');
});
