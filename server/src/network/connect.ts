import { execFile } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import QRCode from 'qrcode';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import { lanAddresses } from './mdns.ts';
import { WG_PREFIX, bad, errText, notFound, uid } from '../core/util.ts';

const run = promisify(execFile);
/**
 * Was durch den Tunnel geht:
 * - nido: nur der Nido Server, das übrige Internet des Handys bleibt, wie es ist
 * - lan: das ganze Heimnetz, auch Router, Drucker und NAS
 * - all: alles. Das Handy surft dann über den eigenen Anschluss, auch im fremden WLAN verschlüsselt bis nach Hause.
 */
export type TunnelMode = 'nido' | 'lan' | 'all';
interface Peer { id: string; name: string; userId: string; pub: string; psk: string; n: number; createdAt: number; mode?: TunnelMode }
/** Was der Server über das Heimnetz weiß: Netze, Router und die Leitung nach draußen */
export interface HomeNet { subnets: string[]; gateway: string; iface: string; forwarding: boolean }
interface State { enabled: boolean; host: string; port: number; priv: string; pub: string; peers: Peer[] }

export function wgKeys() {
  const j = generateKeyPairSync('x25519').privateKey.export({ format: 'jwk' });
  const b = (s?: string) => Buffer.from(s || '', 'base64url').toString('base64');
  return { priv: b(j.d), pub: b(j.x) };
}

const ip4 = (a: string) => a.split('.').reduce((n, x) => n * 256 + Number(x), 0);
const ip4s = (n: number) => [24, 16, 8, 0].map((b) => Math.floor(n / 2 ** b) % 256).join('.');
const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/** Heimnetz aus Sicht des Servers. Liest unter Linux die Routing-Tabelle, sonst nur die eigenen Adressen. */
export function homeNet(read = (f: string) => readFileSync(f, 'utf8'), ifaces = networkInterfaces()): HomeNet {
  const subnets: string[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (/^(docker|br-|veth|wg|tailscale|vEthernet|VirtualBox|VMware|lo)/i.test(name)) continue;
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || !PRIVATE.test(a.address) || !a.netmask) continue;
      const bits = a.netmask.split('.').reduce((n, x) => n + (Number(x).toString(2).match(/1/g)?.length || 0), 0);
      const net = `${ip4s(ip4(a.address) - (ip4(a.address) % 2 ** (32 - bits)))}/${bits}`;
      if (bits >= 8 && !subnets.includes(net)) subnets.push(net);
    }
  }
  let gateway = '', iface = '', forwarding = false;
  try {
    // /proc/net/route: Ziel 00000000 ist der Weg nach draußen, Adressen stehen rückwärts in Hex
    const def = read('/proc/net/route').split('\n').slice(1).map((l) => l.trim().split(/\s+/)).find((f) => f[1] === '00000000' && f[2] && f[2] !== '00000000');
    if (def) { iface = def[0]; gateway = (def[2].match(/../g) || []).reverse().map((h) => parseInt(h, 16)).join('.'); }
  } catch {}
  try { forwarding = read('/proc/sys/net/ipv4/ip_forward').trim() === '1'; } catch {}
  return { subnets, gateway, iface, forwarding };
}

/** Teil des Handys: was in den Tunnel geht und wen es nach Namen fragt */
export function peerConfig(o: { priv: string; n: number; serverPub: string; psk: string; endpoint: string; mode: TunnelMode; net: HomeNet }) {
  const allowed = o.mode === 'all' ? ['0.0.0.0/0', '::/0'] : o.mode === 'lan' ? [`${WG_PREFIX}1/32`, ...o.net.subnets] : [`${WG_PREFIX}1/32`];
  // Im Vollmodus fragt das Handy den eigenen Router nach Namen, sonst wüsste das fremde WLAN, welche Seiten es aufruft
  const dns = o.mode === 'all' && o.net.gateway ? `DNS = ${o.net.gateway}\n` : '';
  return `[Interface]\nPrivateKey = ${o.priv}\nAddress = ${WG_PREFIX}${o.n}/32\n${dns}\n[Peer]\nPublicKey = ${o.serverPub}\nPresharedKey = ${o.psk}\nAllowedIPs = ${allowed.join(', ')}\nEndpoint = ${o.endpoint}\nPersistentKeepalive = 25\n`;
}

