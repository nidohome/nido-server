import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import sharp from 'sharp';
import { App, server, setup, until } from './helpers.ts';

let s: Awaited<ReturnType<typeof server>>, admin: App, ben: App, usb = '', data = '';
const jpg = async (i: number) => new Uint8Array(await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: i * 5, g: 90, b: 200 } } }).jpeg().toBuffer());
const B = (...p: string[]) => join(usb, 'Nido-Backup', ...p), O = (...p: string[]) => join(data, 'speicher', ...p), DIR = ['Nido', 'Ben', '2025', '04'];
const st = () => admin.ok('GET', '/api/photo-backup');
const done = async () => { await until(async () => !(await st()).job, 15000, 'fertig'); return st(); };
const go = async (what = 'run', body = {}) => { await admin.ok('POST', `/api/photo-backup/${what}`, body); return done(); };
before(async () => {
  usb = mkdtempSync(join(tmpdir(), 'usb-')); s = await server(); data = s.dir; admin = await setup(s.base);
  await admin.ok('POST', '/api/users', { name: 'Ben', role: 'member', password: 'ben-passwort' }); ben = await new App(s.base).login('Ben', 'ben-passwort');
  for (let i = 0; i < 30; i++) await ben.ok('PUT', `/api/photos?name=2025-04-01_${String(i).padStart(2, '0')}.jpg`, await jpg(i));
  await ben.ok('PUT', '/api/files/content?path=me&name=brief.txt', new TextEncoder().encode('Hallo'));
});
after(async () => { await s.clean(); rmSync(usb, { recursive: true, force: true }); });

