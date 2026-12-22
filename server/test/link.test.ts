import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { after, before, test } from 'node:test';
import sharp from 'sharp';
import { App, server, setup, until } from './helpers.ts';

const freePort = () => new Promise<number>((ok) => { const s = createServer().listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); });
let home: Awaited<ReturnType<typeof server>>, disk: Awaited<ReturnType<typeof server>>, anna: App, nas: App, ben: App, jpg: Buffer;

before(async () => {
  home = await server(undefined, { storage: false }); disk = await server(undefined, { home: false, httpsPort: await freePort(), host: 'nido-speicher' });
  anna = await setup(home.base);
  nas = new App(disk.base); nas.token = (await nas.ok('POST', '/api/setup', { name: 'anna', password: 'anderes-geheim-1', homeName: 'Speicher im Keller', wantToken: true })).token;
  await anna.ok('POST', '/api/users', { name: 'Ben', role: 'member', password: 'bens-passwort' });
  ben = await new App(home.base).login('Ben', 'bens-passwort');
  jpg = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#c84' } }).jpeg().toBuffer();
});
after(async () => { await home.clean(); await disk.clean(); });

test('Jeder läuft allein und kann nur seins', async () => {
  const h = await anna.ok('GET', '/api/info'), d = await nas.ok('GET', '/api/info');
  assert.deepEqual([h.modules, h.services], [['home'], ['devices', 'connect', 'passwords']]); assert.deepEqual([d.modules, d.services], [['storage'], ['photos', 'files', 'media', 'passwords']]);
  assert.equal((await anna.req('GET', '/api/photos')).status, 404); assert.equal((await nas.req('POST', '/api/rooms', { name: 'Bad' })).status, 404); assert.equal((await nas.req('GET', '/api/plugins')).status, 404);
  assert.equal((await new App(home.base).req('GET', '/api/photos')).status, 401);
  const up = await nas.req('PUT', '/api/photos?name=IMG_20260101_120000.jpg', new Uint8Array(jpg)); assert.equal(up.status, 200);
});
test('Verknüpfen geht nur mit gültigem Code', async () => {
  assert.equal((await ben.req('POST', '/api/link', { address: disk.base, code: 'AAAAAAAAAA' })).status, 403);
  assert.equal((await anna.req('POST', '/api/link', { address: disk.base, code: 'AAAAAAAAAA' })).status, 400);
  assert.equal((await anna.req('POST', '/api/link', { address: home.base, code: 'AAAAAAAAAA' })).status, 400);
  assert.equal((await anna.req('POST', '/api/link/code', {})).status, 400);
  const { code } = await nas.ok('POST', '/api/link/code', {});
  await anna.ok('POST', '/api/link', { address: disk.base, code });
  assert.equal((await anna.req('POST', '/api/link', { address: disk.base, code })).status, 400, 'Code gilt nur einmal');
  await until(async () => (await anna.ok('GET', '/api/snapshot')).link?.online, 5000, 'Live-Verbindung');
  const s = await anna.ok('GET', '/api/snapshot'); assert.equal(s.link.name, 'Speicher im Keller'); assert.ok(s.services.includes('photos')); assert.ok(s.link.address.startsWith('https://'), 'verschlüsselt');
});
test('Gleicher Name ist dieselbe Person, Rechte kommen von Nido Home', async () => {
  assert.equal((await anna.ok('GET', '/api/photos')).length, 1, 'Annas Foto von vorher');
  assert.equal((await nas.ok('GET', '/api/photos')).length, 1, 'direkt am Speicher bleibt sie angemeldet');
  assert.equal((await ben.ok('GET', '/api/photos')).length, 0);
  assert.equal((await ben.req('GET', '/api/storage')).status, 403); assert.equal((await anna.req('GET', '/api/storage')).status, 200);
});
test('Hochladen, Bereiche, Teilen und Live-Meldungen laufen durch', async () => {
  await ben.connect();
  const up = await ben.ok('PUT', '/api/photos?name=IMG_20260202_120000.jpg', new Uint8Array(await sharp(jpg).resize(700).jpeg().toBuffer()));
  await until(() => ben.events.some((e) => e.type === 'changed' && e.what === 'photos'), 8000, 'Meldung');
  const part = await fetch(`${home.base}/api/photos/${up.id}/original`, { headers: { Authorization: `Bearer ${ben.token}`, Range: 'bytes=0-9' } });
  assert.equal(part.status, 206); assert.equal((await part.arrayBuffer()).byteLength, 10);
  const { key } = await ben.ok('POST', '/api/media-key', {}), x = new App(home.base);
  assert.equal((await x.req('GET', `/api/photos/${up.id}/thumb?mk=${key}`)).status, 200); assert.equal((await x.req('GET', `/api/photos?mk=${key}`)).status, 401);
  assert.equal((await anna.req('GET', `/api/photos/${up.id}/original`)).status, 404, 'privat bleibt privat');
  const me = (await anna.ok('GET', '/api/snapshot')).me.id, al = await ben.ok('POST', '/api/albums', { name: 'Urlaub' }); await ben.ok('PATCH', `/api/albums/${al.id}`, { add: [up.id], sharedWith: [me] });
  assert.equal((await anna.req('GET', `/api/photos/${up.id}/preview`)).status, 200);
  await ben.ok('PUT', '/api/files/content?path=me&name=a.txt', new TextEncoder().encode('Hallo')); const sh = await ben.ok('POST', '/api/shares', { path: 'me/a.txt', hours: 1 });
  assert.equal((await x.req('GET', sh.path)).data, 'Hallo');
  assert.equal((await fetch(`${home.base}/api/files/mkdir`, { method: 'POST', headers: { Authorization: `Bearer ${ben.token}`, 'Content-Type': 'application/json' }, body: '{"path":"me","name":"x"}' })).status, 403, 'CSRF-Kopf fehlt');
});
test('Der Verknüpfungs-Schlüssel öffnet nichts anderes', async () => {
  const key = home.db.get<{ key: string }>('link.target', { key: '' }).key, id = (await anna.ok('GET', '/api/snapshot')).me.id, h = { Authorization: `Link ${key}`, 'X-Nido-User': id, 'X-Nido-Role': 'admin' }, x = new App(disk.base);
  assert.equal((await x.req('GET', '/api/storage', undefined, h)).status, 200); assert.equal((await x.req('GET', '/api/backups', undefined, h)).status, 401); assert.equal((await x.req('POST', '/api/users', {}, h)).status, 401);
  assert.equal((await x.req('GET', '/api/storage', undefined, { ...h, Authorization: 'Link falsch' })).status, 401);
  assert.equal((await new App(home.base).req('GET', '/api/storage', undefined, h)).status, 401, 'Home glaubt den Kopfzeilen nie');
  assert.equal((await ben.req('GET', '/api/storage', undefined, { 'X-Nido-Role': 'admin' })).status, 403);
});
test('Benutzer folgen, Ausfall und Trennen gehen sauber', async () => {
  const id = (await anna.ok('GET', '/api/snapshot')).users.find((u: any) => u.name === 'Ben').id;
  await anna.ok('DELETE', `/api/users/${id}`); await until(() => !disk.auth.user(id), 4000, 'Ben ist auch am Speicher weg');
  await anna.ok('DELETE', '/api/link'); assert.equal((await anna.req('GET', '/api/photos')).status, 404); assert.equal((await anna.ok('GET', '/api/snapshot')).link, null);
  assert.equal((await nas.ok('GET', '/api/snapshot')).link, null); assert.equal((await nas.ok('GET', '/api/photos')).length, 1);
  const { code } = await nas.ok('POST', '/api/link/code', {}); await anna.ok('POST', '/api/link', { address: disk.base, code }); await disk.stop();
  await until(async () => !(await anna.ok('GET', '/api/snapshot')).link.online, 5000, 'Ausfall erkannt');
  const r = await anna.req('GET', '/api/photos'); assert.equal(r.status, 502); assert.match(r.data.error, /nicht erreichbar/); assert.equal((await anna.req('GET', '/api/snapshot')).status, 200);
});
