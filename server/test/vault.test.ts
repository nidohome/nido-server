import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openAsBlob, readFileSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import sharp from 'sharp';
import { Vault } from '../src/storage/vault.ts';
import { App, server, setup, until } from './helpers.ts';

const PW = 'vier kleine blaue Wale', tmp = mkdtempSync(join(tmpdir(), 'vault-'));
let s: Awaited<ReturnType<typeof server>>, admin: App, ben: App, usb = '', data = '', code = '';
const jpg = async (i: number) => new Uint8Array(await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: i * 5, g: 90, b: 200 } } }).jpeg().toBuffer());
const B = (...p: string[]) => join(usb, 'Nido-Backup', ...p), O = (...p: string[]) => join(data, 'speicher', ...p), DIR = ['Nido', 'Ben', '2025', '04'];
const st = () => admin.ok('GET', '/api/photo-backup');
const go = async (what = 'run', body = {}) => { await admin.ok('POST', `/api/photo-backup/${what}`, body); await until(async () => !(await st()).job, 20000, 'fertig'); return st(); };
const files = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((x) => x.isFile()).map((x) => join(x.parentPath, x.name));
/** Nichts Lesbares auf der Platte: weder Namen noch Inhalte, und keine SQLite-Datei */
const secretDisk = () => { for (const f of files(B())) { assert.doesNotMatch(f.slice(usb.length), /2025-04-01|brief|\/Ben\/|\.jpg$|\.db$/); const b = readFileSync(f); assert.ok(!b.includes('Hallo Brief') && !b.includes('SQLite format 3') && !b.includes(Buffer.from([0xff, 0xd8, 0xff, 0xdb])), f); } };
/** Die Seite aus dem Backup, ausgeführt wie im Browser */
const page = () => runInNewContext(`${/<script id="core">([\s\S]*?)<\/script>/.exec(readFileSync(new URL('../src/storage/open.html', import.meta.url), 'utf8'))![1]}; NidoBackup`, { crypto, TextEncoder, TextDecoder, atob, Uint8Array, Uint32Array, DataView, JSON, Error }) as any;
before(async () => {
  usb = mkdtempSync(join(tmpdir(), 'usb-')); s = await server(); data = s.dir; admin = await setup(s.base);
  await admin.ok('POST', '/api/users', { name: 'Ben', role: 'member', password: 'ben-passwort' }); ben = await new App(s.base).login('Ben', 'ben-passwort');
  for (let i = 0; i < 8; i++) await ben.ok('PUT', `/api/photos?name=2025-04-01_0${i}.jpg`, await jpg(i));
  await ben.ok('PUT', '/api/files/content?path=me&name=brief.txt', new TextEncoder().encode('Hallo Brief'));
});
after(async () => { await s.clean(); rmSync(usb, { recursive: true, force: true }); rmSync(tmp, { recursive: true, force: true }); });

