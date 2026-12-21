import mdns from 'multicast-dns';
import { networkInterfaces } from 'node:os';
import { isTailnetIp } from '../core/util.ts';

export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    if (/^(docker|br-|veth|wg|vEthernet|VirtualBox|VMware)/i.test(name)) continue;
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.') && !isTailnetIp(a.address)) out.push(a.address);
  }
  return out;
}
/** Macht den Server unter seinem Namen (nido.local) und als Dienst _nido._tcp im Heimnetz auffindbar */
export function announce(port: number, host: string, homeName: () => string, id = '') {
  const me = `${host}.local`;
  let m: ReturnType<typeof mdns>;
  try { m = mdns({ reuseAddr: true }); } catch { return () => {}; }
  m.on('error', (e: Error) => console.warn(`${me} nicht verfügbar:`, e.message));
  m.on('query', (q) => {
    for (const x of q.questions) {
      const n = x.name.toLowerCase();
      const a = lanAddresses().map((data) => ({ name: me, type: 'A' as const, ttl: 120, data }));
      if (n === me && (x.type === 'A' || x.type === 'ANY')) m.respond({ answers: a });
      if (n === '_nido._tcp.local' && (x.type === 'PTR' || x.type === 'ANY')) {
        const inst = `${host === 'nido' ? 'Nido Server' : host}._nido._tcp.local`;
        m.respond({ answers: [{ name: '_nido._tcp.local', type: 'PTR', ttl: 120, data: inst }],
          additionals: [{ name: inst, type: 'SRV', ttl: 120, data: { port, target: me } }, { name: inst, type: 'TXT', ttl: 120, data: [`home=${homeName()}`, ...(id ? [`id=${id}`] : [])] }, ...a] });
      }
    }
  });
  return () => m.destroy();
}

export interface Found { id: string; name: string; home: string; address: string; at: number }
/** Sucht andere Nido-Geräte im Heimnetz. Sie melden sich mit ihrer Kennung, so zählt ein Gerät mit zwei Adressen nur einmal. */
export function browse(onFound: (f: Found) => void, every = 60000) {
  let m: ReturnType<typeof mdns>;
  try { m = mdns({ reuseAddr: true }); } catch { return () => {}; }
  m.on('error', () => {});
  m.on('response', (r) => {
    const all = [...r.answers, ...(r.additionals || [])];
    for (const p of all.filter((a) => a.type === 'PTR' && a.name.toLowerCase() === '_nido._tcp.local')) {
      const inst = String(p.data), srv = all.find((a) => a.type === 'SRV' && a.name === inst)?.data as { port: number; target: string } | undefined, txt = all.find((a) => a.type === 'TXT' && a.name === inst)?.data;
      if (!srv) continue;
      const kv: Record<string, string> = Object.fromEntries((Array.isArray(txt) ? txt : []).map((b: unknown) => String(b).split(/=(.*)/s).slice(0, 2)));
      const ip = all.find((a) => a.type === 'A' && a.name === srv.target)?.data;
      if (!kv.id || typeof ip !== 'string') continue;
      onFound({ id: kv.id, name: inst.replace(/\._nido\._tcp\.local$/i, ''), home: kv.home || '', address: `http://${ip}:${srv.port}`, at: Date.now() });
    }
  });
  const ask = () => m.query({ questions: [{ name: '_nido._tcp.local', type: 'PTR' }] });
  ask(); const t = setInterval(ask, every); t.unref();
  return () => { clearInterval(t); m.destroy(); };
}
