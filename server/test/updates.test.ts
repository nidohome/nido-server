import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { type IncomingMessage, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { VERSION } from '../src/core/config.ts';
import { newer } from '../src/core/updates.ts';
import { App, server, setup, until } from './helpers.ts';

const body = (r: IncomingMessage) => new Promise<Buffer>((ok) => { const p: Buffer[] = []; r.on('data', (c) => p.push(c)); r.on('end', () => ok(Buffer.concat(p))); });
async function listen(handler: Parameters<typeof createServer>[1]) { const s = createServer(handler); await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok)); return { s, host: `127.0.0.1:${(s.address() as AddressInfo).port}` }; }

// Nachgebautes GitHub, nachgebauter Update-Helfer und nachgebauter Push-Dienst
let release: object | null = {}, helper: 'kein-neues-image' | 'ersetzt-container' = 'kein-neues-image', calls: string[] = [];
const pushes: Array<{ headers: IncomingMessage['headers']; body: Buffer; path: string }> = [];
let gone = false;
let gh: Awaited<ReturnType<typeof listen>>, up: Awaited<ReturnType<typeof listen>>, ps: Awaited<ReturnType<typeof listen>>;
before(async () => {
  gh = await listen((q, r) => {
    // Privates Repo: keine Releases sichtbar, die Versionen stehen beim Image
    if (!release) { const o = q.url?.startsWith('/token') ? { token: 'abc' } : q.url?.includes('/tags/list') && q.headers.authorization === 'Bearer abc' ? { tags: ['latest', 'test', 'v9.9.0', 'v9.10.0', 'v9.2.0'] } : null; r.writeHead(o ? 200 : 404).end(JSON.stringify(o)); return; }
    r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(release)); });
  up = await listen((q, r) => { calls.push(String(q.headers.authorization)); if (helper === 'ersetzt-container') { q.socket.destroy(); return; } r.writeHead(200).end(); });
  ps = await listen(async (q, r) => { pushes.push({ headers: q.headers, body: await body(q), path: q.url || '' }); r.writeHead(gone && q.url === '/weg' ? 410 : 201).end(); });
  Object.assign(process.env, { NIDO_UPDATE_URL: `http://${gh.host}/latest`, NIDO_UPDATER_URL: `http://${up.host}/v1/update`, NIDO_UPDATER_TOKEN: 'geheim', NIDO_PUSH_HOSTS: ps.host });
});
after(() => { for (const x of [gh, up, ps]) x.s.close(); for (const k of ['NIDO_UPDATE_URL', 'NIDO_UPDATER_URL', 'NIDO_UPDATER_TOKEN', 'NIDO_PUSH_HOSTS']) delete process.env[k]; });

test('Versionen vergleichen', () => {
  assert.ok(newer('0.2.0', '0.1.9')); assert.ok(newer('v1.10.0', '1.9.3')); assert.ok(!newer('0.1.0', '0.1.0')); assert.ok(!newer('0.0.9', '0.1.0'));
});

test('Updates: finden, einmal melden, per Knopf über den Helfer installieren, nach dem Neustart bestätigen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nido-up-')); let s = await server(dir);
  try {
    const admin = await setup(s.base);
    await admin.ok('POST', '/api/users', { name: 'Ben', role: 'member', password: 'ben-passwort' });
    assert.equal((await (await new App(s.base).login('Ben', 'ben-passwort')).req('GET', '/api/update')).status, 403);
    release = { tag_name: `v${VERSION}`, name: 'Gleich', body: '', html_url: 'x' };
    let st = await admin.ok('POST', '/api/update/check', {});
    assert.equal(st.available, false); assert.equal(st.how, 'docker'); assert.equal(st.canInstall, true);
    assert.equal((await admin.req('POST', '/api/update/install', {})).status, 400, 'Nichts zu tun');
    release = { tag_name: 'v9.0.0', name: 'Nido 9', body: '- Alles neu', html_url: 'https://github.com/x', published_at: '2026-12-20T10:00:00Z' };
    st = await admin.ok('POST', '/api/update/check', {}); await admin.ok('POST', '/api/update/check', {});
    assert.equal(st.available, true); assert.equal(st.latest.version, '9.0.0'); assert.equal(st.latest.notes, '- Alles neu');
    assert.equal(s.hub.notifications().filter((n) => n.text.includes('Nido 9.0.0 ist da')).length, 1, 'Nur einmal melden');

    const vorher = release; release = null; process.env.NIDO_REGISTRY = `http://${gh.host}`;
    st = await admin.ok('POST', '/api/update/check', {}); assert.equal(st.latest.version, '9.10.0'); assert.equal(st.error, '');
    release = vorher; delete process.env.NIDO_REGISTRY; await admin.ok('POST', '/api/update/check', {});

    // Der Helfer findet kein neues Image: Nido läuft weiter und sagt warum
    await admin.ok('POST', '/api/update/install', {});
    await until(() => s.hub.notifications().some((n) => n.text.includes('hat nicht geklappt')), 5000, 'Fehlermeldung');
    assert.deepEqual(calls, ['Bearer geheim']); assert.equal((await admin.ok('GET', '/api/update')).job, null);
    assert.ok(s.backups.list().length >= 1, 'Vorher gesichert');

    // Der Helfer ersetzt den Container: Die Verbindung bricht ab, Nido merkt sich das Ziel
    helper = 'ersetzt-container';
    await admin.ok('POST', '/api/update/install', {});
    await until(() => calls.length === 2, 5000, 'Helfer gerufen');
    assert.equal(s.db.get<{ to: string } | null>('update.pending', null)?.to, '9.0.0');
    // So sieht der Neustart mit der neuen Version aus
    s.db.set('update.pending', { from: '0.0.1', to: VERSION, at: Date.now() });
    await s.stop(); s = await server(dir);
    assert.ok(s.hub.notifications().some((n) => n.text.includes(`jetzt auf Version ${VERSION}`)));
    assert.equal(s.db.get('update.pending', null), null);
  } finally { await s.clean(); }
});

