import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import sharp from 'sharp';
import { App, server, setup, until } from './helpers.ts';

type Files = Record<string, Uint8Array | object>;
const bytes = (v: Uint8Array | object) => (v instanceof Uint8Array ? Buffer.from(v) : Buffer.from(JSON.stringify(v)));
function zip(files: Files) {
  const body: Buffer[] = [], dir: Buffer[] = []; let at = 0;
  for (const [path, v] of Object.entries(files)) {
    const raw = bytes(v), z = deflateRawSync(raw), n = Buffer.from(path), h = Buffer.alloc(26); h.writeUInt16LE(20, 0); h.writeUInt16LE(0x800, 2); h.writeUInt16LE(8, 4); h.writeUInt32LE(0x58210000, 6); h.writeUInt32LE(crc32(raw), 10); h.writeUInt32LE(z.length, 14); h.writeUInt32LE(raw.length, 18); h.writeUInt16LE(n.length, 22);
    const c = Buffer.alloc(46); c.write('PK\x01\x02', 0, 'latin1'); c.writeUInt16LE(20, 4); h.copy(c, 6); c.writeUInt32LE(at, 42);
    body.push(Buffer.from('PK\x03\x04', 'latin1'), h, n, z); dir.push(c, n); at += 30 + n.length + z.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22), k = Object.keys(files).length; e.write('PK\x05\x06', 0, 'latin1'); e.writeUInt16LE(k, 8); e.writeUInt16LE(k, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...body, d, e]));
}
const jpg = async (c: string, date?: string, w = 400) => new Uint8Array(await sharp({ create: { width: w, height: w / 2, channels: 3, background: c } }).jpeg().withExif(date ? { IFD0: { Make: 'Apple', Model: 'iPhone 17' }, IFD2: { DateTimeOriginal: date } } : {}).toBuffer());
const T = (iso: string) => Date.parse(iso), meta = (title: string, iso: string, more = {}) => ({ title, description: '', photoTakenTime: { timestamp: String(T(iso) / 1000) }, geoData: { latitude: 0, longitude: 0 }, ...more });
const G = 'Takeout/Google Fotos', Y = `${G}/Fotos von 2021`, R = `${G}/Rom`, LONG = 'Ein-sehr-langer-Name-fuer-ein-Foto-aus-dem-Urlaub';

