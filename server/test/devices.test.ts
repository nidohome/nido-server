import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { App, fakeWiz, server, setup, until, wait } from './helpers.ts';

let s: Awaited<ReturnType<typeof server>>, wiz: Awaited<ReturnType<typeof fakeWiz>>, admin: App, lampId = '';
before(async () => {
  s = await server(); wiz = await fakeWiz(); admin = await setup(s.base);
  await admin.ok('PATCH', '/api/plugins/wiz', { values: { broadcast: '127.0.0.1', port: wiz.port } });
});
after(async () => { wiz.close(); await s.clean(); });

test('WiZ-Lampe suchen, hinzufügen, schalten', async () => {
  const found = await admin.ok('POST', '/api/discover', {});
  const l = found.find((d: any) => d.integration === 'wiz');
  assert.equal(l.key, 'a8bb50aabbcc'); assert.deepEqual(l.capabilities, ['on', 'brightness', 'kelvin', 'color']);
  const room = await admin.ok('POST', '/api/rooms', { name: 'Wohnzimmer' });
  lampId = (await admin.ok('POST', '/api/devices', { integration: 'wiz', device: l, roomId: room.id, name: 'Sofa' })).id;
  await admin.connect();
  assert.ok((await admin.send({ type: 'command', deviceId: lampId, command: { brightness: 80, color: '#ff0040' } })).ok);
  assert.deepEqual({ ...wiz.lamp }, { state: true, dimming: 80, r: 255, g: 0, b: 64 });
  assert.equal(admin.snap!.devices.find((d) => d.id === lampId)!.state.color, '#ff0040');
  assert.equal((await admin.send({ type: 'command', deviceId: lampId, command: { position: 5 } })).ok, false);
});
test('Änderung am Gerät selbst kommt live an', async () => {
  wiz.lamp.state = false;
  await until(() => admin.snap!.devices.find((d) => d.id === lampId)!.state.on === false, 12000, 'Statusabfrage');
});
test('Phase 1: Zeitplan schaltet, ohne dass eine App offen ist', async () => {
  admin.ws!.close(); await wait(100);
  let now = new Date(2026, 5, 10, 21, 59, 58); s.auto.now = () => now; s.auto.tick();
  await admin.ok('POST', '/api/automations', { name: 'Abendlicht', triggers: [{ type: 'time', at: '22:00' }], conditions: [{ type: 'sun', is: 'down' }], actions: [{ type: 'device', deviceId: lampId, command: { on: true, kelvin: 2400 } }] });
  wiz.log.length = 0; now = new Date(2026, 5, 10, 22, 0, 1); s.auto.tick(); s.auto.tick();
  await until(() => wiz.log.length > 0, 3000, 'Lampe an'); await wait(300);
  assert.equal(wiz.log.length, 1, 'nur einmal je Minute');
  assert.equal(wiz.lamp.state, true); assert.equal(wiz.lamp.temp, 2400);
  s.auto.now = () => new Date();
});
test('Automationen dürfen keine Tür öffnen', async () => {
  await admin.ok('PATCH', '/api/plugins/demo', { enabled: true });
  const d = (await admin.ok('POST', '/api/discover', {})).find((x: any) => x.key === 'haustuer'), id = (await admin.ok('POST', '/api/devices', { integration: 'demo', device: d })).id;
  const r = await admin.req('POST', '/api/automations', { name: 'x', triggers: [{ type: 'time', at: '08:00' }], actions: [{ type: 'device', deviceId: id, command: { lock: 'unlock' } }] });
  assert.equal(r.status, 400);
  assert.equal((await admin.req('POST', `/api/devices/${encodeURIComponent(id)}/command`, { command: { lock: 'unlock' } })).data.needsPin, true);
  assert.equal((await admin.req('POST', `/api/devices/${encodeURIComponent(id)}/command`, { command: { lock: 'unlock' }, pin: '9999' })).status, 403);
  assert.equal((await admin.req('POST', `/api/devices/${encodeURIComponent(id)}/command`, { command: { lock: 'unlock' }, pin: '4826' })).status, 200);
});
test('Plugin stürzt ab, Server läuft weiter und startet es neu', async () => {
  const pkg = (version: string, code: string) => ({ nido: 1, manifest: { id: 'wackel', name: 'Wackel', version, author: 'Test', kind: 'integration', permissions: ['network'], main: 'index.mjs' }, files: { 'index.mjs': Buffer.from(code).toString('base64') } });
  await admin.ok('POST', '/api/plugins/install', pkg('1.0.0', `import fs from 'node:fs'; export default { actions: { boom() { setTimeout(() => { throw new Error('kaputt') }, 10); return 1; }, version: () => 1,
    spy() { const r = {}; for (const [k, f] of Object.entries({ read: () => fs.readFileSync(${JSON.stringify(s.db.file)}), write: () => fs.writeFileSync('x', 'y'), exec: () => process.getBuiltinModule('child_process').execSync('whoami') })) try { f(); r[k] = 'offen'; } catch (e) { r[k] = e.code; } return { ...r, env: Object.keys(process.env).filter((k) => /PATH|USER|NIDO/i.test(k)) }; } } };`));
  await admin.ok('PATCH', '/api/plugins/wackel', { enabled: true });
  const spy = (await admin.ok('POST', '/api/plugins/wackel/action/spy', {})).result;
  assert.equal(spy.read, 'ERR_ACCESS_DENIED'); assert.equal(spy.write, 'ERR_ACCESS_DENIED'); assert.equal(spy.exec, 'ERR_ACCESS_DENIED');
  await admin.ok('POST', '/api/plugins/wackel/action/boom', {});
  const st = async () => (await admin.ok('GET', '/api/plugins')).find((p: any) => p.id === 'wackel').status;
  await until(async () => (await st()) === 'crashed', 3000, 'Absturz');
  assert.equal((await admin.req('GET', '/api/info')).status, 200);
  await until(async () => (await st()) === 'running', 8000, 'Neustart');
  // Phase 4: Plugin aktualisieren, ohne den Server neu zu starten
  await admin.ok('POST', '/api/plugins/install', pkg('1.1.0', 'export default { actions: { version: () => 2 } }'));
  assert.equal((await admin.ok('POST', '/api/plugins/wackel/action/version', {})).result, 2);
  assert.equal((await admin.req('POST', '/api/plugins/install', pkg('1.0.0', 'export default {}'))).status, 400);
  const evil = pkg('2.0.0', 'x') as any; evil.files['../../raus.mjs'] = 'eA==';
  assert.equal((await admin.req('POST', '/api/plugins/install', evil)).status, 400);
});