/** WireGuard-Zugang direkt nach Hause. Server von Nido sind nie beteiligt. */
export class Connect {
  private cfg: Config; private db: Db; private dir: string;
  constructor(cfg: Config, db: Db) { this.cfg = cfg; this.db = db; this.dir = join(cfg.dataDir, 'wireguard'); }
  private get state(): State {
    let s = this.db.get<State | null>('connect', null);
    if (!s) { s = { enabled: false, host: '', port: this.cfg.wgPort, ...wgKeys(), peers: [] }; this.db.set('connect', s); }
    return s;
  }
  async status() {
    const s = this.state, seen = new Map<string, number>(); let active = false;
    if (process.platform === 'linux') try {
      const { stdout } = await run('wg', ['show', 'wg0', 'dump']); active = true;
      for (const l of stdout.trim().split('\n').slice(1)) { const f = l.split('\t'); seen.set(f[0], Number(f[4]) * 1000); }
    } catch {}
    const net = this.net();
    return { enabled: s.enabled, host: s.host, port: s.port, active, supported: process.platform === 'linux', forwarding: process.platform !== 'linux' || net.forwarding, subnets: net.subnets,
      peers: s.peers.map((p) => ({ id: p.id, name: p.name, userId: p.userId, createdAt: p.createdAt, lastSeen: seen.get(p.pub) || 0, mode: p.mode || 'nido' })) };
  }
  async configure(enabled: boolean, host: string, port: number) {
    if (enabled && !/^([a-z0-9-]+\.)+[a-z]{2,}$|^\d{1,3}(\.\d{1,3}){3}$|^\[?[0-9a-f:]+\]?$/i.test(host)) throw bad('Bitte die DynDNS-Adresse deines Routers eintragen, z. B. abc123.myfritz.net');
    this.db.set('connect', { ...this.state, enabled, host, port });
    await this.apply();
  }
  /** Der private Schlüssel des Handys wird genau einmal angezeigt und nirgends gespeichert */
  async addPeer(name: string, userId: string, mode: TunnelMode = 'nido') {
    const s = this.state;
    if (!s.enabled) throw bad('Schalte WireGuard zuerst ein');
    let n = 2; while (s.peers.some((p) => p.n === n)) n++;
    if (n > 250) throw bad('Es sind schon zu viele Geräte gekoppelt');
    const k = wgKeys(), psk = randomBytes(32).toString('base64');
    const net = this.net();
    if (mode !== 'nido' && process.platform === 'linux' && !net.forwarding) throw bad('Dieses Gerät leitet nichts weiter. Ohne Weiterleitung geht nur „Nur Nido“. Auf dem NAS hilft: sysctl net.ipv4.ip_forward=1');
    if (mode === 'lan' && !net.subnets.length) throw bad('Nido findet hier kein Heimnetz. Nimm „Nur Nido“ oder „Alles über Zuhause“.');
    this.db.set('connect', { ...s, peers: [...s.peers, { id: uid(), name, userId, pub: k.pub, psk, n, createdAt: Date.now(), mode }] });
    await this.apply();
    const host = s.host.includes(':') && !s.host.startsWith('[') ? `[${s.host}]` : s.host;
    const conf = peerConfig({ priv: k.priv, n, serverPub: s.pub, psk, endpoint: `${host}:${s.port}`, mode, net });
    return { config: conf, qr: await QRCode.toString(conf, { type: 'svg', margin: 1 }), address: `http://${WG_PREFIX}1:${this.cfg.port}`, mode };
  }
  async removePeer(id: string) {
    const s = this.state;
    if (!s.peers.some((p) => p.id === id)) throw notFound('Gerät nicht gefunden');
    this.db.set('connect', { ...s, peers: s.peers.filter((p) => p.id !== id) });
    await this.apply();
  }
  async removeUser(userId: string) {
    const s = this.state;
    if (!s.peers.some((p) => p.userId === userId)) return;
    this.db.set('connect', { ...s, peers: s.peers.filter((p) => p.userId !== userId) }); await this.apply();
  }
  /** Heimnetz, einmal pro Minute neu gelesen */
  private netCache: { at: number; v: HomeNet } | null = null;
  net(): HomeNet { if (!this.netCache || Date.now() - this.netCache.at > 60000) this.netCache = { at: Date.now(), v: homeNet() }; return this.netCache.v; }
  /**
   * Handys, die mehr als Nido erreichen sollen, brauchen Weiterleitung: was aus dem Tunnel kommt, geht mit der Adresse
   * des Servers ins Heimnetz oder ins Internet. Docker sperrt Weiterleiten sonst, darum die FORWARD-Regeln.
   */
  private forwardRules() {
    const net = this.net(), sub = `${WG_PREFIX}0/24`, wide = this.state.peers.filter((p) => p.mode && p.mode !== 'nido');
    if (!wide.length || !net.iface || !/^[\w.-]+$/.test(net.iface)) return '';
    // Jedes Handy darf nur so weit, wie es eingerichtet ist. Ändert jemand den Tunnel am Handy, kommt er trotzdem nicht weiter.
    const allow = wide.flatMap((p) => (p.mode === 'all' ? [`-I FORWARD -i %i -s ${WG_PREFIX}${p.n}/32 -j ACCEPT`] : net.subnets.map((d) => `-I FORWARD -i %i -s ${WG_PREFIX}${p.n}/32 -d ${d} -j ACCEPT`)));
    const up = [...allow, `-I FORWARD -o %i -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT`, `-t nat -A POSTROUTING -s ${sub} -o ${net.iface} -j MASQUERADE`];
    const down = up.map((r) => r.replace('-I FORWARD', '-D FORWARD').replace('-A POSTROUTING', '-D POSTROUTING'));
    return up.map((r) => `PostUp = iptables ${r}\n`).join('') + down.map((r) => `PostDown = iptables ${r}\n`).join('');
  }
  serverConfig() {
    const s = this.state;
    return `# Von Nido erzeugt, Änderungen gehen verloren\n[Interface]\nAddress = ${WG_PREFIX}1/24\nListenPort = ${s.port}\nPrivateKey = ${s.priv}\n` +
      this.forwardRules() + s.peers.map((p) => `\n[Peer]\nPublicKey = ${p.pub}\nPresharedKey = ${p.psk}\nAllowedIPs = ${WG_PREFIX}${p.n}/32\n`).join('');
  }
  async apply() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const f = join(this.dir, 'wg0.conf');
    writeFileSync(f, this.serverConfig(), { mode: 0o600 });
    if (process.platform !== 'linux') return;
    await run('wg-quick', ['down', f]).catch(() => {});
    if (this.state.enabled) await run('wg-quick', ['up', f]).catch((e) => { console.error('Nido Connect:', errText(e)); throw bad('WireGuard ließ sich nicht starten. Der Container braucht dafür die Rechte aus der docker-compose.yml (NET_ADMIN).'); });
  }
  /** Adresse im Tunnel, leer wenn er aus ist */
  get address() { return this.state.enabled ? `${WG_PREFIX}1` : ''; }
  async start() { if (this.state.enabled) await this.apply().catch(() => {}); }
  async stop() { if (process.platform === 'linux' && this.state.enabled) await run('wg-quick', ['down', join(this.dir, 'wg0.conf')]).catch(() => {}); }

  /** Was gibt der Internetanschluss her? Fragt nur den eigenen Router, keine fremden Server. */
  async check() {
    const ipv6 = Object.values(networkInterfaces()).flat().some((a) => a?.family === 'IPv6' && !a.internal && /^[23]/.test(a.address));
    const r = await findRouter().catch(() => null);
    if (!r) return { router: false, ipv6, publicIp: '', kind: 'unknown' as const, text: 'Dein Router verrät seine Adresse nicht (UPnP ist aus). Richte die Portfreigabe von Hand ein.' };
    const ip = await r.externalIp().catch(() => '');
    const cg = !ip || ip === '0.0.0.0' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|192\.0\.0\.)/.test(ip);
    return { router: true, ipv6, publicIp: cg ? '' : ip, kind: cg ? ('cgnat' as const) : ('ok' as const),
      text: cg ? (ipv6 ? 'Keine eigene IPv4-Adresse (DS-Lite/CGNAT). WireGuard läuft über IPv6, das können die meisten Mobilfunknetze.' : 'Keine eigene IPv4-Adresse und kein IPv6. Nutze das VPN deines Routers oder frag deinen Anbieter nach einer öffentlichen Adresse.')
        : 'Dein Anschluss hat eine eigene Adresse, WireGuard funktioniert.' };
  }
  async openPort() {
    const r = await findRouter().catch(() => null);
    if (!r) throw bad('Der Router erlaubt keine automatische Freigabe. Bitte von Hand einrichten.');
    const ip = lanAddresses().find((a) => a.split('.').slice(0, 3).join('.') === r.ip.split('.').slice(0, 3).join('.')) || lanAddresses()[0];
    await r.map(this.state.port, ip).catch(() => { throw bad('Der Router hat die Freigabe abgelehnt. Bitte von Hand einrichten.'); });
  }
}