/** Entschlüsselt wie ein Browser (RFC 8291) */
function decrypt(buf: Buffer, me: ReturnType<typeof createECDH>, auth: Buffer) {
  const salt = buf.subarray(0, 16), idlen = buf[20], keyid = buf.subarray(21, 21 + idlen), data = buf.subarray(21 + idlen);
  const h = (k: Buffer, d: Buffer) => createHmac('sha256', k).update(d).digest(), shared = me.computeSecret(keyid);
  const ikm = h(h(auth, shared), Buffer.concat([Buffer.from('WebPush: info\0'), me.getPublicKey(), keyid, Buffer.from([1])])), prk = h(salt, ikm);
  const d = createDecipheriv('aes-128-gcm', h(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16), h(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12));
  d.setAuthTag(data.subarray(-16));
  const plain = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
}

test('Push: verschlüsselt, mit Ausweis, nach gewählten Stufen, abgemeldete Geräte fallen raus', async () => {
  const s = await server();
  try {
    const admin = await setup(s.base), me = createECDH('prime256v1'); me.generateKeys();
    const auth = randomBytes(16), sub = (path: string) => ({ endpoint: `http://${ps.host}${path}`, keys: { p256dh: me.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } });
    assert.equal((await admin.req('POST', '/api/push', { subscription: { ...sub('/x'), endpoint: 'https://boese.example/x' } })).status, 400, 'Nur echte Push-Dienste');
    const { key } = await admin.ok('GET', '/api/push');
    const { id } = await admin.ok('POST', '/api/push', { subscription: sub('/handy'), name: 'iPhone', levels: ['alarm'] });
    await admin.ok('POST', '/api/push', { subscription: sub('/weg'), name: 'Alter Laptop', levels: ['alarm', 'warn', 'info'] });

    s.hub.notify('info', 'Nur zur Info'); s.hub.notify('alarm', 'Haustür ist offen');
    await until(() => pushes.filter((p) => p.path === '/handy').length === 1 && pushes.filter((p) => p.path === '/weg').length === 2, 5000, 'Push');
    const p = pushes.find((x) => x.path === '/handy')!;
    assert.deepEqual({ ...decrypt(p.body, me, auth), at: 0, tag: '' }, { title: 'Nido: Achtung', body: 'Haustür ist offen', level: 'alarm', at: 0, tag: '' });
    assert.equal(p.headers['content-encoding'], 'aes128gcm'); assert.equal(p.headers.urgency, 'high');
    // Der Ausweis ist mit dem Schlüssel des Servers unterschrieben
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(String(p.headers.authorization))!;
    assert.equal(m[4], key);
    const raw = Buffer.from(key, 'base64url'), pub = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
    assert.ok(verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url')));
    assert.equal(JSON.parse(Buffer.from(m[2], 'base64url').toString()).aud, `http://${ps.host}`);

    gone = true; s.hub.notify('warn', 'Platte warm');
    await until(async () => (await admin.ok('GET', '/api/push')).devices.length === 1, 5000, 'Abgemeldetes Gerät vergessen');
    await admin.ok('POST', `/api/push/${id}/test`, {});
    assert.equal(decrypt(pushes.at(-1)!.body, me, auth).body, 'So sehen Mitteilungen von Nido aus.');
    const sw = await fetch(`${s.base}/api/push/sw.js`); assert.equal(sw.headers.get('service-worker-allowed'), '/'); assert.match(await sw.text(), /showNotification/);
  } finally { await s.clean(); }
});
