import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Connect, homeNet, peerConfig, wgKeys } from '../src/network/connect.ts';
import { App, fakeWireguard, server, setup } from './helpers.ts';

let s: Awaited<ReturnType<typeof server>>, admin: App;
const wireguard = fakeWireguard();
before(async () => { s = await server(); admin = await setup(s.base); });
after(async () => { await s.clean(); wireguard(); });

const ROUTE = 'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\nwg0\t0056000A\t00000000\t0001\t0\t0\t0\t00FFFFFF\neth0\t00000000\t01B2A8C0\t0003\t0\t0\t0\t00000000\neth0\t00B2A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\n';
const IFACES = { eth0: [{ address: '192.168.178.20', netmask: '255.255.255.0', family: 'IPv4', internal: false, mac: '', cidr: null }], docker0: [{ address: '172.17.0.1', netmask: '255.255.0.0', family: 'IPv4', internal: false, mac: '', cidr: null }] } as never;

test('Heimnetz erkennen: Netz, Router und Leitung nach draußen', () => {
  const net = homeNet((f) => (f.endsWith('route') ? ROUTE : '1\n'), IFACES);
  assert.deepEqual(net, { subnets: ['192.168.178.0/24'], gateway: '192.168.178.1', iface: 'eth0', forwarding: true });
  assert.equal(homeNet(() => { throw new Error('kein Linux'); }, IFACES).forwarding, false);
});

test('Tunnel fürs Handy: nur Nido, Heimnetz oder alles mit eigenem DNS', () => {
  const net = { subnets: ['192.168.178.0/24'], gateway: '192.168.178.1', iface: 'eth0', forwarding: true }, k = wgKeys();
  const base = { priv: k.priv, n: 2, serverPub: k.pub, psk: 'x', endpoint: 'abc.myfritz.net:51820', net };
  assert.match(peerConfig({ ...base, mode: 'nido' }), /AllowedIPs = 10\.86\.0\.1\/32\n/);
  assert.doesNotMatch(peerConfig({ ...base, mode: 'nido' }), /DNS/);
  assert.match(peerConfig({ ...base, mode: 'lan' }), /AllowedIPs = 10\.86\.0\.1\/32, 192\.168\.178\.0\/24\n/);
  const all = peerConfig({ ...base, mode: 'all' });
  assert.match(all, /AllowedIPs = 0\.0\.0\.0\/0, ::\/0\n/, 'Auch IPv6 in den Tunnel, sonst rutscht es daran vorbei');
  assert.match(all, /DNS = 192\.168\.178\.1\n/, 'Namen fragt das Handy beim eigenen Router');
});

test('Handy mit „Alles über Zuhause“ koppeln, Modus steht in der Liste', async () => {
  // Ob der Rechner weiterleitet, auf dem der Test läuft, soll keine Rolle spielen
  (s.connect as any).netCache = { at: Date.now(), v: { subnets: ['192.168.178.0/24'], gateway: '192.168.178.1', iface: 'eth0', forwarding: true } };
  await admin.ok('PATCH', '/api/connect', { enabled: true, host: 'abc.myfritz.net' });
  assert.equal((await admin.req('POST', '/api/connect/peers', { name: 'Handy', mode: 'irgendwas' })).status, 400);
  const p = await admin.ok('POST', '/api/connect/peers', { name: 'Handy', mode: 'all' });
  assert.match(p.config, /AllowedIPs = 0\.0\.0\.0\/0, ::\/0/); assert.equal(p.mode, 'all');
  const st = await admin.ok('GET', '/api/connect');
  assert.equal(st.peers[0].mode, 'all'); assert.equal(typeof st.forwarding, 'boolean'); assert.ok(Array.isArray(st.subnets));
});

test('Server: Weiterleitung nur so weit, wie jedes Handy darf', () => {
  const kv = new Map<string, unknown>(), db = { get: (k: string, d: unknown) => (kv.has(k) ? kv.get(k) : d), set: (k: string, v: unknown) => void kv.set(k, v) };
  const c = new Connect({ dataDir: '/tmp/gibts-nicht', wgPort: 51820 } as never, db as never);
  (c as any).netCache = { at: Date.now(), v: { subnets: ['192.168.178.0/24'], gateway: '192.168.178.1', iface: 'eth0', forwarding: true } };
  const k = wgKeys(), peer = (n: number, mode: string) => ({ id: `p${n}`, name: 'x', userId: 'u', pub: k.pub, psk: 'x', n, createdAt: 0, mode });
  db.set('connect', { enabled: true, host: 'a.b', port: 51820, ...wgKeys(), peers: [peer(2, 'nido')] });
  assert.doesNotMatch(c.serverConfig(), /PostUp/, 'Nur Nido: keine Weiterleitung');
  db.set('connect', { enabled: true, host: 'a.b', port: 51820, ...wgKeys(), peers: [peer(2, 'nido'), peer(3, 'lan'), peer(4, 'all')] });
  const conf = c.serverConfig();
  assert.match(conf, /PostUp = iptables -I FORWARD -i %i -s 10\.86\.0\.3\/32 -d 192\.168\.178\.0\/24 -j ACCEPT/);
  assert.match(conf, /PostUp = iptables -I FORWARD -i %i -s 10\.86\.0\.4\/32 -j ACCEPT/);
  assert.doesNotMatch(conf, /10\.86\.0\.2\/32 -j ACCEPT|-s 10\.86\.0\.2\/32 -d/, 'Das Nur-Nido-Handy darf nicht weiter, auch wenn es seinen Tunnel ändert');
  assert.match(conf, /PostUp = iptables -t nat -A POSTROUTING -s 10\.86\.0\.0\/24 -o eth0 -j MASQUERADE/);
  assert.match(conf, /PostDown = iptables -t nat -D POSTROUTING/);
});
