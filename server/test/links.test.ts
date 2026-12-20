import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import sharp from 'sharp';
import { App, server, setup } from './helpers.ts';

let s: Awaited<ReturnType<typeof server>>, admin: App, ben: App, guest: App, benId = '', mine: string[] = [], bens = '';
const jpg = async (c: string) => new Uint8Array(await sharp({ create: { width: 900, height: 600, channels: 3, background: c } }).jpeg().withExif({ IFD0: { Model: 'Testkamera' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '50/1 0/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '8/1 0/1 0/1' } }).toBuffer());
const tok = (l: any) => l.url.split('/l/')[1] as string;
const make = (b: object, who = admin) => who.ok('POST', '/api/photos/links', { name: 'Urlaub', hours: 24, download: true, ...b });
before(async () => {
  s = await server(); admin = await setup(s.base); guest = new App(s.base);
  benId = (await admin.ok('POST', '/api/users', { name: 'Ben', role: 'member', password: 'ben-passwort' })).id; ben = await new App(s.base).login('Ben', 'ben-passwort');
  for (const c of ['#aa2222', '#22aa22', '#2222aa']) mine.push((await admin.ok('PUT', `/api/photos?name=${c.slice(1)}.jpg`, await jpg(c))).id);
  bens = (await ben.ok('PUT', '/api/photos?name=ben.jpg', await jpg('#777711'))).id;
});
after(() => s.clean());

test('Ausgewählte Fotos: nur genau diese, Original und Vorschau', async () => {
  const l = await make({ ids: mine.slice(0, 2) }), t = tok(l); assert.equal(l.count, 2); assert.equal(l.token, undefined); assert.equal(l.local, true);
  const v = await guest.ok('GET', `/l/${t}/info`); assert.deepEqual(v.photos.map((p: any) => p.id).sort(), mine.slice(0, 2).sort()); assert.equal(v.name, 'Urlaub'); assert.ok(!JSON.stringify(v).includes('.jpg'), 'keine Dateinamen');
  const pic = await fetch(`${s.base}/l/${t}/p/${mine[0]}/preview`); assert.equal(pic.status, 200); assert.equal((await sharp(Buffer.from(await pic.arrayBuffer())).metadata()).exif, undefined, 'Vorschau ohne Aufnahmeort');
  const file = await guest.req('GET', `/l/${t}/p/${mine[0]}/file?dl=1`); assert.equal(file.status, 200); assert.match(file.headers.get('content-disposition')!, /^attachment/);
  for (const size of ['thumb', 'preview', 'file']) for (const id of [mine[2], bens, 'x']) assert.equal((await guest.req('GET', `/l/${t}/p/${id}/${size}`)).status, 404);
  assert.equal((await guest.req('GET', `/api/photos/${mine[0]}/thumb`)).status, 401); assert.equal((await guest.req('GET', '/api/photos/links')).status, 401);
  assert.equal((await admin.ok('GET', '/api/photos/links'))[0].views, 1);
});
test('Passwort: ohne es kein Name und kein Bild, Raten wird gebremst', async () => {
  const t = tok(await make({ ids: mine, password: 'geheim' })), other = tok(await make({ ids: mine, password: 'geheim' }));
  assert.deepEqual(await guest.ok('GET', `/l/${t}/info`), { locked: true }); for (const k of ['', '?k=falsch']) assert.equal((await guest.req('GET', `/l/${t}/p/${mine[0]}/thumb${k}`)).status, 403);
  assert.equal((await guest.req('POST', `/l/${t}/open`, { password: 'falsch' })).status, 403); const { key } = await guest.ok('POST', `/l/${t}/open`, { password: 'geheim' });
  assert.equal((await guest.ok('GET', `/l/${t}/info?k=${key}`)).photos.length, 3); assert.equal((await guest.req('GET', `/l/${t}/p/${mine[0]}/thumb?k=${key}`)).status, 200);
  assert.deepEqual(await guest.ok('GET', `/l/${other}/info?k=${key}`), { locked: true }, 'Schlüssel gilt nur für einen Link');
  assert.ok(!JSON.stringify(s.db.all('SELECT * FROM photo_links')).includes('geheim')); assert.equal((await admin.req('POST', '/api/photos/links', { name: 'x', hours: 1, download: true, ids: mine, password: 'abc' })).status, 400);
  for (let i = 0; i < 5; i++) await guest.req('POST', `/l/${other}/open`, { password: 'falsch' }); assert.equal((await guest.req('POST', `/l/${other}/open`, { password: 'geheim' })).status, 429);
});
test('Ohne Herunterladen gibt es kein Original', async () => {
  const t = tok(await make({ ids: mine, download: false })); for (const q of ['', '?dl=1']) assert.equal((await guest.req('GET', `/l/${t}/p/${mine[0]}/file${q}`)).status, 403);
  assert.equal((await guest.req('GET', `/l/${t}/p/${mine[0]}/preview`)).status, 200);
});
test('Album: wächst mit, aber ohne die Fotos der anderen', async () => {
  const { id } = await admin.ok('POST', '/api/albums', { name: 'Feier' }); await admin.ok('PATCH', `/api/albums/${id}`, { sharedWith: [benId], add: [mine[0]] }); await ben.ok('PATCH', `/api/albums/${id}`, { add: [bens] });
  assert.equal((await ben.req('POST', '/api/photos/links', { name: 'x', hours: 1, download: true, albumId: id })).status, 403); assert.equal((await ben.req('POST', '/api/photos/links', { name: 'x', hours: 1, download: true, ids: [mine[0]] })).status, 404);
  const t = tok(await make({ albumId: id })), seen = async () => (await guest.ok('GET', `/l/${t}/info`)).photos.map((p: any) => p.id); assert.deepEqual(await seen(), [mine[0]]); assert.equal((await guest.req('GET', `/l/${t}/p/${bens}/thumb`)).status, 404);
  await admin.ok('PATCH', `/api/albums/${id}`, { add: [mine[1]] }); assert.equal((await seen()).length, 2);
  await admin.ok('POST', '/api/photos/trash', { ids: [mine[1]], on: true }); assert.deepEqual(await seen(), [mine[0]]); assert.equal((await guest.req('GET', `/l/${t}/p/${mine[1]}/preview`)).status, 404); await admin.ok('POST', '/api/photos/trash', { ids: [mine[1]], on: false });
  await admin.ok('DELETE', `/api/albums/${id}`); assert.equal((await guest.req('GET', `/l/${t}/info`)).status, 404);
});
test('Ablauf und Löschen wirken sofort, fremde Links sind tabu', async () => {
  const l = await make({ ids: mine }), t = tok(l); assert.equal((await ben.ok('GET', '/api/photos/links')).length, 0); assert.equal((await ben.req('DELETE', `/api/photos/links/${l.id}`)).status, 404);
  s.db.run('UPDATE photo_links SET expires = 1 WHERE id = ?', l.id); assert.equal((await guest.req('GET', `/l/${t}/info`)).status, 404); assert.equal((await guest.req('GET', `/l/${t}/p/${mine[0]}/thumb`)).status, 404);
  const n = await make({ ids: mine, hours: 0 }); assert.equal(n.expires, 0); assert.equal((await guest.req('GET', `/l/${tok(n)}/info`)).status, 200); await admin.ok('DELETE', `/api/photos/links/${n.id}`); assert.equal((await guest.req('GET', `/l/${tok(n)}/info`)).status, 404);
});
test('Gästeseite: strenge Regeln, keine fremden Dateien', async () => {
  const r = await guest.req('GET', '/l/irgendwas'); assert.equal(r.status, 200); assert.match(r.headers.get('content-security-policy')!, /default-src 'none'/); assert.match(r.headers.get('x-robots-tag')!, /noindex/);
  assert.equal((await guest.req('GET', '/l/-/guest.js')).status, 200); for (const f of ['index.html', '..%2Fmain.ts', 'x.js']) assert.equal((await guest.req('GET', `/l/-/${f}`)).status, 404);
});
