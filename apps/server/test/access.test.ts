import assert from 'node:assert/strict';
import { request } from 'node:http';
import { after, before, test } from 'node:test';
import { App, server, setup, until } from './helpers.ts';

let s: Awaited<ReturnType<typeof server>>, admin: App, guest: App, living = '', bed = ''; const id: Record<string, string> = {};
const cmd = (a: App, dev: string, command: object, pin?: string) => a.req('POST', `/api/devices/${encodeURIComponent(dev)}/command`, { command, pin });
before(async () => {
  s = await server(); admin = await setup(s.base);
  await admin.ok('PATCH', '/api/plugins/demo', { enabled: true });
  living = (await admin.ok('POST', '/api/rooms', { name: 'Wohnzimmer' })).id; bed = (await admin.ok('POST', '/api/rooms', { name: 'Schlafzimmer' })).id;
  const found = await admin.ok('POST', '/api/discover', {});
  for (const [k, r] of [['stehlampe', living], ['deckenlampe', bed], ['haustuer', living]]) id[k] = (await admin.ok('POST', '/api/devices', { integration: 'demo', device: found.find((d: any) => d.key === k), roomId: r })).id;
  await admin.ok('POST', '/api/users', { name: 'Gast', role: 'guest', password: 'gast-passwort', roomIds: [living] });
  await admin.ok('POST', '/api/users', { name: 'Ben', role: 'member', password: 'ben-passwort' });
  guest = await (await new App(s.base).login('Gast', 'gast-passwort')).connect();
});
after(() => s.clean());

