import assert from 'node:assert/strict';
import { request } from 'node:https';
import { connect } from 'node:tls';
import { after, before, test } from 'node:test';
import { App, server, setup, until } from './helpers.ts';

type Res = { status: number; data: any } | { closed: true };
let s: Awaited<ReturnType<typeof server>>, admin: App, ben: App, key: { pfx: Buffer; passphrase: string };
/** Anfrage an einen Port, auf Wunsch mit Geräteschlüssel */
const call = (port: number, method: string, path: string, o: { token?: string; pfx?: Buffer; passphrase?: string; body?: unknown; headers?: Record<string, string> } = {}) => new Promise<Res>((ok) => {
  const q = request({ host: '127.0.0.1', port, method, path, rejectUnauthorized: false, pfx: o.pfx, passphrase: o.passphrase, agent: false, headers: { 'X-Nido': '1', ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}), ...(o.body ? { 'Content-Type': 'application/json' } : {}), ...o.headers } }, (r) => {
    const p: Buffer[] = []; r.on('data', (c) => p.push(c)); r.on('end', () => { const t = Buffer.concat(p).toString(); let data: any = t; try { data = JSON.parse(t); } catch {} ok({ status: r.statusCode!, data }); });
  });
  q.on('error', () => ok({ closed: true })); q.end(o.body ? JSON.stringify(o.body) : undefined);
});
const D = () => s.cfg.directPort, H = () => s.cfg.httpsPort, closed = { closed: true };
before(async () => {
  s = await server(undefined, { httpsPort: 18543, directPort: 18544 }); admin = await setup(s.base);
  await admin.ok('POST', '/api/users', { name: 'Ben', role: 'member', password: 'ben-passwort' }); ben = await new App(s.base).login('Ben', 'ben-passwort');
});
after(async () => { await s.clean(); });

