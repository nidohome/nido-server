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

test('Hochladen: in das Album, mit Namen, aber nicht mehr als erlaubt', async () => {
  const { id } = await admin.ok('POST', '/api/albums', { name: 'Party' }); await admin.ok('PATCH', `/api/albums/${id}`, { add: [mine[0]] });
  for (const b of [{ ids: mine, upload: true }, { albumId: id, look: false }]) assert.equal((await admin.req('POST', '/api/photos/links', { name: 'x', hours: 1, download: true, ...b })).status, 400);
  const a = await jpg('#10a0b0'), b = await jpg('#b0a010'), l = await make({ albumId: id, upload: true, limit: 1e6, password: 'party1' }), t = tok(l), { key } = await guest.ok('POST', `/l/${t}/open`, { password: 'party1' });
  const up = (n: string, d: Uint8Array, k = key, q = '') => guest.req('PUT', `/l/${t}/upload?k=${k}&name=${encodeURIComponent(n)}${q}`, d), info = () => guest.ok('GET', `/l/${t}/info?k=${key}`), link = async () => (await admin.ok('GET', '/api/photos/links')).find((x: any) => x.id === l.id);
  assert.equal((await up('a.jpg', a, '')).status, 403); assert.equal((await up('a.jpg', a, key, '&by=%20Lisa%0A%20M.%20')).status, 200); let v = await info(); assert.equal(v.upload, true); assert.equal(v.photos.length, 2);
  const neu = v.photos.find((p: any) => p.id !== mine[0]).id, p = (await admin.ok('GET', `/api/photos?album=${id}`)).find((x: any) => x.id === neu); assert.equal(p.caption, 'Von Lisa M.'); assert.equal(p.lat, 50); assert.equal((await link()).used, a.length); assert.equal((await link()).uploads, 1);
  assert.equal((await up('nochmal.jpg', a)).status, 200); assert.equal((await link()).used, a.length, 'doppelt zählt nicht');
  for (const [n, d] of [['x.exe', a], ['x.svg', a], ['x.jpg', new TextEncoder().encode('<script>alert(1)</script> und mehr')], ['x.mp4', a], ['x.jpg', new Uint8Array(3)], ['../../x', a]] as Array<[string, Uint8Array]>) assert.ok([400, 415].includes((await up(n, d)).status), n);
  assert.equal((await link()).used, a.length, 'Abgelehntes gibt den Platz frei'); s.db.run('UPDATE photo_links SET max_bytes = used + ? WHERE id = ?', b.length + 10, l.id);
  assert.deepEqual((await Promise.all([up('b.jpg', b), up('c.jpg', await jpg('#33dd11')), up('d.jpg', await jpg('#dd1133'))])).map((r) => r.status).sort(), [200, 507, 507], 'gleichzeitig nicht über die Grenze'); assert.equal((await info()).photos.length, 3);
  // Was schon da ist, darf ein Gast nicht sichtbar machen
  s.db.run('UPDATE photo_links SET max_bytes = 1000000000 WHERE id = ?', l.id); assert.equal((await up('meins.jpg', await jpg('#22aa22'))).status, 200); v = await info(); assert.ok(!v.photos.some((x: any) => x.id === mine[1]));
  const only = tok(await make({ albumId: id, upload: true, look: false })), o = await guest.ok('GET', `/l/${only}/info`); assert.deepEqual([o.look, o.upload, o.photos], [false, true, []]); for (const z of ['thumb', 'preview', 'file']) assert.equal((await guest.req('GET', `/l/${only}/p/${mine[0]}/${z}`)).status, 404);
  assert.equal((await guest.req('PUT', `/l/${only}/upload?name=e.jpg`, await jpg('#0f0f0f'))).status, 200);
  const look = tok(await make({ albumId: id })); assert.equal((await guest.req('PUT', `/l/${look}/upload?name=e.jpg`, b)).status, 403); await admin.ok('DELETE', `/api/photos/links/${l.id}`); assert.equal((await up('e.jpg', b)).status, 404);
});