test('Datei: jede Größe geht hin und zurück, jede Änderung fällt auf', async () => {
  const v = Vault.fresh(), from = join(tmp, 'a'), to = join(tmp, 'b'), M = 1048576;
  for (const size of [0, 1, M - 1, M, M + 1, 2 * M, 2 * M + 17]) {
    const b = randomBytes(size); writeFileSync(from, b); const h = createHash('sha256').update(b).digest('hex');
    assert.equal(await v.seal(from, to, { path: 'Speicher/ä ö/x.jpg', size, mtime: 1700000000123.4 }), h); assert.equal(statSync(to).size, v.sealedSize('Speicher/ä ö/x.jpg', size)); assert.equal(await v.hash(to), h);
    assert.deepEqual(await v.meta(to), { path: 'Speicher/ä ö/x.jpg', size, mtime: 1700000000123 });
  }
  const good = readFileSync(to), broken = async (b: Buffer) => { writeFileSync(to, b); await assert.rejects(v.hash(to)); };
  for (const at of [0, 20, 41, 60, 700, good.length - 1]) { const b = Buffer.from(good); b[at] ^= 1; await broken(b); }
  // Abgeschnitten, auch genau am Ende eines Stücks, verlängert und vertauscht
  const head = good.length - (2 * M + 17 + 3 * 16), step = M + 16;
  writeFileSync(to, good); truncateSync(to, head + step); await assert.rejects(v.hash(to)); truncateSync(to, head); await assert.rejects(v.hash(to)); writeFileSync(to, good); appendFileSync(to, 'x'); await assert.rejects(v.hash(to));
  await broken(Buffer.concat([good.subarray(0, head), good.subarray(head + step, head + 2 * step), good.subarray(head, head + step), good.subarray(head + 2 * step)]));
  writeFileSync(to, good); await assert.rejects(Vault.fresh().hash(to)); assert.equal(v.name('a'), v.name('a')); assert.notEqual(v.name('a'), Vault.fresh().name('a'));
});
test('Passwort und Ersatzcode öffnen, alles andere nicht', async () => {
  const v = Vault.fresh(), a = await v.protect(PW); assert.match(a.code, /^([0-9A-HJKMNP-TV-Z]{5}-){4}[0-9A-HJKMNP-TV-Z]{5}$/);
  for (const x of [PW, ` ${PW} `, a.code, a.code.toLowerCase().replaceAll('-', ' ')]) assert.deepEqual((await Vault.open(a.info, x)).toJSON(), v.toJSON());
  for (const x of [PW.toUpperCase(), a.code.slice(1), '---']) await assert.rejects(Vault.open(a.info, x), /stimmt nicht/);
  const b = await v.protect('ein ganz neues Passwort'); await assert.rejects(Vault.open(b.info, PW)); await assert.rejects(Vault.open(b.info, a.code)); assert.ok(!JSON.stringify(a.info).includes(v.toJSON().key));
});
test('Einschalten stellt alles Vorhandene um, auch frühere Fassungen und Konten', async () => {
  await admin.ok('PATCH', '/api/photo-backup', { choice: 'on', path: usb, what: ['photos', 'files'], every: 'manual' }); await go();
  rmSync(O(...DIR, '2025-04-01_00.jpg')); await go(); assert.ok(files(B('Frühere Fassungen')).some((f) => f.endsWith('_00.jpg')));
  writeFileSync(B('Speicher', ...DIR, '.DS_Store'), 'brief.jpg'); writeFileSync(B('Meine Notiz.txt'), 'bleibt');
  assert.equal((await admin.req('POST', '/api/photo-backup/encrypt', { password: 'kurz' })).status, 400); assert.equal((await ben.req('POST', '/api/photo-backup/encrypt', { password: PW })).status, 403);
  code = (await admin.ok('POST', '/api/photo-backup/encrypt', { password: PW })).code; let x = await st(); assert.equal(x.config.encrypt, true); assert.equal(x.converting, true); assert.equal(x.files, 8);
  x = await go(); assert.deepEqual(x.errors, []); assert.equal(x.converting, false); assert.equal(x.text, 'Alles war schon gesichert', 'umgestellt, nicht neu kopiert'); assert.equal(x.files, 8);
  secretDisk(); assert.ok(!existsSync(B('Speicher'))); assert.equal(readFileSync(B('Meine Notiz.txt'), 'utf8'), 'bleibt'); assert.equal(files(B('Tresor')).length, 8); assert.equal(files(B('Frühere Fassungen')).length, 1); assert.ok(existsSync(B('Nido-Backup öffnen.html')));
  assert.equal(statSync(join(data, 'backup-key.json')).mode & 0o777, 0o600);
  // Weder Passwort, Code noch Schlüssel liegen offen auf der Platte oder in der Datenbank
  const key = JSON.parse(readFileSync(join(data, 'backup-key.json'), 'utf8')).key; for (const f of [...files(B()), join(data, 'nido.db'), join(data, 'nido.db-wal')]) if (existsSync(f)) for (const t of [PW, code, key]) assert.ok(!readFileSync(f).includes(t), f);
});
test('Verschlüsselt sichern: Neues, Geändertes, Gelöschtes, Schäden, Zurückholen', async () => {
  const one = O(...DIR, '2025-04-01_01.jpg'), good = readFileSync(one), t = statSync(one).mtimeMs; assert.equal((await go()).text, 'Alles war schon gesichert');
  await ben.ok('PUT', '/api/photos?name=2025-04-01_30.jpg', await jpg(30)); writeFileSync(O('Nido/Ben/Dateien/brief.txt'), 'Hallo Brief, neu'); let x = await go(); assert.match(x.text, /^2 Dateien neu/); assert.equal(x.files, 9); secretDisk();
  rmSync(one); assert.match((await go('restore')).text, /^1 Datei zurückgeholt$/); assert.deepEqual(readFileSync(one), good); assert.ok(Math.abs(statSync(one).mtimeMs - t) < 2000);
  const f = files(B('Tresor'))[0], b = readFileSync(f); b[b.length - 20] ^= 1; writeFileSync(f, b); await go('verify'); assert.ok(!existsSync(f), 'kaputte Kopie ist weg'); assert.match((await go()).text, /^1 Datei neu/); assert.ok(existsSync(f));
});
test('Die Seite im Backup öffnet alles ohne Nido', async () => {
  const P = page(), info = JSON.parse(readFileSync(B('Verwaltung/Schlüssel.json'), 'utf8')).vault; assert.deepEqual(info, JSON.parse(readFileSync(B('.nido-backup.json'), 'utf8')).vault);
  await assert.rejects(P.unlock(info, 'falsches Passwort'), /stimmt nicht/); const master = await P.unlock(info, code); assert.deepEqual(Buffer.from(await P.unlock(info, PW)), Buffer.from(master));
  const read = async (f: string) => { const blob = await openAsBlob(f), parts = []; for await (const c of P.content(master, blob)) parts.push(c); return { meta: await P.meta(master, blob), body: Buffer.concat(parts) }; };
  for (const f of files(B('Tresor'))) { const { meta, body } = await read(f); assert.ok(meta.path.startsWith('Speicher/')); assert.deepEqual(body, readFileSync(O(...meta.path.split('/').slice(1)))); assert.equal(body.length, meta.size); }
  // Große Datei über mehrere Stücke
  const v = Vault.from(JSON.parse(readFileSync(join(data, 'backup-key.json'), 'utf8'))), big = randomBytes(2 * 1048576); writeFileSync(join(tmp, 'g'), big); await v.seal(join(tmp, 'g'), join(tmp, 'h'), { path: 'g', size: big.length, mtime: 1 }); assert.deepEqual((await read(join(tmp, 'h'))).body, big);
  truncateSync(join(tmp, 'h'), statSync(join(tmp, 'h')).size - 1048576 - 16); await assert.rejects(read(join(tmp, 'h')), /beschädigt/);
  const db = files(B('Verwaltung')).filter((f) => f.endsWith('.db.nido')).sort().pop()!; writeFileSync(join(tmp, 'restore.db'), (await read(db)).body);
});
test('Neuer Server: gesperrt, bis Passwort oder Code stimmt, dann alles zurück', async () => {
  await s.stop(); rmSync(data, { recursive: true }); mkdirSync(O(), { recursive: true }); cpSync(join(tmp, 'restore.db'), join(data, 'restore.db')); Object.assign(s, await server(data));
  admin = await new App(s.base).login('Anna', 'sehr-geheim-1'); ben = await new App(s.base).login('Ben', 'ben-passwort'); let x = await st(); assert.equal(x.locked, true); assert.equal(x.ready, false);
  const before = files(B()).length; assert.match((await admin.req('POST', '/api/photo-backup/run', {})).data.error, /verschlüsselt/); assert.equal((await admin.req('POST', '/api/photo-backup/encrypt', { password: 'ein ganz anderes Passwort' })).status, 400); assert.equal(files(B()).length, before);
  assert.equal((await admin.req('POST', '/api/photo-backup/unlock', { secret: 'falsches Passwort' })).status, 400); assert.equal((await st()).locked, true);
  await admin.ok('POST', '/api/photo-backup/unlock', { secret: code }); assert.equal((await st()).locked, false); assert.equal((await st()).converting, false, 'ist schon alles verschlüsselt'); x = await go('restore'); assert.match(x.text, /^9 Dateien zurückgeholt$/); assert.equal(readFileSync(O('Nido/Ben/Dateien/brief.txt'), 'utf8'), 'Hallo Brief, neu');
  x = await go(); assert.equal(x.text, 'Alles war schon gesichert'); assert.deepEqual(x.errors, []); assert.equal(x.converting, false); secretDisk();
});
test('Neues Passwort gilt sofort, ohne dass Dateien neu geschrieben werden', async () => {
  const f = files(B('Tresor'))[0], t = statSync(f).mtimeMs, next = (await admin.ok('POST', '/api/photo-backup/encrypt', { password: 'fünf große rote Fische' })).code, info = JSON.parse(readFileSync(B('.nido-backup.json'), 'utf8')).vault;
  assert.notEqual(next, code); for (const x of [PW, code]) await assert.rejects(Vault.open(info, x)); await Vault.open(info, next); await go(); assert.equal(statSync(f).mtimeMs, t);
});
test('Unterbrochene Umstellung geht weiter, und halb Umgestelltes lässt sich zurückholen', async () => {
  await admin.ok('POST', '/api/photo-backup/decrypt', {}); const f = files(B('Tresor')).sort()[0], b = readFileSync(f), bad = Buffer.from(b); bad[bad.length - 3] ^= 1;
  // Eine Datei ist kaputt, ihr Original aber da: wird neu gesichert. Bis alles umgestellt ist, bleibt der Schlüssel.
  writeFileSync(f, bad); let x = await go(); assert.equal(x.errors.length, 1); assert.equal(x.converting, true); assert.ok(existsSync(join(data, 'backup-key.json'))); assert.ok(existsSync(f)); assert.equal(files(B('Speicher')).length, 9);
  rmSync(B('Speicher', ...DIR, '2025-04-01_03.jpg')); const v = Vault.from(JSON.parse(readFileSync(join(data, 'backup-key.json'), 'utf8'))), P = 'Speicher/Nido/Ben/2025/04/2025-04-01_03.jpg', to = B('Tresor', ...v.name(P).split('/')); mkdirSync(join(to, '..'), { recursive: true }); await v.seal(O(...DIR, '2025-04-01_03.jpg'), to, { path: P, size: statSync(O(...DIR, '2025-04-01_03.jpg')).size, mtime: statSync(O(...DIR, '2025-04-01_03.jpg')).mtimeMs });
  const good = readFileSync(O(...DIR, '2025-04-01_03.jpg')); rmSync(O(...DIR, '2025-04-01_03.jpg')); await go('restore'); assert.deepEqual(readFileSync(O(...DIR, '2025-04-01_03.jpg')), good);
  x = await go(); assert.deepEqual(x.errors, []); assert.equal(x.converting, false); assert.ok(!existsSync(B('Tresor'))); assert.ok(!existsSync(join(data, 'backup-key.json'))); assert.ok(!existsSync(B('Nido-Backup öffnen.html'))); assert.equal(JSON.parse(readFileSync(B('.nido-backup.json'), 'utf8')).vault, undefined);
  for (const p of files(O('Nido'))) assert.deepEqual(readFileSync(B('Speicher/Nido', p.slice(O('Nido').length + 1))), readFileSync(p)); assert.ok(files(B('Frühere Fassungen')).some((p) => p.endsWith('_00.jpg'))); assert.ok(files(B('Verwaltung')).every((p) => p.endsWith('.db')));
});
