import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { loadConfig } from '../src/core/config.ts';
import { App, server, setup, until } from './helpers.ts';
// Derselbe Code, mit dem das Plugin spricht. So prüft der Test auch das Protokoll in beide Richtungen.
// Das Repo nido-plugins liegt im GitHub-Bau im Ordner plugins/, beim Entwickeln daneben. loadConfig kennt beides.
const bluetooth = join(loadConfig({ dataDir: tmpdir() }).pluginsDir, 'bluetooth');
const { decode, encode, size } = await import(join(bluetooth, 'dbus.mjs'));
const { fromXy, toXy } = await import(join(bluetooth, 'index.mjs'));

type Props = Record<string, unknown>;
const variant = (v: unknown): [string, unknown] => (typeof v === 'boolean' ? ['b', v] : typeof v === 'string' ? ['s', v] : typeof v === 'number' ? ['u', v] : Buffer.isBuffer(v) ? ['ay', v] : ['as', v]);
const DEV = '/org/bluez/hci0/dev_C4_29_96_AA_BB_CC', CHAR = (n: number) => `${DEV}/service0010/char00${10 + n}`;
const HUE = (n: number) => `932c32bd-000${n}-47a2-835a-a8d455b859dd`;

/** Nachgebautes BlueZ mit einer Hue-Lampe in Reichweite */
function fakeBluez(path: string) {
  const lamp = { pairable: false, seen: false, writes: [] as string[] };
  const objs: Record<string, Record<string, Props>> = {
    '/org/bluez/hci0': { 'org.bluez.Adapter1': { Address: '00:1A:7D:DA:71:13', Powered: false } },
    [DEV]: { 'org.bluez.Device1': { Address: 'C4:29:96:AA:BB:CC', Name: 'Hue color lamp', Alias: 'Hue color lamp', UUIDs: ['0000fe0f-0000-1000-8000-00805f9b34fb'], Paired: false, Trusted: false, Connected: false, ServicesResolved: false } },
    [CHAR(2)]: { 'org.bluez.GattCharacteristic1': { UUID: HUE(2), Value: Buffer.from([0]) } },
    [CHAR(3)]: { 'org.bluez.GattCharacteristic1': { UUID: HUE(3), Value: Buffer.from([127]) } },
    [CHAR(4)]: { 'org.bluez.GattCharacteristic1': { UUID: HUE(4), Value: Buffer.from([0x6e, 0x01]) } },
    [CHAR(5)]: { 'org.bluez.GattCharacteristic1': { UUID: HUE(5), Value: Buffer.from([0, 0, 0, 0]) } },
    [`${DEV}/service0020/char0021`]: { 'org.bluez.GattCharacteristic1': { UUID: '00002a24-0000-1000-8000-00805f9b34fb', Value: Buffer.from('LCA006') } }
  };
  const visible = () => Object.fromEntries(Object.entries(objs).filter(([p]) => lamp.seen || !p.startsWith(DEV)).map(([p, ifs]) => [p, Object.fromEntries(Object.entries(ifs).map(([i, ps]) => [i, Object.fromEntries(Object.entries(ps).filter(([k]) => k !== 'Value').map(([k, v]) => [k, variant(v)]))]))]));
  const handle = (m: any): { signature?: string; body?: unknown[]; error?: string } => {
    const dev = objs[DEV]['org.bluez.Device1'];
    switch (m.member) {
      case 'Hello': return { signature: 's', body: [':1.42'] };
      case 'GetManagedObjects': return { signature: 'a{oa{sa{sv}}}', body: [visible()] };
      case 'Set': objs[m.path][m.body[0]][m.body[1]] = m.body[2]; return {};
      case 'SetDiscoveryFilter': case 'StopDiscovery': case 'RegisterAgent': return {};
      case 'StartDiscovery': lamp.seen = true; return {};
      case 'Pair': if (!lamp.pairable) return { error: 'org.bluez.Error.AuthenticationFailed' }; dev.Paired = true; return {};
      case 'Connect': if (!dev.Paired) return { error: 'org.bluez.Error.Failed' }; dev.Connected = true; dev.ServicesResolved = true; return {};
      case 'ReadValue': return { signature: 'ay', body: [objs[m.path]['org.bluez.GattCharacteristic1'].Value] };
      case 'WriteValue': objs[m.path]['org.bluez.GattCharacteristic1'].Value = m.body[0]; lamp.writes.push(`${(objs[m.path]['org.bluez.GattCharacteristic1'].UUID as string).slice(12, 13)}:${m.body[0].toString('hex')}`); return {};
      default: return { error: 'org.freedesktop.DBus.Error.UnknownMethod' };
    }
  };
  let serial = 0;
  const srv = createServer((sock: Socket) => {
    let buf = Buffer.alloc(0), authed = false;
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!authed) {
        const text = buf.toString('latin1');
        if (/AUTH EXTERNAL [0-9a-f]+\r\n/.test(text) && !text.includes('BEGIN\r\n')) { sock.write('OK 0123456789abcdef0123456789abcdef\r\n'); return; }
        const at = text.indexOf('BEGIN\r\n'); if (at < 0) return;
        authed = true; buf = buf.subarray(at + 7);
      }
      for (let n = size(buf); n && buf.length >= n; n = size(buf)) {
        const m = decode(buf.subarray(0, n)); buf = buf.subarray(n);
        if (m.type !== 1) continue;
        const r = handle(m), base = { serial: ++serial, replySerial: m.serial, destination: ':1.42' };
        sock.write(encode(r.error ? { type: 3, ...base, error: r.error, signature: 's', body: [r.error] } : { type: 2, ...base, signature: r.signature || '', body: r.body || [] }));
      }
    });
    sock.on('error', () => {});
  });
  return { lamp, objs, listen: () => new Promise<void>((ok) => srv.listen(path, ok)), close: () => srv.close() };
}