test('Freiwillig: ohne Entscheidung passiert nichts, „brauche ich nicht“ gilt', async () => {
  assert.equal((await st()).config.choice, ''); assert.equal(s.mirror!.due(Date.now() + 9e9), false); assert.equal((await admin.req('POST', '/api/photo-backup/run', {})).status, 400);
  await admin.ok('PATCH', '/api/photo-backup', { choice: 'off' }); assert.equal((await st()).config.choice, 'off'); assert.equal(s.mirror!.due(Date.now() + 9e9), false); assert.equal(readdirSync(usb).length, 0);
  assert.equal((await ben.req('GET', '/api/photo-backup')).status, 403);
  for (const path of [data, O(), O('Nido'), join(usb, 'gibtsnicht')]) assert.equal((await admin.req('PATCH', '/api/photo-backup', { choice: 'on', path })).status, 400, path);
});
test('Sichert als normale Ordner, zweites Mal nur Neues', async () => {
  await admin.ok('PATCH', '/api/photo-backup', { choice: 'on', path: usb, what: ['photos'] }); let x = await go();
  assert.equal(x.files, 30); assert.deepEqual(readFileSync(B('Speicher', ...DIR, '2025-04-01_03.jpg')), readFileSync(O(...DIR, '2025-04-01_03.jpg'))); assert.ok(!existsSync(B('Speicher/Nido/Ben/Dateien')), 'nur Ausgewähltes');
  assert.ok(readdirSync(B('Verwaltung')).some((n) => n.endsWith('.db'))); assert.ok(x.okAt > 0);
  await admin.ok('PATCH', '/api/photo-backup', { what: ['photos', 'files'] }); x = await go(); assert.equal(x.files, 31); assert.match(x.text, /^1 Datei neu/); assert.equal((await go()).text, 'Alles war schon gesichert');
  // Abgewählt heißt nicht gelöscht
  await admin.ok('PATCH', '/api/photo-backup', { what: ['photos'] }); await go(); assert.equal(readFileSync(B('Speicher/Nido/Ben/Dateien/brief.txt'), 'utf8'), 'Hallo'); await admin.ok('PATCH', '/api/photo-backup', { what: ['photos', 'files'] });
});
test('Zeitplan: täglich, wöchentlich, von Hand', async () => {
  const at = (d: number, h: number) => new Date(2099, 0, d, h, 30).getTime(), tried = (t: number) => s.db.set('mirror.state', { ...s.db.get('mirror.state', {}), tried: t }), keep = s.db.get('mirror.state', {});
  await admin.ok('PATCH', '/api/photo-backup', { every: 'day', hour: 3 }); tried(at(5, 4)); assert.equal(s.mirror!.due(at(6, 2)), false); assert.equal(s.mirror!.due(at(6, 3)), true); assert.equal(s.mirror!.due(at(6, 20)), true, 'nachholen');
  const wd = new Date(at(7, 0)).getDay(); await admin.ok('PATCH', '/api/photo-backup', { every: 'week', weekday: wd }); assert.equal(s.mirror!.due(at(6, 20)), false); assert.equal(s.mirror!.due(at(7, 3)), true);
  await admin.ok('PATCH', '/api/photo-backup', { every: 'manual' }); assert.equal(s.mirror!.due(at(30, 3)), false); s.db.set('mirror.state', keep);
});
test('Gelöschtes und Geändertes bleibt unter „Frühere Fassungen“, Altes läuft ab', async () => {
  rmSync(O(...DIR, '2025-04-01_00.jpg')); writeFileSync(O('Nido/Ben/Dateien/brief.txt'), 'Hallo neu');
  mkdirSync(B('Frühere Fassungen/2020-01-01 03-00-00'), { recursive: true }); await go();
  const old = readdirSync(B('Frühere Fassungen')); assert.equal(old.length, 1, 'abgelaufene Fassung ist weg'); assert.ok(existsSync(B('Frühere Fassungen', old[0], 'Speicher', ...DIR, '2025-04-01_00.jpg')));
  assert.equal(readFileSync(B('Frühere Fassungen', old[0], 'Speicher/Nido/Ben/Dateien/brief.txt'), 'utf8'), 'Hallo'); assert.equal(readFileSync(B('Speicher/Nido/Ben/Dateien/brief.txt'), 'utf8'), 'Hallo neu');
});
test('Platte ausgesteckt: nichts landet im leeren Ordner, eine Meldung, danach geht es weiter', async () => {
  const away = `${usb}-weg`; renameSync(usb, away); mkdirSync(usb); const count = async () => (await admin.ok('GET', '/api/snapshot')).notifications.filter((n: any) => n.text.includes('nicht erreichbar')).length;
  assert.equal((await admin.req('POST', '/api/photo-backup/run', {})).status, 400); await admin.req('POST', '/api/photo-backup/run', {}); assert.equal(readdirSync(usb).length, 0); assert.equal(await count(), 1); assert.equal((await st()).ready, false);
  rmSync(usb, { recursive: true }); renameSync(away, usb); assert.equal((await go()).ready, true);
});
test('Original weg: Backup und Alben bleiben, Zurückholen bringt alles wieder', async () => {
  await s.photos.scan(); const ids = (await ben.ok('GET', '/api/photos')).map((p: any) => p.id), al = await ben.ok('POST', '/api/albums', { name: 'Urlaub' }); await ben.ok('PATCH', `/api/albums/${al.id}`, { add: ids.slice(0, 5) });
  renameSync(O('Nido'), join(data, 'weg')); await s.photos.scan(); assert.equal((await ben.ok('GET', '/api/albums'))[0].count, 5, 'leere Platte löscht keine Alben');
  let x = await go(); assert.equal(x.lost, 30); assert.equal(readdirSync(B('Speicher', ...DIR)).length, 29);
  x = await go('restore'); assert.match(x.text, /^30 Dateien zurückgeholt$/); assert.equal(x.lost, 0);
  for (const n of readdirSync(join(data, 'weg/Ben/2025/04'))) { assert.deepEqual(readFileSync(O(...DIR, n)), readFileSync(join(data, 'weg/Ben/2025/04', n))); assert.ok(Math.abs(statSync(O(...DIR, n)).mtimeMs - statSync(join(data, 'weg/Ben/2025/04', n)).mtimeMs) < 2000); }
  rmSync(join(data, 'weg'), { recursive: true }); await s.photos.scan(); assert.deepEqual((await ben.ok('GET', '/api/photos')).map((p: any) => p.id), ids); assert.equal((await ben.ok('GET', '/api/albums'))[0].count, 5);
});
test('Vor dem Löschen am Handy zählt nur, was wirklich heil auf der Platte liegt', async () => {
  const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex'), f = (i: number) => O(...DIR, `2025-04-01_${i}.jpg`), [a, b, c] = [f(20), f(21), f(22)], h = [a, b, c].map(sha), ask = async (u = ben) => u.ok('POST', '/api/photos/verify', { hashes: [...h, 'a'.repeat(64)] });
  await ben.ok('PUT', `/api/photos/parts/live?of=${h[0]}&name=x.mov`, new Uint8Array(500).fill(1)); let r = await ask(); assert.deepEqual(r.safe, [{ hash: h[0], parts: ['live'] }, { hash: h[1], parts: [] }, { hash: h[2], parts: [] }]); assert.equal(r.backup, true); assert.equal((await ask(admin)).safe.length, 0);
  // Teil fehlt, Original still beschädigt, im Papierkorb
  const good = readFileSync(b), t = statSync(b), bad = Buffer.from(good); bad[60] ^= 1; writeFileSync(b, bad); utimesSync(b, t.atime, t.mtime); rmSync(O(...DIR, '2025-04-01_20.mov'));
  const id = (await ben.ok('GET', '/api/photos/changes')).photos.find((p: any) => p.hash === h[2]).id; await ben.ok('POST', '/api/photos/trash', { ids: [id], on: true });
  r = await ask(); assert.deepEqual(r.safe, [{ hash: h[0], parts: [] }]);
  // Die App schickt das heile Original noch einmal, es ersetzt die kaputte Datei, ohne doppelt zu werden
  const n = (await ben.ok('GET', '/api/photos')).length, key = `live:${h[0]}:${createHash('sha256').update(new Uint8Array(500).fill(1)).digest('hex')}`; assert.deepEqual(await ben.ok('POST', '/api/photos/have', { hashes: [h[0], h[1]], parts: [key] }), { have: [h[0]], purged: [], parts: [] });
  await ben.ok('PUT', '/api/photos?name=egal.jpg', new Uint8Array(good)); await ben.ok('PUT', `/api/photos/parts/live?of=${h[0]}&name=x.mov`, new Uint8Array(500).fill(1)); assert.deepEqual(readFileSync(b), good); await s.photos.scan(); assert.equal((await ben.ok('GET', '/api/photos')).length, n);
  assert.deepEqual((await ask()).safe, [{ hash: h[0], parts: ['live'] }, { hash: h[1], parts: [] }]); await ben.ok('POST', '/api/photos/trash', { ids: [id], on: false });
});
test('Von Hand gelöschte Dateien gelten als fehlend und kommen vom Handy zurück', async () => {
  const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex'), f = O(...DIR, '2025-04-01_11.jpg'), good = readFileSync(f), h = sha(f), live = new Uint8Array(700).fill(5), key = `live:${h}:${createHash('sha256').update(live).digest('hex')}`;
  await ben.ok('PUT', `/api/photos/parts/live?of=${h}&name=x.mov`, live); const have = () => ben.ok('POST', '/api/photos/have', { hashes: [h], parts: [key] }), feed = async () => (await ben.ok('GET', '/api/photos/changes')).photos.find((p: any) => p.hash === h); assert.deepEqual(await have(), { have: [h], purged: [], parts: [key] }); assert.equal((await feed()).missing, undefined); const { id } = await feed();
  rmSync(f); rmSync(O(...DIR, '2025-04-01_11.mov')); assert.deepEqual(await have(), { have: [], purged: [], parts: [] }, 'schon vor dem nächsten Einlesen'); await s.photos.scan(); assert.equal((await feed()).missing, true); assert.equal((await feed()).id, id);
  await ben.ok('PUT', '/api/photos?name=11.jpg', new Uint8Array(good)); await ben.ok('PUT', `/api/photos/parts/live?of=${h}&name=x.mov`, live); assert.deepEqual(readFileSync(f), good); assert.deepEqual(readFileSync(O(...DIR, '2025-04-01_11.mov')), Buffer.from(live)); await s.photos.scan(); assert.equal((await feed()).missing, undefined); assert.equal((await feed()).id, id); assert.deepEqual(await have(), { have: [h], purged: [], parts: [key] });
  // Nur das Video weg
  rmSync(O(...DIR, '2025-04-01_11.mov')); await s.photos.scan(); assert.equal((await feed()).missing, true); await ben.ok('PUT', `/api/photos/parts/live?of=${h}&name=x.mov`, live); await s.photos.scan(); assert.equal((await feed()).missing, undefined);
  // Platte nicht eingehängt: nichts gilt als fehlend, nichts landet im leeren Ordner
  const away = join(data, 'platte'); renameSync(O(), away); mkdirSync(O()); await s.photos.scan(); assert.equal((await feed()).missing, undefined); assert.deepEqual((await have()).have, [h]); assert.equal((await ben.req('PUT', '/api/photos?name=neu.jpg', await jpg(77))).status, 503); assert.equal(readdirSync(O()).length, 0); rmSync(O(), { recursive: true }); renameSync(away, O()); await s.photos.scan(); assert.equal((await ben.ok('GET', `/api/photos/changes`)).photos.filter((p: any) => p.missing && p.name !== '2025-04-01_00.jpg').length, 0);
});
test('Prüfung findet stille Schäden auf beiden Seiten', async () => {
  const rot = (f: string) => { const b = readFileSync(f), t = statSync(f); b[100] ^= 255; writeFileSync(f, b); utimesSync(f, t.atime, t.mtime); }, good = readFileSync(O(...DIR, '2025-04-01_07.jpg'));
  rot(O(...DIR, '2025-04-01_07.jpg')); rot(B('Speicher', ...DIR, '2025-04-01_08.jpg'));
  let x = await go('verify'); assert.equal(x.damaged, 1); assert.equal(x.files, 29); await go(); assert.deepEqual(readFileSync(B('Speicher', ...DIR, '2025-04-01_08.jpg')), readFileSync(O(...DIR, '2025-04-01_08.jpg')));
  x = await go('restore'); assert.equal(x.damaged, 0); assert.deepEqual(readFileSync(O(...DIR, '2025-04-01_07.jpg')), good);
});
test('Server ganz neu: Datenbank aus dem Backup, Fotos zurückgeholt', async () => {
  const n = (await ben.ok('GET', '/api/photos')).length, db = readdirSync(B('Verwaltung')).filter((x) => x.endsWith('.db')).sort().pop()!;
  await go(); await s.stop(); rmSync(data, { recursive: true }); mkdirSync(O(), { recursive: true }); cpSync(B('Verwaltung', db), join(data, 'restore.db'));
  Object.assign(s, await server(data)); admin = await new App(s.base).login('Anna', 'sehr-geheim-1'); ben = await new App(s.base).login('Ben', 'ben-passwort'); await done();
  // Leerer Ordner auf der neuen Platte: Nido schreibt nichts hinein, bis jemand zurückholt oder den Ordner bestätigt
  assert.equal((await ben.req('PUT', '/api/photos?name=2025-05-05.jpg', await jpg(40))).status, 503); await s.photos.scan(); assert.equal((await admin.ok('GET', '/api/storage'))[0].foreign, true);
  await go('restore'); await ben.ok('PUT', '/api/photos?name=2025-05-05.jpg', await jpg(40)); await s.photos.scan(); assert.equal((await ben.ok('GET', '/api/photos')).length, n + 1); assert.equal((await ben.ok('GET', '/api/albums'))[0].count, 5);
  // Alle sind wieder da, nur das oben von Hand gelöschte nicht
  const gone: string[] = []; for (const p of await ben.ok('GET', '/api/photos')) if ((await ben.req('GET', `/api/photos/${p.id}/original`)).status !== 200) gone.push(p.name);
  assert.deepEqual(gone, ['2025-04-01_00.jpg']);
});