test('Live-Album: eigener Schlüssel, Neues und Gelöschtes, QR-Code ohne Passwort', async () => {
  const { id } = await admin.ok('POST', '/api/albums', { name: 'Feier live' }); await admin.ok('PATCH', `/api/albums/${id}`, { add: [mine[0]] });
  const l = await make({ albumId: id, upload: true, look: false, password: 'geheim' }), t = tok(l); assert.equal((await guest.req('GET', `/l/${t}/live/info?tv=`)).status, 403);
  assert.equal((await ben.req('POST', `/api/photos/links/${l.id}/live`, {})).status, 404); const x = await admin.ok('POST', `/api/photos/links/${l.id}/live`, {}), tv = x.url.split('#')[1]; assert.equal((await admin.ok('POST', `/api/photos/links/${l.id}/live`, {})).url, x.url, 'bleibt gleich'); assert.match(x.qr, /<svg/); assert.match(x.tv, /\/tv$/);
  const info = (v = '', k = tv) => guest.req('GET', `/l/${t}/live/info?tv=${k}&v=${v}`); for (const k of ['', 'falsch', t]) assert.equal((await info('', k)).status, 403);
  let d = (await info()).data; assert.equal(d.name, 'Urlaub'); assert.deepEqual(d.photos.map((p: any) => p.id), [mine[0]]); assert.deepEqual((await info(d.v)).data, { same: true }); assert.equal((await guest.req('GET', `/l/${t}/p/${mine[0]}/preview?tv=${tv}`)).status, 200); assert.equal((await guest.req('GET', `/l/${t}/p/${mine[0]}/preview?tv=falsch`)).status, 403); assert.equal((await guest.req('GET', `/l/${t}/p/${mine[0]}/file?tv=${tv}`)).status, 403, 'kein Original');
  // Der QR-Code führt hinein, ohne dass jemand das Passwort tippt, aber nicht zu den Fotos
  const key = x.join.split('#k=')[1]; const g = await guest.ok('GET', `/l/${t}/info?k=${key}`); assert.equal(g.locked, false); assert.deepEqual(g.photos, []); assert.equal((await guest.req('PUT', `/l/${t}/upload?k=${key}&name=neu.jpg&by=Tom`, await jpg('#fa8072'))).status, 200);
  const n = (await info(d.v)).data; assert.equal(n.photos.length, 2); assert.equal(n.photos[1].by, 'Tom', 'Neues steht hinten'); assert.equal(n.photos[0].by, undefined); await admin.ok('POST', '/api/photos/trash', { ids: [n.photos[1].id], on: true }); assert.equal((await info(n.v)).data.photos.length, 1);
  const qr = await guest.req('GET', `/l/${t}/live/qr.svg?tv=${tv}`); assert.match(qr.data, /<svg/); assert.equal((await guest.req('GET', `/l/${t}/live/qr.svg?tv=x`)).status, 403);
  await admin.ok('DELETE', `/api/photos/links/${l.id}`); assert.equal((await info()).status, 404);
});
test('Fernseher mit Code verbinden', async () => {
  const l = await make({ ids: mine }), s1 = await guest.ok('POST', '/tv/code', {}), s2 = await guest.ok('POST', '/tv/code', {}); assert.match(s1.code, /^\d{6}$/); assert.notEqual(s1.code, s2.code); assert.equal((await guest.ok('GET', `/tv/code?id=${s1.id}`)).path, undefined);
  assert.equal((await guest.req('POST', `/api/photos/links/${l.id}/tv`, { code: s1.code })).status, 401); assert.equal((await ben.req('POST', `/api/photos/links/${l.id}/tv`, { code: s1.code })).status, 404); assert.equal((await admin.req('POST', `/api/photos/links/${l.id}/tv`, { code: '12' })).status, 404);
  await admin.ok('POST', `/api/photos/links/${l.id}/tv`, { code: `${s1.code.slice(0, 3)} ${s1.code.slice(3)}` }); const { path } = await guest.ok('GET', `/tv/code?id=${s1.id}`); assert.match(path, /^\/l\/[\w-]+\/live#[\w-]+$/); assert.equal((await guest.req('GET', path.split('#')[0])).status, 200);
  assert.equal((await guest.req('GET', `/tv/code?id=${s1.id}`)).status, 404, 'nur einmal'); assert.equal((await guest.ok('GET', `/tv/code?id=${s2.id}`)).path, undefined); assert.equal((await guest.req('GET', `/tv/code?id=${s2.id}`, undefined, { 'X-Forwarded-For': '203.0.113.9' })).status, 403, 'nicht von außen'); assert.equal((await guest.req('GET', '/tv')).status, 200);
});