test('Aus, bis ein Admin es einschaltet', async () => {
  assert.deepEqual(await call(18544, 'GET', '/api/reach'), closed); assert.equal((await ben.req('PATCH', '/api/direct', { on: true })).status, 403); assert.equal((await ben.req('GET', '/api/direct')).status, 403);
  assert.equal((await ben.ok('GET', '/api/reach')).key, 'off'); assert.equal(((await call(H(), 'POST', '/api/direct/key', { token: ben.token })) as any).status, 400);
  await admin.ok('PATCH', '/api/direct', { on: true, host: 'abc.myfritz.net', external: 443 }); const r = await ben.ok('GET', '/api/reach'); assert.equal(r.key, 'need'); assert.ok(r.away.includes('https://abc.myfritz.net:443'));
  for (const host of ['https://x.de', 'x.de:1', 'a b.de', '../x']) assert.equal((await admin.req('PATCH', '/api/direct', { host })).status, 400, host);
});
test('Schlüssel gibt es nur verschlüsselt, zu Hause und für Apps', async () => {
  assert.equal((await ben.req('POST', '/api/direct/key', {})).status, 403, 'nicht über HTTP'); assert.equal(((await call(H(), 'POST', '/api/direct/key')) as any).status, 401);
  assert.equal(((await call(H(), 'POST', '/api/direct/key', { token: ben.token, headers: { 'X-Forwarded-For': '8.8.8.8' } })) as any).status, 403, 'nicht von unterwegs');
  const r = (await call(H(), 'POST', '/api/direct/key', { token: ben.token })) as any; assert.equal(r.status, 200); key = { pfx: Buffer.from(r.data.p12, 'base64'), passphrase: r.data.password }; assert.equal((await ben.ok('GET', '/api/reach')).key, 'have');
});
test('Ohne Schlüssel kein einziges Byte Antwort', async () => {
  assert.deepEqual(await call(D(), 'GET', '/api/photos', { token: ben.token }), closed, 'Anmeldung allein reicht nicht'); assert.deepEqual(await call(D(), 'GET', '/api/info'), closed);
  // Fremder, aber gültig gebauter Schlüssel
  const { generate } = (await import('selfsigned')).default, f = generate([{ name: 'commonName', value: 'Nido Connect' }], { days: 1, keySize: 2048 });
  const got = await new Promise<string>((ok) => { let t = ''; const c = connect({ host: '127.0.0.1', port: D(), rejectUnauthorized: false, key: f.private, cert: f.cert }, () => c.write('GET /api/photos HTTP/1.1\r\nHost: x\r\n\r\n')); c.on('data', (b) => (t += b)); c.on('error', () => {}); c.on('close', () => ok(t)); }); assert.equal(got, '');
});
test('Mit Schlüssel und passender Anmeldung nur Fotos, sonst nichts', async () => {
  assert.equal(((await call(D(), 'GET', '/api/photos', { ...key, token: ben.token })) as any).status, 200); assert.equal(((await call(D(), 'GET', '/api/photos', { ...key })) as any).status, 401, 'Schlüssel allein reicht nicht'); assert.equal(((await call(D(), 'GET', '/api/photos', { ...key, token: admin.token })) as any).status, 401, 'fremde Anmeldung passt nicht zum Schlüssel');
  for (const [m, p] of [['POST', '/api/login'], ['GET', '/api/info'], ['GET', '/api/snapshot'], ['GET', '/admin/'], ['GET', '/'], ['GET', '/api/files'], ['POST', '/api/photos/import'], ['GET', '/api/users'], ['POST', '/api/direct/key'], ['GET', '/api/photos/%2e%2e/users'], ['POST', '/api/setup'], ['GET', '/api/photosx']] as const) assert.equal(((await call(D(), m, p, { ...key, token: ben.token, body: m === 'POST' ? {} : undefined })) as any).status, 404, p);
  // Punkte im Pfad führen nicht hinaus
  assert.notEqual(((await call(D(), 'GET', '/api/photos/../users', { ...key, token: ben.token })) as any).status, 200);
});
test('Wiederaufgenommene Verbindungen prüfen den Schlüssel auch', async () => {
  let ses: Buffer | undefined; const go = (session?: Buffer) => new Promise<string>((ok) => { let t = ''; const c = connect({ host: '127.0.0.1', port: D(), rejectUnauthorized: false, ...(session ? { session } : key) }, () => c.write(`GET /api/photos HTTP/1.1\r\nHost: x\r\nConnection: close\r\nAuthorization: Bearer ${ben.token}\r\n\r\n`)); c.on('session', (x) => { ses = x; }); c.on('data', (b) => (t += b)); c.on('error', () => {}); c.on('close', () => ok(t)); });
  assert.match(await go(), /^HTTP\/1\.1 200/); assert.ok(ses); const again = await go(ses); assert.ok(again === '' || /^HTTP\/1\.1 200/.test(again)); assert.match(await go(), /^HTTP\/1\.1 200/);
});
test('Abmelden sperrt sofort, Neustart behält Schlüssel, Aus macht zu', async () => {
  const id = (await ben.ok('GET', '/api/sessions')).find((x: any) => x.current).id; await s.stop(); Object.assign(s, await server(s.dir, { httpsPort: 18543, directPort: 18544 })); ben.base = s.base; admin.base = s.base;
  assert.equal(((await call(D(), 'GET', '/api/photos', { ...key, token: ben.token })) as any).status, 200);
  await admin.ok('DELETE', `/api/sessions/${id}`); assert.deepEqual(await call(D(), 'GET', '/api/photos', { ...key, token: ben.token }), closed); assert.equal((await admin.ok('GET', '/api/direct')).devices, 0);
  await admin.ok('PATCH', '/api/direct', { on: false }); await until(async () => 'closed' in (await call(18544, 'GET', '/api/reach')), 3000, 'zu'); assert.deepEqual((await admin.ok('GET', '/api/reach')).away.filter((u: string) => u.includes('myfritz')), []);
});
