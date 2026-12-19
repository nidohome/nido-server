// Läuft als eigener Prozess je Plugin. Stürzt es ab, merkt der Server das und startet es neu.
// Node sperrt hier per --permission: Dateien außerhalb des Plugin-Ordners, Schreiben, weitere Programme.
import { pathToFileURL } from 'node:url';

const send = (m) => { if (process.connected) process.send(m); };
const devices = [];
const config = {};
const fails = new Map();
let plugin = null;
let pollTimer = null;

const ctx = {
  config, devices,
  log: (...a) => send({ t: 'log', text: a.map(String).join(' ').slice(0, 500) }),
  /** Zustand melden. patch = geänderte Felder, online = erreichbar? */
  report: (id, patch = {}, online = true, error) => send({ t: 'state', id, patch, online, error }),
  /** Gerät hat eine neue Adresse im Heimnetz bekommen */
  setAddress: (id, patch) => { const d = devices.find((x) => x.id === id); if (d) d.address = { ...d.address, ...patch }; send({ t: 'address', id, patch }); },
  setConfig: (patch) => { Object.assign(config, patch); send({ t: 'config', patch }); }
};

async function poll() {
  if (plugin?.poll) {
    await Promise.all([...devices].map(async (d) => {
      try {
        const state = await plugin.poll(ctx, d);
        fails.delete(d.id);
        if (state) ctx.report(d.id, state, true);
      } catch (e) {
        const n = (fails.get(d.id) || 0) + 1;
        fails.set(d.id, n);
        // Ein verlorenes Funkpaket ist noch kein Ausfall
        if (n >= 2) ctx.report(d.id, {}, false, e?.message || String(e));
      }
    }));
  }
  pollTimer = setTimeout(poll, (plugin?.pollSec || 10) * 1000);
}

async function answer(id, fn) {
  try { send({ t: 'result', id, ok: true, value: await fn() }); }
  catch (e) { send({ t: 'result', id, ok: false, error: e?.message || String(e) }); }
}

process.on('message', async (m) => {
  if (m.t === 'start') {
    Object.assign(config, m.config);
    devices.push(...m.devices);
    try {
      plugin = (await import(pathToFileURL(m.main).href)).default;
      await plugin.start?.(ctx);
      send({ t: 'ready' });
      poll();
    } catch (e) { send({ t: 'fatal', error: e?.message || String(e) }); setTimeout(() => process.exit(1), 50); }
  } else if (m.t === 'devices') {
    devices.splice(0, devices.length, ...m.devices);
    plugin?.devicesChanged?.(ctx);
  } else if (m.t === 'command') {
    answer(m.id, async () => {
      const r = await plugin.command(ctx, m.device, m.command);
      fails.delete(m.device.id);
      return r;
    });
  } else if (m.t === 'discover') answer(m.id, async () => (plugin.discover ? plugin.discover(ctx) : []));
  else if (m.t === 'action') answer(m.id, async () => {
    const f = plugin.actions && Object.hasOwn(plugin.actions, m.name) ? plugin.actions[m.name] : null;
    if (!f) throw new Error('Diese Aktion gibt es nicht');
    return f(ctx, m.args || {});
  });
  else if (m.t === 'stop') { clearTimeout(pollTimer); try { await plugin?.stop?.(ctx); } catch {} process.exit(0); }
});
process.on('disconnect', () => process.exit(0));