export async function findRouter() {
  const loc = await new Promise<{ url: string; ip: string }>((ok, fail) => {
    const s = createSocket({ type: 'udp4', reuseAddr: true }), done = setTimeout(() => { s.close(); fail(new Error('kein Router')); }, 3000);
    s.on('error', (e) => { clearTimeout(done); fail(e); });
    s.on('message', (m, from) => {
      const url = /^location:\s*(\S+)/im.exec(m.toString())?.[1];
      // Nur dem Gerät glauben, das geantwortet hat
      if (!url || !/InternetGatewayDevice/i.test(m.toString()) || new URL(url).hostname !== from.address) return;
      clearTimeout(done); s.close(); ok({ url, ip: from.address });
    });
    s.bind(0, () => { for (const v of [1, 2]) s.send(`M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: urn:schemas-upnp-org:device:InternetGatewayDevice:${v}\r\n\r\n`, 1900, '239.255.255.250'); });
  });
  const xml = await (await fetch(loc.url, { signal: AbortSignal.timeout(4000) })).text();
  const svc = [...xml.matchAll(/<service>([\s\S]*?)<\/service>/g)].map((x) => x[1]).find((x) => /WAN(IP|PPP)Connection/.test(x));
  if (!svc) throw new Error('kein WAN-Dienst');
  const type = /<serviceType>(.*?)</.exec(svc)![1], ctl = new URL(/<controlURL>(.*?)</.exec(svc)![1], loc.url);
  if (ctl.hostname !== loc.ip) throw new Error('unerwartete Adresse');
  const soap = async (action: string, args = '') => {
    const r = await fetch(ctl, { method: 'POST', signal: AbortSignal.timeout(5000), headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${type}#${action}"` },
      body: `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${type}">${args}</u:${action}></s:Body></s:Envelope>` });
    if (!r.ok) throw new Error(`Router: ${r.status}`);
    return r.text();
  };
  return {
    ip: loc.ip,
    externalIp: async () => /<NewExternalIPAddress>(.*?)</.exec(await soap('GetExternalIPAddress'))?.[1] || '',
    unmap: (port: number, proto: 'UDP' | 'TCP' = 'UDP') => soap('DeletePortMapping', `<NewRemoteHost></NewRemoteHost><NewExternalPort>${port}</NewExternalPort><NewProtocol>${proto}</NewProtocol>`),
    map: (port: number, client: string, proto: 'UDP' | 'TCP' = 'UDP', inner = port) => soap('AddPortMapping', `<NewRemoteHost></NewRemoteHost><NewExternalPort>${port}</NewExternalPort><NewProtocol>${proto}</NewProtocol><NewInternalPort>${inner}</NewInternalPort><NewInternalClient>${client}</NewInternalClient><NewEnabled>1</NewEnabled><NewPortMappingDescription>Nido Connect</NewPortMappingDescription><NewLeaseDuration>0</NewLeaseDuration>`)
  };
}