test('Einrichtung geht nur einmal, keine einfachen PINs', async () => {
  assert.equal((await new App(s.base).req('POST', '/api/setup', { name: 'X', password: '12345678', homeName: 'x' })).status, 403);
  for (const pin of ['1234', '0000', '4321']) assert.equal((await admin.req('PATCH', '/api/me', { oldPassword: 'sehr-geheim-1', pin })).status, 400);
});
test('Gast sieht und schaltet nur freigegebene Räume', async () => {
  assert.deepEqual(guest.snap!.rooms.map((r) => r.id), [living]);
  assert.ok(guest.snap!.devices.every((d) => d.roomId === living && d.address === undefined));
  assert.deepEqual(guest.snap!.users.map((u) => u.name), ['Gast']);
  assert.equal((await cmd(guest, id.deckenlampe, { on: false })).status, 404);
  assert.equal((await cmd(guest, id.stehlampe, { on: true })).status, 200);
  assert.equal((await cmd(guest, id.haustuer, { lock: 'unlock' }, '4826')).status, 403);
  assert.equal((await guest.send({ type: 'command', deviceId: id.deckenlampe, command: { on: true } })).ok, false);
  const before = guest.events.length;
  await cmd(admin, id.deckenlampe, { brightness: 33 }); await cmd(admin, id.stehlampe, { brightness: 44 });
  await until(() => guest.events.length > before, 2000);
  assert.ok(!JSON.stringify(guest.events.slice(before)).includes('deckenlampe'));
  const scene = await admin.ok('POST', '/api/scenes', { name: 'Alles', actions: [{ deviceId: id.deckenlampe, command: { on: true } }, { deviceId: id.stehlampe, command: { on: true } }] });
  assert.equal((await guest.req('POST', `/api/scenes/${scene.id}/run`, {})).status, 403);
});
test('Jede Adresse prüft die Rolle', async () => {
  const ben = await new App(s.base).login('Ben', 'ben-passwort'), nobody = new App(s.base);
  for (const p of ['/api/plugins', '/api/audit', '/api/storage', '/api/storage/browse', '/api/backups', '/api/connect', '/api/store']) {
    assert.equal((await ben.req('GET', p)).status, 403, p); assert.equal((await guest.req('GET', p)).status, 403, p); assert.equal((await nobody.req('GET', p)).status, 401, p);
  }
  for (const p of ['/api/files', '/api/photos', '/api/albums', '/api/media', '/api/sessions']) { assert.equal((await guest.req('GET', p)).status, 403, p); assert.equal((await nobody.req('GET', p)).status, 401, p); }
  assert.equal((await ben.req('POST', '/api/users', { name: 'Y', role: 'admin', password: '12345678' })).status, 403);
  assert.equal((await ben.req('PATCH', `/api/devices/${encodeURIComponent(id.stehlampe)}`, { address: { ip: '1.2.3.4' } })).status, 403);
  assert.equal((await ben.req('POST', '/api/pair', { wall: { name: 'W', roomIds: [] } })).status, 403);
});
test('Abmelden aus der Ferne wirkt sofort, Passwortwechsel auch', async () => {
  const g2 = await (await new App(s.base).login('Gast', 'gast-passwort')).connect();
  const list = await admin.ok('GET', '/api/sessions?all=1'); const mine = list.filter((x: any) => x.userName === 'Gast').sort((a: any, b: any) => b.createdAt - a.createdAt)[0];
  await admin.ok('DELETE', `/api/sessions/${mine.id}`);
  await until(() => g2.events.some((e) => e.type === 'bye'), 2000); assert.equal((await g2.req('GET', '/api/snapshot')).status, 401);
  const b1 = await new App(s.base).login('Ben', 'ben-passwort'), b2 = await new App(s.base).login('Ben', 'ben-passwort');
  assert.equal((await b1.req('PATCH', '/api/me', { oldPassword: 'falsch', password: 'neues-passwort' })).status, 403);
  await b1.ok('PATCH', '/api/me', { oldPassword: 'ben-passwort', password: 'neues-passwort' });
  assert.equal((await b1.req('GET', '/api/snapshot')).status, 200); assert.equal((await b2.req('GET', '/api/snapshot')).status, 401);
});
test('Abgelaufener Gast kommt nicht mehr rein', async () => {
  const u = await admin.ok('POST', '/api/users', { name: 'Kurz', role: 'guest', password: 'kurz-passwort', expiresAt: Date.now() + 60000 }), k = await new App(s.base).login('Kurz', 'kurz-passwort');
  await admin.ok('PATCH', `/api/users/${u.id}`, { expiresAt: Date.now() - 1 });
  assert.equal((await k.req('GET', '/api/snapshot')).status, 401);
});
test('Wand-Tablet: koppeln per Code, Tür mit persönlicher PIN, Code gilt nur einmal', async () => {
  const p = await admin.ok('POST', '/api/pair', { wall: { name: 'Flur', roomIds: [living] } });
  assert.match(p.qr, /<svg/); assert.ok(!p.url.includes('127.0.0.1') && p.url.includes('#pair='));
  const w = new App(s.base); w.token = (await w.ok('POST', '/api/pair/claim', { code: p.code.toLowerCase(), wantToken: true })).token;
  assert.equal((await new App(s.base).req('POST', '/api/pair/claim', { code: p.code })).status, 403);
  assert.equal((await w.req('GET', '/api/files')).status, 403); assert.equal((await w.req('PATCH', '/api/me', { home: true })).status, 403);
  assert.equal((await cmd(w, id.haustuer, { lock: 'unlock' })).data.needsPin, true); assert.equal((await cmd(w, id.haustuer, { lock: 'unlock' }, '4826')).status, 200);
  assert.equal((await w.req('POST', '/api/wall/unlock', { pin: '1111' })).status, 403); assert.equal((await w.req('POST', '/api/wall/unlock', { pin: '4826' })).status, 200);
});
test('Unterwegs: Türen nur nach Freigabe', async () => {
  const far = (pin: string) => admin.req('POST', `/api/devices/${encodeURIComponent(id.haustuer)}/command`, { command: { lock: 'unlock' }, pin }, { 'X-Forwarded-For': '10.0.0.1' });
  assert.equal((await far('4826')).status, 403); await admin.ok('PATCH', '/api/settings', { remoteLocks: true }); assert.equal((await far('4826')).status, 200);
  assert.ok((await admin.ok('GET', '/api/audit')).some((a: any) => a.remote && a.detail.includes('aufgeschlossen')));
});
test('CSRF, fremde Webseiten und Cookies', async () => {
  const r = await fetch(`${s.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nido': '1' }, body: JSON.stringify({ name: 'Anna', password: 'sehr-geheim-1' }) });
  const c = r.headers.get('set-cookie')!; assert.match(c, /HttpOnly; SameSite=Strict/); assert.equal((await r.json() as any).token, undefined);
  const cookie = c.split(';')[0], go = (h: Record<string, string>) => fetch(`${s.base}/api/rooms`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...h }, body: '{"name":"Z"}' }).then((x) => x.status);
  assert.equal(await go({}), 403); assert.equal(await go({ 'X-Nido': '1', Origin: 'https://boese.example' }), 403); assert.equal(await go({ 'X-Nido': '1' }), 200);
  assert.equal((await fetch(`${s.base}/api/rooms`, { method: 'OPTIONS', headers: { Origin: 'https://boese.example' } })).status, 403);
  assert.equal((await fetch(`${s.base}/api/rooms`, { method: 'OPTIONS', headers: { Origin: 'capacitor://localhost' } })).headers.get('access-control-allow-origin'), 'capacitor://localhost');
});
test('Web-Apps geben keine anderen Dateien heraus', async () => {
  const raw = (path: string) => new Promise<number>((ok) => request(`${s.base}`, { path }, (r) => { r.resume(); ok(r.statusCode!); }).end());
  for (const p of ['/../package.json', '/admin/..%2f..%2fpackage.json', '/admin/..%5c..%5cpackage.json', '/admin/%2e%2e/%2e%2e/src/main.ts']) assert.notEqual(await raw(p), 200, p);
});
test('Passwort raten wird gebremst', async () => {
  const x = new App(s.base); let last = 0; for (let i = 0; i < 7; i++) last = (await x.req('POST', '/api/login', { name: 'Anna', password: 'nein' })).status;
  assert.equal(last, 429); assert.equal((await admin.req('GET', '/api/snapshot')).status, 200);
});
