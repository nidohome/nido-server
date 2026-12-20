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
export function announce(port: number, host: string, homeName: () => string) {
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
          additionals: [{ name: inst, type: 'SRV', ttl: 120, data: { port, target: me } }, { name: inst, type: 'TXT', ttl: 120, data: [`home=${homeName()}`] }, ...a] });
      }
    }
  });
  return () => m.destroy();
}
