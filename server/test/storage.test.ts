import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import sharp from 'sharp';
import { wgKeys } from '../src/network/connect.ts';
import { parse } from '../src/storage/media.ts';
import { dateFromName } from '../src/storage/photos.ts';
import { App, fakeWireguard, server, setup, until } from './helpers.ts';

let s: Awaited<ReturnType<typeof server>>, admin: App, ben: App, benId = '', nas = '', src = '';
const jpg = (color: string, date?: string, gps = false) => sharp({ create: { width: 800, height: 600, channels: 3, background: color } }).jpeg().withExif({ IFD0: { Model: 'Testkamera' }, ...(date ? { IFD2: { DateTimeOriginal: date } } : {}), ...(gps ? { IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '52/1 30/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '13/1 24/1 0/1' } } : {}) }).toBuffer();
const E = encodeURIComponent;
const wireguard = fakeWireguard();
before(async () => {
  nas = mkdtempSync(join(tmpdir(), 'nas-')); mkdirSync(join(nas, 'Urlaub')); mkdirSync(join(nas, 'Serien/Dark/Staffel 1'), { recursive: true });
  writeFileSync(join(nas, 'Urlaub/strand.jpg'), await jpg('#3388cc', '2024:07:14 12:30:00', true)); writeFileSync(join(nas, 'Serien/Dark/Staffel 1/Dark.S01E02.Lügen.1080p.mkv'), Buffer.alloc(5000, 7)); writeFileSync(join(nas, 'notiz.txt'), 'Hallo NAS');
  s = await server(); admin = await setup(s.base);
  benId = (await admin.ok('POST', '/api/users', { name: 'Ben', role: 'member', password: 'ben-passwort' })).id; ben = await new App(s.base).login('Ben', 'ben-passwort');
  src = (await admin.ok('POST', '/api/storage', { name: 'NAS', path: nas, writable: false, uses: ['photos', 'files', 'media'], access: ['*'], primary: false })).id;
});
after(async () => { await s.clean(); wireguard(); rmSync(nas, { recursive: true, force: true }); });

test('Dateien: hochladen, spulen, Papierkorb, zurückholen', async () => {
  const body = new TextEncoder().encode('0123456789'); await ben.ok('POST', '/api/files/mkdir', { path: 'me', name: 'Steuer' });
  await ben.ok('PUT', `/api/files/content?path=${E('me/Steuer')}&name=a.txt`, body); await ben.ok('PUT', `/api/files/content?path=${E('me/Steuer')}&name=a.txt`, body);
  assert.deepEqual((await ben.ok('GET', `/api/files?path=${E('me/Steuer')}`)).map((f: any) => f.name).sort(), ['a (2).txt', 'a.txt']);
  const r = await ben.req('GET', `/api/files/content?path=${E('me/Steuer/a.txt')}`, undefined, { Range: 'bytes=2-4' }); assert.equal(r.status, 206); assert.equal(String(r.data), '234');
  await ben.ok('DELETE', `/api/files?path=${E('me/Steuer/a.txt')}`); const t = await ben.ok('GET', '/api/files/trash'); assert.equal(t.length, 1); assert.equal((await admin.ok('GET', '/api/files/trash')).length, 0);
  await ben.ok('POST', `/api/files/trash/${t[0].id}/restore`, {}); assert.equal((await ben.ok('GET', `/api/files?path=${E('me/Steuer')}`)).length, 2);
  assert.ok(existsSync(join(s.dir, 'speicher/Nido/Ben/Dateien/Steuer/a.txt')));
  assert.equal((await admin.ok('GET', '/api/files?path=me')).length, 0);
});
test('Altes NAS bleibt nur lesbar', async () => {
  assert.equal((await ben.req('GET', `/api/files/content?path=${E(`${src}/notiz.txt`)}`)).data, 'Hallo NAS');
  assert.equal((await ben.req('PUT', `/api/files/content?path=${src}&name=x.txt`, new Uint8Array([1]))).status, 403);
  assert.equal((await ben.req('DELETE', `/api/files?path=${E(`${src}/notiz.txt`)}`)).status, 403);
  assert.equal((await ben.req('POST', '/api/files/move', { from: `${src}/notiz.txt`, to: 'me', name: 'n.txt' })).status, 403);
});
test('Kein Weg aus dem Ordner heraus', async () => {
  for (const p of ['me/../../..', 'me/..', `${src}/../`, 'me/C:/Windows', 'me/..\\..\\..', `${src}/.nido-trash`, 'intern', `me/a\u0000b`, 'me/x:y', 'me/Steuer. ']) assert.notEqual((await ben.req('GET', `/api/files?path=${E(p)}`)).status, 200, p);
  for (const n of ['../x', 'a/b', 'CON', 'a:b', 'x.', '..\\y']) assert.equal((await ben.req('PUT', `/api/files/content?path=me&name=${E(n)}`, new Uint8Array([1]))).status, 400, n);
  symlinkSync(s.dir, join(nas, 'link'), 'junction'); assert.equal((await ben.req('GET', `/api/files?path=${E(`${src}/link`)}`)).status, 403);
  assert.equal((await admin.req('POST', '/api/storage', { name: 'x', path: s.dir, uses: ['files'], access: ['*'] })).status, 400);
});
test('Teilen per Link, zurücknehmen', async () => {
  const x = await ben.ok('POST', '/api/shares', { path: 'me/Steuer/a.txt', hours: 24 }), any = new App(s.base); assert.equal(String((await any.req('GET', x.path)).data), '0123456789');
  await ben.ok('DELETE', `/api/shares/${x.id}`); assert.equal((await any.req('GET', x.path)).status, 404);
});
test('Phase 3: Fotos landen sortiert auf dem Speicher, doppelte nicht', async () => {
  const a = await jpg('#cc3344', '2026:12:17 10:00:00');
  const up = await ben.ok('PUT', '/api/photos?name=IMG_1.jpg', new Uint8Array(a)); assert.equal(up.duplicate, false); assert.ok(existsSync(join(s.dir, 'speicher/Nido/Ben/2026/12/IMG_1.jpg')));
  assert.deepEqual(readFileSync(join(s.dir, 'speicher/Nido/Ben/2026/12/IMG_1.jpg')), a, 'Original unverändert');
  assert.equal((await ben.ok('PUT', '/api/photos?name=anders.jpg', new Uint8Array(a))).duplicate, true); assert.equal(readdirSync(join(s.dir, 'speicher/.nido-tmp')).length, 0);
  await until(async () => (await ben.ok('GET', '/api/photos')).length === 2, 8000, 'NAS eingelesen');
  const l = await ben.ok('GET', '/api/photos'); assert.equal(l[0].camera, 'Testkamera'); assert.equal(new Date(l[0].takenAt).getFullYear(), 2026); assert.ok(Math.abs(l[1].lat - 52.5) < 0.01);
  const th = await ben.req('GET', `/api/photos/${up.id}/thumb`); assert.equal(th.headers.get('content-type'), 'image/webp');
  assert.equal((await ben.ok('GET', '/api/photos?q=juli 2024')).length, 1);
  // Privates bleibt privat, auch vor dem Admin
  assert.equal((await admin.ok('GET', '/api/photos')).length, 1); assert.equal((await admin.req('GET', `/api/photos/${up.id}/original`)).status, 404);
  const al = await ben.ok('POST', '/api/albums', { name: 'Familie' }), annaId = (await admin.ok('GET', '/api/snapshot')).me.id;
  await ben.ok('PATCH', `/api/albums/${al.id}`, { add: [up.id], sharedWith: [annaId] }); assert.equal((await admin.req('GET', `/api/photos/${up.id}/preview`)).status, 200);
  assert.equal((await admin.req('POST', '/api/photos/trash', { ids: [up.id], on: true })).status, 403);
  assert.equal((await ben.req('POST', '/api/photos/trash', { ids: [l[1].id], on: true })).status, 403, 'NAS nur lesen');
  await ben.ok('POST', '/api/photos/trash', { ids: [up.id], on: true }); assert.equal((await ben.ok('GET', '/api/photos')).length, 1); assert.equal((await ben.ok('GET', '/api/photos?trash=1')).length, 1);
  await ben.ok('POST', '/api/photos/purge', { ids: [up.id] }); assert.ok(!existsSync(join(s.dir, 'speicher/Nido/Ben/2026/12/IMG_1.jpg')));
});
test('Live Photo, RAW und bearbeitete Fassung gehören zu einem Foto', async () => {
  const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex'), dir = join(s.dir, 'speicher/Nido/Ben/2025/05');
  const a = await jpg('#118844', '2025:05:01 10:00:00'), mov = new Uint8Array(5000).fill(3), big = await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#ff0000' } }).jpeg().toBuffer();
  const raw = Buffer.concat([Buffer.from('II*\0Rohdaten'), await jpg('#000000'), Buffer.alloc(99, 1), big, Buffer.alloc(50, 2)]);
  const part = (k: string, name: string, b: Uint8Array, of = sha(a)) => ben.req('PUT', `/api/photos/parts/${k}?of=${of}&name=${E(name)}`, b);
  assert.equal((await part('live', 'IMG_9.MOV', mov)).status, 409, 'Foto fehlt noch');
  const { id } = await ben.ok('PUT', '/api/photos?name=IMG_9.JPG', new Uint8Array(a));
  for (const [k, n, b] of [['live', 'IMG_9.MOV', mov], ['raw', 'IMG_9.DNG', new Uint8Array(raw)], ['edited', 'FullSizeRender.jpg', new Uint8Array(big)]] as const) assert.equal((await part(k, n, b)).status, 200, k);
  assert.equal((await part('raw', 'x.exe', mov)).status, 400); assert.equal((await part('quatsch', 'x.mov', mov)).status, 400);
  assert.equal((await part('live', 'IMG_9.MOV', mov)).data.duplicate, true);
  assert.deepEqual(readdirSync(dir).sort(), ['IMG_9 (bearbeitet).jpg', 'IMG_9.JPG', 'IMG_9.dng', 'IMG_9.mov']);
  await ben.ok('POST', '/api/photos/scan', {}); await s.photos.scan();
  const l = (await ben.ok('GET', '/api/photos')).filter((p: any) => new Date(p.takenAt).getFullYear() === 2025); assert.equal(l.length, 1, 'Teile sind keine eigenen Fotos');
  assert.deepEqual([...l[0].parts].sort(), ['edited', 'live', 'raw']); assert.equal(l[0].width, 1200, 'Vorschau zeigt die bearbeitete Fassung');
  assert.equal((await ben.req('GET', `/api/photos/${id}/live`)).status, 200); assert.equal((await admin.req('GET', `/api/photos/${id}/live`)).status, 404);
  const key = `live:${sha(a)}:${sha(mov)}`; assert.deepEqual((await ben.ok('POST', '/api/photos/have', { hashes: [sha(a)], parts: [key, `raw:${sha(a)}:0`] })), { have: [sha(a)], purged: [], parts: [key] });
  assert.deepEqual((await admin.ok('POST', '/api/photos/have', { hashes: [sha(a)], parts: [key] })), { have: [], purged: [], parts: [] });
  const again = await jpg('#0000ff'); await part('edited', 'neu.jpg', new Uint8Array(again)); assert.deepEqual(readFileSync(join(dir, readdirSync(dir).find((n) => n.includes('bearbeitet'))!)), again); assert.equal(readdirSync(dir).length, 4, 'alte Fassung ersetzt');
  const twin = new Uint8Array(await jpg('#abcdef', '2025:05:02 10:00:00')), twins = await Promise.all([1, 2, 3, 4].map((n) => ben.ok('PUT', `/api/photos?name=Z${n}.jpg`, twin))); assert.equal(new Set(twins.map((t) => t.id)).size, 1, 'gleichzeitig hochgeladen, einmal abgelegt');
  const solo = await ben.ok('PUT', '/api/photos?name=2025-06-01.dng', new Uint8Array(raw)); assert.equal((await ben.ok('GET', '/api/photos')).find((p: any) => p.id === solo.id).width, 1200, 'größte Vorschau aus der RAW-Datei');
  await ben.ok('POST', '/api/photos/trash', { ids: [id, solo.id, twins[0].id], on: true }); await ben.ok('POST', '/api/photos/purge', { ids: [id, solo.id, twins[0].id] }); assert.equal(readdirSync(dir).length, 0);
});
test('Alben und Favoriten mit einer App abgleichen', async () => {
  const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex'), none = { add: [], remove: [] };
  const bytes = await Promise.all(['#010203', '#040506', '#070809'].map(async (c) => new Uint8Array(await jpg(c, '2023:01:01 10:00:00')))), h = bytes.map(sha);
  const ids = []; for (const [i, b] of bytes.entries()) ids.push((await ben.ok('PUT', `/api/photos?name=S${i}.jpg`, b)).id);
  const { epoch } = await ben.ok('GET', '/api/photos/sync'), gone = 'f'.repeat(64);
  const send = (b: object) => ben.ok('POST', '/api/photos/sync', { epoch, favorites: none, albums: [], deleted: [], ...b }), album = async (id: string) => (await ben.ok('GET', '/api/photos/sync')).albums.find((a: any) => a.id === id);
  const r = await send({ favorites: { add: [h[0]], remove: [] }, albums: [{ key: 'A', name: 'Rom', mode: 'move', cover: h[1], add: [h[0], h[1], gone], remove: [] }] });
  assert.deepEqual(r.missing, [gone]); const id = r.albums.A, x = await album(id);
  assert.deepEqual([x.name, x.mode, x.cover, x.photos.sort()], ['Rom', 'move', h[1], [h[0], h[1]].sort()]); assert.deepEqual((await ben.ok('GET', '/api/photos/sync')).favorites, [h[0]]);
  assert.equal((await ben.ok('GET', '/api/albums')).find((a: any) => a.id === id).coverId, ids[1], 'Titelbild gilt auch im Browser');
  // Im Browser geändert, kommt beim nächsten Abgleich an
  await ben.ok('PATCH', `/api/albums/${id}`, { name: 'Rom 2023', add: [ids[2]] }); assert.equal((await album(id)).name, 'Rom 2023'); assert.equal((await album(id)).photos.length, 3);
  await send({ favorites: { add: [], remove: [h[0]] }, albums: [{ key: 'A', id, cover: '', add: [], remove: [h[0]] }] }); assert.equal((await album(id)).photos.length, 2); assert.equal((await album(id)).cover, '');
  // Niemand kommt an fremde Alben
  const other = await admin.ok('POST', '/api/photos/sync', { epoch, favorites: none, albums: [{ key: 'A', id, name: 'Meins', add: [], remove: h }], deleted: [id] }); assert.deepEqual(other.albums, {}); assert.equal((await album(id)).name, 'Rom 2023'); assert.ok(!(await admin.ok('GET', '/api/photos/sync')).albums.some((a: any) => a.id === id));
  assert.equal((await ben.req('POST', '/api/photos/sync', { epoch: 'alt', favorites: none, albums: [], deleted: [id] })).status, 409); assert.equal((await ben.req('POST', '/api/photos/sync', { epoch, favorites: { add: ['x'], remove: [] }, albums: [], deleted: [] })).status, 400);
  await send({ deleted: [id] }); assert.equal(await album(id), undefined);
  await ben.ok('POST', '/api/photos/trash', { ids, on: true }); await ben.ok('POST', '/api/photos/purge', { ids });
});
test('Eine App holt nur, was sich geändert hat', async () => {
  const q = (epoch = '', since = 0) => ben.ok('GET', `/api/photos/changes?epoch=${epoch}&since=${since}`); let x = await q(); assert.equal(x.reset, true); assert.equal(x.more, false); const { epoch } = x, step = async () => { const r = await q(epoch, x.rev); assert.equal(r.reset, false); x = r; return r; };
  assert.equal((await step()).photos.length, 0);
  const a = new Uint8Array(await jpg('#13579b', '2022:02:02 10:00:00')), { id } = await ben.ok('PUT', '/api/photos?name=N1.jpg', a), vid = (await ben.ok('PUT', '/api/photos?name=V1.mp4', new Uint8Array(2000).fill(4))).id;
  let r = await step(); assert.deepEqual(r.photos.map((p: any) => p.name).sort(), ['N1.jpg', 'V1.mp4']); assert.equal(r.photos.find((p: any) => p.id === id).hash, createHash('sha256').update(a).digest('hex')); assert.equal(r.photos.find((p: any) => p.id === vid).hasThumb, false);
  // Auch Herz (mit OR IGNORE gesetzt), Beschreibung, Bearbeitung und Papierkorb zählen als Änderung
  const v = r.photos.find((p: any) => p.id === id).v; await ben.ok('POST', '/api/photos/favorite', { ids: [id], on: true }); r = await step(); assert.deepEqual([r.photos.length, r.photos[0].favorite, r.photos[0].v === v], [1, true, true]);
  await ben.ok('PATCH', `/api/photos/${id}`, { caption: ' Am See ' }); assert.equal((await step()).photos[0].caption, 'Am See');
  await ben.ok('PUT', `/api/photos/parts/edited?of=${createHash('sha256').update(a).digest('hex')}&name=e.jpg`, new Uint8Array(await jpg('#ffffff'))); r = await step(); assert.notEqual(r.photos[0].v, v); assert.deepEqual(r.photos[0].parts, ['edited']); assert.equal(r.photos[0].editedName, 'N1 (bearbeitet).jpg');
  await ben.ok('PUT', `/api/photos/${vid}/poster?duration=12.5`, new Uint8Array(await jpg('#00ff00'))); r = await step(); assert.deepEqual([r.photos[0].hasThumb, r.photos[0].duration, r.photos[0].width], [true, 12.5, 800]); assert.equal((await ben.req('GET', `/api/photos/${vid}/thumb`)).status, 200);
  assert.equal((await ben.req('PUT', `/api/photos/${vid}/poster`, new Uint8Array([1, 2]))).status, 400); assert.equal((await ben.req('PUT', `/api/photos/${id}/poster`, a)).status, 404); assert.equal((await admin.req('PATCH', `/api/photos/${id}`, { caption: 'x' })).status, 404); assert.equal((await admin.req('PUT', `/api/photos/${vid}/poster`, a)).status, 404);
  await ben.ok('POST', '/api/photos/trash', { ids: [id, vid], on: true }); r = await step(); assert.ok(r.photos.every((p: any) => p.deletedAt)); await ben.ok('POST', '/api/photos/purge', { ids: [id, vid] }); r = await step(); assert.equal(r.photos.length, 0); assert.deepEqual(r.gone.sort(), [id, vid].sort());
  assert.ok(!JSON.stringify(await admin.ok('GET', '/api/photos/changes')).includes('N1.jpg')); assert.equal((await q('alt', 99999)).reset, true);
});
test('Absichtlich gelöscht ist etwas anderes als verloren', async () => {
  const a = new Uint8Array(await jpg('#c0ffee', '2021:01:02 10:00:00')), h = createHash('sha256').update(a).digest('hex'), ask = (u = ben) => u.ok('POST', '/api/photos/have', { hashes: [h] }), { id } = await ben.ok('PUT', '/api/photos?name=P.jpg', a);
  assert.deepEqual(await ask(), { have: [h], purged: [], parts: [] }); await ben.ok('POST', '/api/photos/trash', { ids: [id], on: true }); await ben.ok('POST', '/api/photos/purge', { ids: [id] }); assert.deepEqual(await ask(), { have: [], purged: [h], parts: [] }); assert.deepEqual((await ask(admin)).purged, []);
  await admin.ok('POST', '/api/photos/unpurge', { hashes: [h] }); assert.deepEqual((await ask()).purged, [h], 'nur für sich selbst'); await ben.ok('POST', '/api/photos/unpurge', { hashes: [h] }); assert.deepEqual(await ask(), { have: [], purged: [], parts: [] });
  const again = (await ben.ok('PUT', '/api/photos?name=P.jpg', a)).id; s.db.run('DELETE FROM photos WHERE id = ?', again); assert.deepEqual(await ask(), { have: [], purged: [], parts: [] }, 'verloren, nicht gelöscht');
});
test('Platz der eigenen Fotos, getrennt nach Art und Papierkorb', async () => {
  const before = await ben.ok('GET', '/api/photos/space'), other = await admin.ok('GET', '/api/photos/space'), a = new Uint8Array(await jpg('#123abc', '2020:01:02 10:00:00')), { id } = await ben.ok('PUT', '/api/photos?name=Platz.jpg', a);
  const now = await ben.ok('GET', '/api/photos/space'); assert.equal(now.photos.count, before.photos.count + 1); assert.equal(now.photos.bytes, before.photos.bytes + a.length); assert.ok(now.total > now.free && now.free > 0);
  await ben.ok('POST', '/api/photos/trash', { ids: [id], on: true }); const gone = await ben.ok('GET', '/api/photos/space'); assert.equal(gone.photos.bytes, before.photos.bytes); assert.equal(gone.trash.bytes, before.trash.bytes + a.length);
  assert.deepEqual((await admin.ok('GET', '/api/photos/space')).photos, other.photos); await ben.ok('POST', '/api/photos/purge', { ids: [id] });
});
test('Geteiltes Album: beisteuern, verlassen, herausnehmen, ausblenden', async () => {
  const me = (await admin.ok('GET', '/api/snapshot')).me.id, put = async (who: App, c: string) => (await who.ok('PUT', `/api/photos?name=${c.slice(1)}.jpg`, new Uint8Array(await jpg(c, '2022:02:02 10:00:00')))).id;
  const x = await put(admin, '#0a1b2c'), y = await put(ben, '#c2b1a0'), z = await put(admin, '#0f0f9f'), { id } = await admin.ok('POST', '/api/albums', { name: 'Garten' }), all = async (w: App) => (await w.ok('GET', `/api/albums/${id}/photos`)).photos.map((p: any) => p.id).sort();
  assert.ok((await admin.ok('GET', '/api/albums/people')).some((p: any) => p.id === benId)); await admin.ok('PATCH', `/api/albums/${id}`, { add: [x, z] }); assert.equal((await ben.req('GET', `/api/albums/${id}/photos`)).status, 404);
  await admin.ok('PATCH', `/api/albums/${id}`, { sharedWith: [benId] }); await ben.ok('PATCH', `/api/albums/${id}`, { add: [y] }); assert.deepEqual(await all(admin), [x, y, z].sort()); assert.deepEqual(await all(ben), [x, y, z].sort());
  const v = await ben.ok('GET', `/api/albums/${id}/photos`); assert.equal(v.ownerId, me); assert.equal(v.people.length, 2); assert.ok(v.photos.every((p: any) => p.v && p.ownerId)); assert.equal((await admin.ok('GET', '/api/albums')).find((a: any) => a.id === id).guests, 1);
  const link = await admin.ok('POST', '/api/photos/links', { name: 'l', ids: [x, z], hours: 1, download: true }); await ben.ok('POST', '/api/photos/conceal', { ids: [x] }); assert.equal((await all(admin)).length, 3, 'nur eigene Fotos');
  await admin.ok('POST', '/api/photos/conceal', { ids: [x] }); assert.deepEqual(await all(ben), [y, z].sort()); assert.equal((await ben.req('GET', `/api/photos/${x}/preview`)).status, 404); assert.equal((await admin.ok('GET', '/api/photos/links')).find((l: any) => l.id === link.id).count, 1);
  assert.equal((await admin.req('POST', `/api/albums/${id}/leave`, {})).status, 400); await ben.ok('POST', `/api/albums/${id}/leave`, {}); assert.deepEqual(await all(admin), [z]); assert.equal((await ben.req('GET', `/api/photos/${z}/preview`)).status, 404);
  await admin.ok('PATCH', `/api/albums/${id}`, { sharedWith: [benId] }); await ben.ok('PATCH', `/api/albums/${id}`, { add: [y] }); await admin.ok('PATCH', `/api/albums/${id}`, { sharedWith: [] }); assert.deepEqual(await all(admin), [z], 'mit Ben gehen auch seine Fotos');
  await admin.ok('DELETE', `/api/photos/links/${link.id}`); await admin.ok('DELETE', `/api/albums/${id}`);
});
test('Media erkennt Serien und merkt sich die Stelle', async () => {
  await ben.ok('POST', '/api/media/scan', {}); const m = (await ben.ok('GET', '/api/media')).find((x: any) => x.kind === 'episode'); assert.equal(m.group, 'Dark'); assert.equal(m.episode, 2); assert.equal(m.title, 'Lügen');
  await ben.ok('POST', `/api/media/${m.id}/progress`, { sec: 42 }); assert.equal((await ben.ok('GET', '/api/media')).find((x: any) => x.id === m.id).positionSec, 42); assert.equal((await admin.ok('GET', '/api/media')).find((x: any) => x.id === m.id).positionSec, 0);
  assert.deepEqual(parse(['Filme', 'Inception (2010).mkv']), { kind: 'movie', title: 'Inception', year: 2010 }); assert.equal(parse(['Musik', 'Queen', '01 - Bohemian.mp3']).group, 'Queen');
  assert.equal(new Date(dateFromName('PXL_20241224_183012345.jpg')!).getHours(), 18); assert.equal(dateFromName('foto.jpg'), null);
});
test('Medien-Schlüssel liest nur Medien', async () => {
  const { key } = await ben.ok('POST', '/api/media-key', {}), x = new App(s.base);
  assert.equal((await x.req('GET', `/api/files/content?path=${E('me/Steuer/a.txt')}&mk=${key}`)).status, 200); assert.equal((await x.req('GET', `/api/files?path=me&mk=${key}`)).status, 401);
});
test('Nido Connect: Schlüssel und Konfiguration', async () => {
  const k = wgKeys(); assert.equal(Buffer.from(k.priv, 'base64').length, 32); assert.equal(Buffer.from(k.pub, 'base64').length, 32);
  assert.equal((await admin.req('POST', '/api/connect/peers', { name: 'Handy' })).status, 400); await admin.ok('PATCH', '/api/connect', { enabled: true, host: 'abc.myfritz.net' });
  const p = await admin.ok('POST', '/api/connect/peers', { name: 'Handy', userId: benId }); assert.match(p.config, /Endpoint = abc\.myfritz\.net:51820/); assert.match(p.qr, /<svg/);
  const conf = readFileSync(join(s.dir, 'wireguard/wg0.conf'), 'utf8'), priv = /PrivateKey = (.+)/.exec(p.config)![1]; assert.match(conf, /AllowedIPs = 10\.86\.0\.2\/32/); assert.ok(!conf.includes(priv));
  await admin.ok('DELETE', `/api/users/${benId}`); assert.equal((await admin.ok('GET', '/api/connect')).peers.length, 0);
});
test('Sicherung anlegen und einspielen', async () => {
  await admin.ok('POST', '/api/rooms', { name: 'Vorher' }); const { name } = await admin.ok('POST', '/api/backups', {}); await admin.ok('POST', '/api/rooms', { name: 'Nachher' });
  const before = (await admin.ok('GET', '/api/photos/sync')).epoch; s.backups.restore(name); await s.stop(); const n = await server(s.dir); Object.assign(s, n);
  const a = await new App(s.base).login('Anna', 'sehr-geheim-1'); assert.deepEqual((await a.ok('GET', '/api/snapshot')).rooms.map((r: any) => r.name), ['Vorher']);
  assert.notEqual((await a.ok('GET', '/api/photos/sync')).epoch, before, 'Apps vergleichen danach von vorn');
});
