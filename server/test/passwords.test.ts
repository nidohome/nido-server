import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { App, server, setup } from './helpers.ts';

let s: Awaited<ReturnType<typeof server>>, admin: App, ben: App, handy: App;
const b = (n: number) => randomBytes(n).toString('base64'), proof = b(32), vault = randomUUID();
const info = (over = {}) => ({ v: 1, id: vault, kdf: { name: 'PBKDF2-SHA256', rounds: 1_000_000, salt: b(32) }, password: b(60), recovery: b(60), changed: Date.now(), ...over });
const put = (a: App, items: object[], v = vault) => a.req('PUT', '/api/passwords/items', { vault: v, items });
const since = (a: App, n: number) => a.ok('GET', `/api/passwords/items?vault=${vault}&since=${n}`);
before(async () => {
  s = await server(); admin = await setup(s.base);
  await admin.ok('POST', '/api/users', { name: 'Ben', role: 'member', password: 'ben-passwort' });
  ben = await new App(s.base).login('Ben', 'ben-passwort'); handy = await new App(s.base).login('Ben', 'ben-passwort');
});
after(() => s.clean());

test('Tresor anlegen: genau einer je Person, schwache Einstellungen abgelehnt', async () => {
  assert.deepEqual(await ben.ok('GET', '/api/passwords'), { vault: null, rev: 0 });
  for (const x of [{ v: 2 }, { id: 'x' }, { password: b(20) }, { kdf: { name: 'PBKDF2-SHA256', rounds: 1000, salt: b(32) } }, { kdf: { name: 'MD5', rounds: 1e6, salt: b(32) } }]) assert.equal((await ben.req('POST', '/api/passwords', { info: info(x), proof })).status, 400);
  const i = info(); assert.deepEqual((await ben.ok('POST', '/api/passwords', { info: i, proof })).vault, i);
  assert.equal((await ben.req('POST', '/api/passwords', { info: info({ id: randomUUID() }), proof })).status, 409);
  assert.equal((await admin.ok('GET', '/api/passwords')).vault, null, 'auch ein Admin sieht nur seinen eigenen');
  assert.equal((await new App(s.base).req('GET', '/api/passwords')).status, 401);
});
test('Abgleich: nur Neues, Konflikte überschreiben nichts, Wiederholung schadet nicht', async () => {
  const x = randomUUID(), y = randomUUID(), a = b(80), a2 = b(80);
  const r = (await put(ben, [{ id: x, base: 0, data: a }, { id: y, base: 0, data: b(80) }])).data; assert.equal(r.rev, 2); assert.equal(r.saved.length, 2);
  assert.deepEqual((await put(ben, [{ id: x, base: 0, data: a }])).data, { rev: 2, saved: [{ id: x, rev: 1 }], conflicts: [] }, 'gleiche Anfrage noch einmal');
  assert.equal((await since(handy, 0)).items.length, 2);
  await put(handy, [{ id: x, base: 1, data: a2 }]);
  const c = (await put(ben, [{ id: x, base: 1, data: b(80) }])).data; assert.deepEqual(c.conflicts, [{ id: x, rev: 3, data: a2 }]); assert.deepEqual(c.saved, []);
  assert.deepEqual(await since(ben, 2), { rev: 3, items: [{ id: x, rev: 3, data: a2 }] });
  await put(ben, [{ id: y, base: 2, data: null }]); assert.deepEqual((await since(handy, 3)).items, [{ id: y, rev: 4, data: null }]);
  for (const bad of [{ id: 'x', base: 0, data: a }, { id: x, base: -1, data: a }, { id: x, base: 3, data: 'Klartext mit Leerzeichen, viel zu lesbar!' }]) assert.equal((await put(ben, [bad])).status, 400);
});
test('Niemand sonst kommt an die Einträge', async () => {
  assert.equal((await admin.req('GET', `/api/passwords/items?vault=${vault}&since=0`)).status, 404);
  assert.equal((await put(admin, [])).status, 404); assert.equal((await put(ben, [], randomUUID())).status, 409);
  await admin.ok('POST', '/api/users', { name: 'Gast', role: 'guest', password: 'gast-passwort' });
  assert.equal((await (await new App(s.base).login('Gast', 'gast-passwort')).req('GET', '/api/passwords')).status, 403);
});
test('Schlüssel ändern nur mit Nachweis, Löschen nur mit dem Nido-Passwort', async () => {
  const i = info(); assert.equal((await ben.req('PATCH', '/api/passwords', { info: i, proof: b(32) })).status, 403);
  assert.deepEqual((await ben.ok('PATCH', '/api/passwords', { info: i, proof })).vault, i);
  for (const f of ['proof', 'info']) assert.ok(!JSON.stringify(await ben.ok('GET', '/api/passwords')).includes(`"${f}"`)); 
  assert.ok(!JSON.stringify(s.db.all('SELECT * FROM vaults')).includes(proof), 'der Nachweis liegt nur als Prüfsumme da');
  assert.equal((await ben.req('POST', '/api/passwords/remove', { password: 'falsch' })).status, 403);
  await ben.ok('POST', '/api/passwords/remove', { password: 'ben-passwort' });
  assert.equal((await ben.ok('GET', '/api/passwords')).vault, null); assert.equal(s.db.all('SELECT * FROM vault_items').length, 0);
});
test('Konto weg, Tresor weg; Raten wird gebremst', async () => {
  await ben.ok('POST', '/api/passwords', { info: info(), proof }); await put(ben, [{ id: randomUUID(), base: 0, data: b(80) }]);
  const tries = []; for (let i = 0; i < 7; i++) tries.push((await ben.req('PATCH', '/api/passwords', { info: info(), proof: b(32) })).status);
  assert.equal(tries.at(-1), 429);
  const id = (await admin.ok('GET', '/api/snapshot')).users.find((u: { name: string }) => u.name === 'Ben').id;
  await admin.ok('DELETE', `/api/users/${id}`); assert.equal(s.db.all('SELECT * FROM vaults').length + s.db.all('SELECT * FROM vault_items').length, 0);
});
