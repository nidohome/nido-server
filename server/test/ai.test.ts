import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, test } from 'node:test';
import { build, machine } from '../src/ai/engine.ts';
import { App, server, setup } from './helpers.ts';

// Nachgebautes Modell: antwortet wie llama-server, mit festen Werkzeug-Aufrufen je nach Frage
let llm: Server, calls = 0;
const reply = (body: any) => {
  const msgs = body.messages, last = msgs.at(-1), sys = msgs[0].content as string, user = msgs.find((m: any) => m.role === 'user').content as string;
  const id = (name: string) => new RegExp(`^(\\S+) \\| ${name} \\|`, 'm').exec(sys)?.[1];
  const tool = (name: string, args: object) => ({ choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
  const say = (content: string) => ({ choices: [{ message: { content } }] });
  if (last.role === 'tool') return say(last.content.startsWith('Error') ? `Ging nicht: ${last.content}` : 'Erledigt.');
  if (/Haustür auf/.test(user)) return tool('control_device', { device_id: id('Haustür'), lock: 'unlock' });
  if (/Sonnenuntergang/.test(user)) return tool('propose_automation', { name: 'Abendlicht', triggers: [{ type: 'sun', event: 'sunset' }], actions: [{ type: 'device', deviceId: id('Stehlampe'), command: { on: true } }] });
  if (/Stehlampe/.test(user)) return tool('control_device', { device_id: id('Stehlampe'), on: true, brightness: 30 });
  if (/Quatsch/.test(user)) return tool('propose_automation', { name: 'Kaputt', triggers: [{ type: 'mond' }], actions: [] });
  return say('<think>hm</think>Hallo!');
};
let s: Awaited<ReturnType<typeof server>>, rechner: Awaited<ReturnType<typeof server>>, admin: App, admin2: App;
before(async () => {
  llm = createServer(async (q, r) => {
    if (q.url === '/health') { r.end('{"status":"ok"}'); return; }
    const parts: Buffer[] = []; for await (const c of q) parts.push(c as Buffer);
    calls++; r.setHeader('Content-Type', 'application/json'); r.end(JSON.stringify(reply(JSON.parse(Buffer.concat(parts).toString()))));
  });
  await new Promise<void>((ok) => llm.listen(0, '127.0.0.1', ok));
  process.env.NIDO_AI_URL = `http://127.0.0.1:${(llm.address() as any).port}`;
  s = await server(); admin = await setup(s.base);
  rechner = await server(); admin2 = await setup(rechner.base);
  await admin.ok('PATCH', '/api/plugins/demo', { enabled: true });
  const found = await admin.ok('POST', '/api/discover', {});
  for (const k of ['stehlampe', 'haustuer']) await admin.ok('POST', '/api/devices', { integration: 'demo', device: found.find((d: any) => d.key === k) });
});
after(async () => { delete process.env.NIDO_AI_URL; await s.clean(); await rechner.clean(); llm.close(); });

test('Passendes Rechenprogramm und Modellvorschlag', () => {
  assert.ok(build('darwin', 'arm64')!.test('llama-b13565-bin-macos-arm64.tar.gz'));
  assert.ok(build('linux', 'arm64')!.test('llama-b13565-bin-ubuntu-arm64.tar.gz'));
  assert.ok(!build('linux', 'x64')!.test('llama-b13565-bin-ubuntu-vulkan-x64.tar.gz'));
  assert.equal(build('linux', 'ia32'), null);
  assert.ok(machine().ram > 0);
});

test('Ohne Einrichtung sagt Nido, wo es geht', async () => {
  const r = await admin.req('POST', '/api/ai/ask', { text: 'Hallo' });
  assert.equal(r.status, 400); assert.match((r.data as any).error, /Verwaltung/);
  assert.equal((await new App(s.base).ok('GET', '/api/info')).ai, false);
});

test('Befehle fürs Zuhause: schaltet, Türen öffnen nie, Abläufe nur als Vorschlag', async () => {
  await admin.ok('POST', '/api/ai/engine', { model: 'qwen3-1.7b' });
  for (let i = 0; i < 50 && (await admin.ok('GET', '/api/ai')).engine.state !== 'ready'; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await new App(s.base).ok('GET', '/api/info')).ai, true);
  const a = await admin.ok('POST', '/api/ai/ask', { text: 'Mach die Stehlampe gemütlich an' });
  assert.deepEqual(a.done, ['Stehlampe']); assert.equal(a.text, 'Erledigt.');
  const lamp = (await admin.ok('GET', '/api/snapshot')).devices.find((d: any) => d.name === 'Stehlampe');
  assert.equal(lamp.state.on, true); assert.equal(lamp.state.brightness, 30);
  const door = await admin.ok('POST', '/api/ai/ask', { text: 'Mach die Haustür auf' });
  assert.deepEqual(door.done, []); assert.match(door.text, /Türen öffne ich/);
  assert.equal((await admin.ok('GET', '/api/snapshot')).devices.find((d: any) => d.name === 'Haustür').state.locked, true);
  const before = (await admin.ok('GET', '/api/snapshot')).automations.length;
  const r = await admin.ok('POST', '/api/ai/ask', { text: 'Bei Sonnenuntergang Stehlampe an' });
  assert.ok(r.draft, JSON.stringify(r)); assert.equal(r.draft.name, 'Abendlicht'); assert.equal(r.draft.triggers[0].event, 'sunset');
  assert.equal((await admin.ok('GET', '/api/snapshot')).automations.length, before, 'Erst nach Bestätigung gespeichert');
  const bad = await admin.ok('POST', '/api/ai/ask', { text: 'Quatsch-Ablauf' });
  assert.equal(bad.draft, undefined); assert.match(bad.text, /Ging nicht/);
  assert.equal((await admin.ok('POST', '/api/ai/ask', { text: 'Hi' })).text, 'Hallo!', 'Gedanken des Modells werden entfernt');
});

test('Ein anderes Gerät im Zuhause rechnet, nur gekoppelt', async () => {
  await admin2.ok('POST', '/api/ai/engine', { model: 'qwen3-4b' });
  for (let i = 0; i < 50 && (await admin2.ok('GET', '/api/ai')).engine.state !== 'ready'; i++) await new Promise((r) => setTimeout(r, 50));
  // Ohne Kopplung kommt niemand an das Modell
  assert.equal((await fetch(`${rechner.base}/api/ai/complete`, { method: 'POST', headers: { 'X-Nido': '1', 'Content-Type': 'application/json' }, body: '{"messages":[]}' })).status, 401);
  const { code } = await admin2.ok('POST', '/api/fleet/code', {});
  const peer = await admin.ok('POST', '/api/fleet/pair', { address: rechner.base, code });
  await admin.ok('DELETE', '/api/ai/engine');
  const list = await admin.ok('GET', '/api/ai');
  const dev = list.devices.find((d: any) => d.id === peer.id);
  assert.equal(dev.engine.state, 'ready'); assert.equal(dev.engine.model, 'qwen3-4b');
  await admin.ok('PATCH', '/api/ai', { target: peer.id });
  const n = calls, a = await admin.ok('POST', '/api/ai/ask', { text: 'Stehlampe an' });
  assert.deepEqual(a.done, ['Stehlampe']); assert.ok(calls > n);
  assert.equal((await admin.req('PATCH', '/api/ai', { target: 'gibts-nicht' })).status, 404);
});