let s: Awaited<ReturnType<typeof server>>, admin: App, ben: App, a: Files = {}, b: Files = {}, strand: Uint8Array, iphone: Uint8Array;
const st = (u = ben) => u.ok('GET', '/api/photos/import'), done = async (u = ben) => { await until(async () => !(await st(u)).job, 20000, 'fertig'); return st(u); };
const put = (u: App, n: string, z: Uint8Array) => u.req('PUT', `/api/photos/import/files?name=${encodeURIComponent(n)}`, z);
before(async () => {
  s = await server(); admin = await setup(s.base); await admin.ok('POST', '/api/users', { name: 'Ben', role: 'member', password: 'ben-passwort' }); ben = await new App(s.base).login('Ben', 'ben-passwort');
  strand = await jpg('#3388cc', '2021:07:14 12:30:00'); iphone = await jpg('#aa5500', '2021:08:01 09:00:00', 1200);
  a = {
    [`${Y}/IMG_1.jpg`]: strand, [`${Y}/IMG_1.jpg.supplemental-metadata.json`]: meta('IMG_1.jpg', '2021-07-14T10:30:00Z', { description: 'Am Strand', favorited: true, geoData: { latitude: 41.9, longitude: 12.5 } }),
    // Zwei verschiedene Fotos mit demselben Namen
    [`${Y}/IMG_1(1).jpg`]: await jpg('#222222'), [`${Y}/IMG_1.jpg.supplemental-metadata(1).json`]: meta('IMG_1.jpg', '2021-02-02T08:00:00Z'),
    // Abgeschnittene Namen, ohne Datum in der Datei
    [`${Y}/${LONG}.jpg`]: await jpg('#333333'), [`${Y}/${`${LONG}.jpg.supplemental-metadata`.slice(0, 46)}.json`]: meta(`${LONG}.jpg`, '2021-03-03T08:00:00Z'),
    [`${Y}/alt.jpg`]: await jpg('#444444'), [`${Y}/alt.jpg.json`]: meta('alt.jpg', '2021-04-04T08:00:00Z'),
    [`${Y}/weg.jpg`]: await jpg('#555555'), [`${Y}/weg.jpg.suppl.json`]: meta('weg.jpg', '2021-05-05T08:00:00Z', { trashed: true }),
    // Live Photo und bei Google bearbeitet
    [`${Y}/IMG_5.HEIC.jpg`]: await jpg('#666666', '2021:06:06 10:00:00'), [`${Y}/IMG_5.HEIC.mp4`]: new Uint8Array(3000).fill(7), [`${Y}/IMG_5.HEIC-bearbeitet.jpg`]: await jpg('#777777', '2021:06:06 10:00:00', 600), [`${Y}/IMG_5.HEIC.jpg.supplemental-metadata.json`]: meta('IMG_5.HEIC.jpg', '2021-06-06T08:00:00Z'),
    [`${Y}/film.mp4`]: new Uint8Array(4000).fill(9), [`${Y}/film.mp4.supplemental-metadata.json`]: meta('film.mp4', '2021-09-09T08:00:00Z'), [`${Y}/alt.wmv`]: new Uint8Array(10), [`${Y}/Metadaten.json`]: { title: 'Fotos von 2021' }, 'Takeout/Archiv_Übersicht.html': new Uint8Array(5), 'Takeout/Drive/brief.jpg': strand
  };
  // Das Album steckt in der zweiten ZIP, die Angaben zu einem Foto in der ersten
  b = { [`${R}/Metadaten.json`]: { title: 'Rom 2021 ❤️' }, [`${R}/IMG_1.jpg`]: strand, [`${Y}/IMG_9.JPG`]: await jpg('#aa5500', '2021:08:01 09:00:00', 400), [`${R}/IMG_9.JPG`]: await jpg('#aa5500', '2021:08:01 09:00:00', 400), [`${Y}/IMG_9.JPG.supplemental-metadata.json`]: meta('IMG_9.JPG', '2021-08-01T07:00:00Z') };
});
after(async () => { await s.clean(); });