let s: Awaited<ReturnType<typeof server>>, admin: App, bz: ReturnType<typeof fakeBluez>;
const dir = mkdtempSync(join(tmpdir(), 'nido-bt-'));
before(async () => {
  bz = fakeBluez(join(dir, 'bus.sock')); await bz.listen();
  process.env.DBUS_SYSTEM_BUS_ADDRESS = `unix:path=${join(dir, 'bus.sock')}`;
  s = await server(); admin = await setup(s.base);
  await admin.ok('PATCH', '/api/plugins/bluetooth', { enabled: true });
  await until(async () => (await admin.ok('GET', '/api/plugins')).find((p: any) => p.id === 'bluetooth')?.status === 'running', 8000, 'Bluetooth-Plugin');
});
after(async () => { delete process.env.DBUS_SYSTEM_BUS_ADDRESS; await s.clean(); bz.close(); rmSync(dir, { recursive: true, force: true }); });

test('Farben: Hin und zurück bleibt die Farbe erkennbar', () => {
  for (const hex of ['#ff0000', '#00ff00', '#0000ff', '#ffa040']) {
    const back = fromXy(...(toXy(hex) as [number, number])), d = [1, 3, 5].map((i) => Math.abs(parseInt(hex.slice(i, i + 2), 16) - parseInt(back.slice(i, i + 2), 16)));
    assert.ok(Math.max(...d) < 40, `${hex} wurde ${back}`);
  }
});

test('Hue per Bluetooth: erst nicht sichtbar, dann koppeln, schalten, Farbe und Zustand lesen', async () => {
  const no = await admin.req('POST', '/api/plugins/bluetooth/action/pair', {});
  assert.equal(no.status, 502); assert.match(no.data.error, /Hue-App sichtbar/);
  assert.equal(bz.objs['/org/bluez/hci0']['org.bluez.Adapter1'].Powered, true, 'Bluetooth wird eingeschaltet');

  bz.lamp.pairable = true;
  const [d] = (await admin.ok('POST', '/api/plugins/bluetooth/action/pair', {})).result;
  assert.equal(d.key, 'c4:29:96:aa:bb:cc'); assert.equal(d.model, 'LCA006'); assert.deepEqual(d.capabilities, ['on', 'brightness', 'kelvin', 'color']);
  assert.equal(bz.objs[DEV]['org.bluez.Device1'].Trusted, true);
  const id = (await admin.ok('POST', '/api/devices', { integration: 'bluetooth', device: d, name: 'Leselampe' })).id;

  await admin.connect();
  assert.ok((await admin.send({ type: 'command', deviceId: id, command: { on: true, brightness: 50 } })).ok);
  assert.ok((await admin.send({ type: 'command', deviceId: id, command: { color: '#ff0000' } })).ok);
  assert.ok((await admin.send({ type: 'command', deviceId: id, command: { kelvin: 2700 } })).ok);
  const w = bz.lamp.writes;
  assert.deepEqual(w.slice(0, 2), ['2:01', '3:7f']);
  assert.equal(w.filter((x) => x.startsWith('5:')).length, 1, 'Farbe als xy'); assert.equal(w.at(-1), '4:7201', '2700 K sind 370 Mired');
  const red = bz.objs[CHAR(5)]['org.bluez.GattCharacteristic1'].Value as Buffer; assert.ok(red.readUInt16LE(0) / 0xffff > 0.6, 'Rot liegt bei x ≈ 0,7');
  // Schon gekoppelte Lampen tauchen in der normalen Suche nicht noch einmal auf
  assert.equal((await admin.ok('POST', '/api/discover', {})).filter((x: any) => x.integration === 'bluetooth').length, 0);
});