test('Nimmt nur heile ZIP-Dateien, jeder sieht nur seine', async () => {
  assert.equal((await put(ben, 'takeout.tgz', zip(a))).status, 400); assert.equal((await put(ben, '../x.zip', zip(a))).status, 400); assert.equal((await put(ben, 'kaputt.zip', zip(a).slice(0, 900))).status, 400); assert.equal((await ben.req('POST', '/api/photos/import', {})).status, 400);
  assert.equal((await put(ben, 'fremd.zip', zip({ 'Takeout/Drive/a.jpg': strand }))).status, 200); assert.match((await ben.req('POST', '/api/photos/import', {})).data.error, /nichts aus Google Fotos/); await ben.ok('DELETE', '/api/photos/import/files?name=fremd.zip');
  await put(ben, 'takeout-001.zip', zip(a)); await put(ben, 'takeout-002.zip', zip(b)); assert.deepEqual((await st()).files.map((f: any) => f.name), ['takeout-001.zip', 'takeout-002.zip']); assert.equal((await st(admin)).files.length, 0);
  assert.equal((await ben.req('POST', '/api/photos/import', { path: s.dir })).status, 403); assert.equal((await ben.ok('GET', '/api/photos')).length, 0, 'ZIP-Dateien tauchen nirgends auf');
});
test('Übernimmt Fotos, Alben, Favoriten, Datum, Ort und Beschreibung', async () => {
  // IMG_9 liegt schon größer da, vom iPhone gesichert
  const nine = (await ben.ok('PUT', '/api/photos?name=IMG_9.JPG', iphone)).id;
  await ben.ok('POST', '/api/photos/import', {}); const x = await done(), l = await ben.ok('GET', '/api/photos'), by = (n: string) => l.filter((p: any) => p.name === n);
  assert.deepEqual(x.count, { added: 6, known: 1, better: 2, trashed: 1, unknown: 1, albums: 1, failed: 0 }); assert.match(x.errors[0], /alt\.wmv/); assert.equal(l.length, 7);
  const one = l.find((p: any) => p.caption); assert.deepEqual([one.name, one.caption, one.favorite, one.lat, one.lon], ['IMG_1.jpg', 'Am Strand', true, 41.9, 12.5]); assert.deepEqual(readFileSync(join(s.dir, 'speicher/Nido/Ben/2021/07/IMG_1.jpg')), Buffer.from(strand), 'Original unverändert');
  assert.equal(by('IMG_1(1).jpg')[0].takenAt, T('2021-02-02T08:00:00Z')); assert.equal(by(`${LONG}.jpg`)[0].takenAt, T('2021-03-03T08:00:00Z')); assert.equal(by('alt.jpg')[0].takenAt, T('2021-04-04T08:00:00Z')); assert.equal(by('film.mp4')[0].takenAt, T('2021-09-09T08:00:00Z'));
  assert.deepEqual([...by('IMG_5.HEIC.jpg')[0].parts].sort(), ['edited', 'live']); assert.equal(by('IMG_9.JPG')[0].width, 1200, 'bessere Fassung bleibt, ohne Doppelte');
  const al = (await ben.ok('GET', '/api/albums')); assert.equal(al.length, 1); assert.equal(al[0].name, 'Rom 2021 ❤️'); assert.deepEqual((await ben.ok('GET', `/api/photos?album=${al[0].id}`)).map((p: any) => p.id).sort(), [one.id, nine].sort());
  assert.equal((await ben.ok('GET', '/api/photos?q=strand')).length, 1); assert.equal((await admin.ok('GET', '/api/photos')).length, 0);
  // Wegen der unbekannten Datei bleiben die ZIP-Dateien liegen, bis Ben sie löscht
  assert.equal(x.files.length, 2); await s.photos.scan(); assert.equal((await ben.ok('GET', '/api/photos')).find((p: any) => p.caption).takenAt, one.takenAt);
});
test('Zweites Mal ändert nichts, danach räumt Nido eigene Kopien weg', async () => {
  await ben.ok('DELETE', '/api/photos/import/files?name=takeout-001.zip'); delete a[`${Y}/alt.wmv`]; await put(ben, 'takeout-001.zip', zip(a));
  const before = createHash('sha1').update(JSON.stringify(await ben.ok('GET', '/api/photos'))).digest('hex');
  await ben.ok('POST', '/api/photos/import', {}); const x = await done(); assert.equal(x.count.added, 0); assert.equal(x.count.albums, 0); assert.equal(x.files.length, 0);
  assert.equal(createHash('sha1').update(JSON.stringify(await ben.ok('GET', '/api/photos'))).digest('hex'), before); assert.equal(readdirSync(join(s.dir, 'speicher/.nido-tmp')).length, 0);
});
test('Ordner auf dem Server: anhalten, Neustart, weitermachen, nichts anfassen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'takeout-')), n = 25;
  for (let i = 0; i < n; i++) for (const [p, v] of [[`Photos from 2020/P${i}.jpg`, await jpg(`rgb(${i * 9},20,90)`)], [`Photos from 2020/P${i}.jpg.supplemental-metadata.json`, meta(`P${i}.jpg`, '2020-01-01T00:00:00Z')]] as const) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), bytes(v)); }
  const count = async () => (await admin.ok('GET', '/api/photos')).length;
  await admin.ok('POST', '/api/photos/import', { path: dir }); await until(async () => (await count()) > 2, 8000, 'läuft'); await admin.ok('POST', '/api/photos/import/stop', {});
  let x = await done(admin); assert.equal(x.paused, true); assert.equal(x.text, 'Angehalten'); const half = await count(); assert.ok(half < n, `${half}`);
  await admin.ok('POST', '/api/photos/import', { path: dir }); await until(async () => (await count()) > half, 8000, 'geht weiter');
  await s.stop(); Object.assign(s, await server(s.dir)); admin = await new App(s.base).login('Anna', 'sehr-geheim-1'); ben = await new App(s.base).login('Ben', 'ben-passwort');
  await until(async () => (await count()) === n, 15000, 'nach dem Neustart fertig'); x = await done(admin); assert.equal(x.paused, false); assert.equal(x.count.added + x.count.known, n); assert.equal(readdirSync(join(dir, 'Photos from 2020')).length, n * 2); assert.ok(!existsSync(join(s.dir, 'speicher/.nido-import/x')));
  rmSync(dir, { recursive: true });
});
