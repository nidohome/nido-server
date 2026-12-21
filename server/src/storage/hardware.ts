import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { DiskInfo, Hardware, PoolInfo, PoolLevel } from '@nido/shared';

/**
 * Liest aus, was in einem Linux-Gerät steckt: Platten, Schächte und Speicherverbünde (RAID, SHR, ZFS, Btrfs).
 * Alles kommt aus /sys und /proc. Das sieht auch ein Docker-Container ohne Sonderrechte, weil beides vom Kernel des NAS stammt.
 * `Sys` ist die einzige Verbindung zur Außenwelt. So laufen Tests und das Beispiel-NAS durch genau denselben Code.
 */
export interface Sys {
  read(p: string): string | null;
  list(p: string): string[];
  /** Wohin ein Eintrag in /sys wirklich zeigt, zum Beispiel ob eine Platte am USB hängt */
  link(p: string): string;
  /** Ein Programm wie `zpool`. Fehlt es, kommt null. */
  run(cmd: string, args: string[]): string | null;
}
export function realSys(root = '/'): Sys {
  return {
    read: (p) => { try { return readFileSync(join(root, p), 'utf8').trim(); } catch { return null; } },
    list: (p) => { try { return readdirSync(join(root, p)); } catch { return []; } },
    link: (p) => { try { return realpathSync(join(root, p)); } catch { return ''; } },
    run: (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } }
  };
}
/** Ein Gerät aus festen Dateien, für Tests und Beispiele */
export function fakeSys(files: Record<string, string>, links: Record<string, string> = {}, run: Record<string, string> = {}): Sys {
  const keys = Object.keys(files);
  return {
    read: (p) => (p in files ? files[p].trim() : null),
    list: (p) => [...new Set(keys.filter((k) => k.startsWith(`${p}/`)).map((k) => k.slice(p.length + 1).split('/')[0]))],
    link: (p) => links[p] || p,
    run: (cmd, args) => run[[cmd, ...args].join(' ')] ?? null
  };
}

// ---- Modelle und Schächte ----
/** Bekannte NAS. Wert: Schächte, M.2-Steckplätze. Synology verrät die Schächte nicht im Namen (DS923+ hat 4), darum die Liste. */
const SYNO: Record<string, [number, number]> = {
  DS118: [1, 0], DS124: [1, 0], DS216: [2, 0], 'DS216+': [2, 0], 'DS216+II': [2, 0], DS216j: [2, 0], DS216play: [2, 0], 'DS716+': [2, 0], 'DS716+II': [2, 0], DS218: [2, 0], 'DS218+': [2, 0], DS218j: [2, 0], DS218play: [2, 0], 'DS718+': [2, 0],
  'DS220+': [2, 0], DS220j: [2, 0], DS223: [2, 0], DS223j: [2, 0], 'DS224+': [2, 0], 'DS225+': [2, 0], DS416: [4, 0], DS416j: [4, 0], DS416play: [4, 0], 'DS916+': [4, 0], DS418: [4, 0], DS418j: [4, 0], DS418play: [4, 0], 'DS918+': [4, 2],
  'DS420+': [4, 0], DS420j: [4, 0], 'DS920+': [4, 2], DS423: [4, 0], 'DS423+': [4, 2], 'DS923+': [4, 2], 'DS425+': [4, 2], 'DS925+': [4, 2], 'DS1019+': [5, 2], 'DS1517+': [5, 0], 'DS1520+': [5, 2], 'DS1522+': [5, 2], 'DS1525+': [5, 2],
  'DS1618+': [6, 0], 'DS1621+': [6, 2], 'DS1621xs+': [6, 0], 'DS1817+': [8, 0], 'DS1819+': [8, 0], 'DS1821+': [8, 2], 'DS1823xs+': [8, 2], 'DS2419+': [12, 0], 'DS2422+': [12, 0], DS3617xs: [12, 0], 'DS3622xs+': [12, 0]
};
/** Schächte aus dem Modellnamen. Bei QNAP, UGREEN, Asustor und TerraMaster steckt die Zahl im Namen. */
export function baysOf(model: string): [number, number] | null {
  const m = model.trim().replace(/\s+/g, ' '), up = m.toUpperCase();
  const s = SYNO[m] || Object.entries(SYNO).find(([k]) => k.toUpperCase() === up)?.[1];
  if (s) return s;
  let x: RegExpExecArray | null;
  if ((x = /^(?:TS|TVS|TBS)-?H?(\d+?)\d{2}(?!\d)/i.exec(m))) return [Number(x[1]), 0];
  if ((x = /^DXP(\d)\d{3}/i.exec(m))) return [Number(x[1]), 2];
  if ((x = /^DXP(\d)80T/i.exec(m))) return [0, Number(x[1])];
  if ((x = /^AS\d{2}(\d{2})[A-Z]*$/i.exec(m))) return [Number(x[1]), 0];
  if ((x = /^[FTUD](\d+)-\d{3}/i.exec(m))) return [Number(x[1]), 0];
  return null;
}
const VENDORS: Array<[RegExp, string]> = [[/synology/i, 'Synology'], [/qnap/i, 'QNAP'], [/ugreen/i, 'UGREEN'], [/asustor/i, 'Asustor'], [/terra-?master/i, 'TerraMaster'], [/raspberry/i, 'Raspberry Pi']];
const JUNK = /^(to be filled.*|default string|system product name|system manufacturer|not applicable|none|o\.e\.m\.?|)$/i;
function identity(sys: Sys) {
  const syno = sys.read('proc/sys/kernel/syno_hw_version');
  if (syno) return { vendor: 'Synology', model: syno };
  const pi = sys.read('proc/device-tree/model')?.replace(/\0/g, '');
  if (pi) return { vendor: VENDORS.find(([r]) => r.test(pi))?.[1] || '', model: pi };
  const v = [sys.read('sys/class/dmi/id/sys_vendor'), sys.read('sys/class/dmi/id/board_vendor')].find((x) => x && !JUNK.test(x)) || '';
  const model = [sys.read('sys/class/dmi/id/product_name'), sys.read('sys/class/dmi/id/board_name')].find((x) => x && !JUNK.test(x)) || '';
  return { vendor: VENDORS.find(([r]) => r.test(v))?.[1] || v.replace(/,? (inc|corp|corporation|co\.?,? ltd|ltd|gmbh)\.?$/i, ''), model };
}

// ---- Platten ----
/** sda3 → sda, nvme0n1p2 → nvme0n1, sata1p3 → sata1, mmcblk0p1 → mmcblk0 */
export const diskOf = (part: string) => part.replace(/^(nvme\d+n\d+|mmcblk\d+)p\d+$/, '$1').replace(/^(sata\d+|sas\d+)p\d+$/, '$1').replace(/^((?:sd|vd|hd|xvd)[a-z]+)\d+$/, '$1');
const SKIP = /^(loop|ram|zram|md|dm-|sr|fd|nbd|mtdblock|synoboot|zd)/;
function readDisks(sys: Sys) {
  const out: Array<DiskInfo & { port?: number }> = [];
  for (const id of sys.list('sys/block')) {
    if (SKIP.test(id)) continue;
    const at = `sys/block/${id}`, size = Number(sys.read(`${at}/size`) || 0) * 512;
    if (!size || /^mmcblk\d+boot/.test(id)) continue;
    const real = sys.link(at), usb = /\/usb\d*\//.test(real), nvme = id.startsWith('nvme');
    const model = [sys.read(`${at}/device/model`), sys.read(`${at}/device/vendor`)].find((x) => x && !/^ata$/i.test(x))?.replace(/\s+/g, ' ') || (id.startsWith('mmcblk') ? 'Speicherkarte' : 'Platte');
    const kind: DiskInfo['kind'] = usb ? 'usb' : nvme ? 'nvme' : sys.read(`${at}/queue/rotational`) === '1' ? 'hdd' : 'ssd';
    const hw = [...sys.list(`${at}/device/hwmon`).map((h) => `${at}/device/hwmon/${h}`), ...sys.list(`${at}/device`).filter((h) => /^hwmon\d+$/.test(h)).map((h) => `${at}/device/${h}`)];
    const milli = hw.map((h) => Number(sys.read(`${h}/temp1_input`))).find((t) => t > 0);
    out.push({ id, model, size, kind, slot: '', ...(milli ? { temp: Math.round(milli / 1000) } : {}), role: sys.read(`${at}/device/state`) === 'offline' ? 'failed' : 'other', ...portOf(id, real) });
  }
  return out;
}
/** Synology nennt Platten nach dem Schacht (sata1). Sonst verrät der ATA-Anschluss die Reihenfolge. */
const portOf = (id: string, real: string): { port?: number } => { const s = /^sata(\d+)$/.exec(id) || /\/ata(\d+)\//.exec(real); return s ? { port: Number(s[1]) } : {}; };
function placeDisks(disks: Array<DiskInfo & { port?: number }>, bays: number, known: boolean) {
  const inside = disks.filter((d) => d.kind === 'hdd' || d.kind === 'ssd').sort((a, b) => (a.port ?? 999) - (b.port ?? 999) || a.id.localeCompare(b.id, 'en', { numeric: true }));
  const ports = inside.map((d) => d.port), direct = known && ports.every((p) => p !== undefined && p >= 1 && p <= bays) && new Set(ports).size === ports.length;
  inside.forEach((d, i) => { d.bay = direct ? d.port! : i + 1; d.slot = `Schacht ${d.bay}`; });
  disks.filter((d) => d.kind === 'nvme').sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })).forEach((d, i) => { d.slot = `M.2 ${i + 1}`; });
  for (const d of disks) { if (d.kind === 'usb') d.slot = 'USB'; delete d.port; }
}

// ---- Verbünde ----
const TOLERATES: Record<PoolLevel, (n: number) => number> = { raid0: () => 0, linear: () => 0, single: () => 0, raid1: (n) => Math.max(0, n - 1), mirror: (n) => Math.max(0, n - 1), raid10: () => 1, raid5: () => 1, raidz1: () => 1, shr1: () => 1, raid6: () => 2, raidz2: () => 2, shr2: () => 2, raidz3: () => 3 };
const WORST: PoolInfo['state'][] = ['ok', 'checking', 'rebuilding', 'degraded', 'failed'];
const worst = (a: PoolInfo['state'], b: PoolInfo['state']) => (WORST.indexOf(a) >= WORST.indexOf(b) ? a : b);
interface Md extends PoolInfo { system: boolean; spares: string[]; failed: string[] }
/** /proc/mdstat: das Linux-RAID, das Synology, QNAP, UGREEN, Asustor, TerraMaster und viele Homeserver nutzen */
export function parseMdstat(text: string): Md[] {
  const out: Md[] = [], lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const h = /^(md\d+)\s*:\s*(active|inactive)(?:\s*\((?:auto-)?read-only\))?\s*(?:(raid\d+|linear)\s+)?(.*)$/.exec(lines[i]);
    if (!h) continue;
    const [, id, act, lvl, rest] = h, members = [...rest.matchAll(/(\S+?)\[(\d+)\](\((\w)\))?/g)].map((m) => ({ part: m[1], flag: m[4] || '' }));
    let body = ''; for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]); j++) body += `${lines[j]}\n`;
    const blocks = Number(/(\d+) blocks/.exec(body)?.[1] || 0), nm = /\[(\d+)\/(\d+)\]/.exec(body), want = nm ? Number(nm[1]) : members.length, have = nm ? Number(nm[2]) : members.filter((m) => !m.flag).length;
    const level = (lvl || 'linear') as PoolLevel, disks = [...new Set(members.filter((m) => m.flag !== 'S' && m.flag !== 'F').map((m) => diskOf(m.part)))];
    const scan = /(recovery|resync|reshape|check|repair)\s*=\s*([\d.]+)%.*?finish=([\d.]+)min/.exec(body), waiting = /(resync|recovery)\s*=\s*(DELAYED|PENDING)/.exec(body);
    const missing = Math.max(0, want - have), tol = TOLERATES[level](want);
    let state: PoolInfo['state'] = act === 'inactive' || missing > tol ? 'failed' : missing ? 'degraded' : 'ok';
    if (state !== 'failed' && (scan || waiting)) state = scan?.[1] === 'check' || (scan?.[1] === 'resync' && !missing) || (waiting && !missing) ? 'checking' : 'rebuilding';
    // Synology legt System (md0) und Auslagerung (md1) als kleines RAID 1 über alle Platten. Das ist nicht der Speicher.
    const size = blocks * 1024, system = level === 'raid1' && size > 0 && size < 16 * 2 ** 30;
    out.push({ id, name: id, level, tech: 'mdraid', disks, size, state, ...(scan ? { progress: Number(scan[2]), minutesLeft: Math.round(Number(scan[3])) } : {}), missing, tolerates: tol, folders: [], system,
      spares: members.filter((m) => m.flag === 'S').map((m) => diskOf(m.part)), failed: members.filter((m) => m.flag === 'F').map((m) => diskOf(m.part)) });
  }
  return out;
}
/** `zpool status -P` und `zpool list -Hp`: ZFS, zum Beispiel unter TrueNAS oder Proxmox */
export function parseZpool(status: string, list = ''): PoolInfo[] {
  const out: PoolInfo[] = [], sizes = new Map(list.split('\n').map((l) => l.split('\t')).filter((x) => x.length >= 4).map((x) => [x[0], { size: Number(x[1]), free: Number(x[3]) }]));
  for (const block of status.split(/^\s*pool:\s*/m).slice(1)) {
    const name = block.split('\n')[0].trim(), st = /^\s*state:\s*(\w+)/m.exec(block)?.[1] || 'UNKNOWN', scan = /^\s*scan:\s*(.*(?:\n\t.*)*)/m.exec(block)?.[1] || '';
    const cfg = /config:\s*\n([\s\S]*?)(?:\n\s*errors:|$)/.exec(block)?.[1] || '', rows = cfg.split('\n').filter((l) => /^\t/.test(l) && l.trim() && !/^\s*NAME\s+STATE/.test(l));
    const vdevs: Array<{ type: string; disks: string[] }> = []; let section = 'data', base = -1;
    for (const r of rows) {
      const indent = r.replace(/^\t/, '').search(/\S/), word = r.trim().split(/\s+/)[0], health = r.trim().split(/\s+/)[1] || '';
      if (base < 0) { base = indent; continue; }
      if (indent === base) { if (/^(cache|logs|spares|special|dedup)$/.test(word)) section = word; continue; }
      if (section !== 'data') continue;
      if (/^(replacing|spare)-\d+$/.test(word)) continue;
      const kind = /^(mirror|raidz[123]?|draid\d?)/.exec(word)?.[1];
      if (kind && indent === base + 2) { vdevs.push({ type: kind === 'raidz' ? 'raidz1' : kind, disks: [] }); continue; }
      if (indent === base + 2) vdevs.push({ type: 'single', disks: [] });
      const dev = word.split('/').pop()!; if (/^(UNAVAIL|FAULTED|REMOVED|OFFLINE)$/.test(health)) { vdevs[vdevs.length - 1]?.disks.push(`!${diskOf(dev)}`); continue; }
      vdevs[vdevs.length - 1]?.disks.push(diskOf(dev));
    }
    const t = vdevs[0]?.type || 'single', level: PoolLevel = t === 'mirror' ? (vdevs.length > 1 ? 'raid10' : 'mirror') : /^raidz[123]$/.test(t) ? (t as PoolLevel) : vdevs.length > 1 ? 'raid0' : 'single';
    const all = vdevs.flatMap((v) => v.disks), missing = all.filter((d) => d.startsWith('!')).length, pct = /([\d.]+)% done/.exec(scan), left = /(\d+) days? (\d+):(\d+):\d+ to go|(\d+):(\d+):\d+ to go/.exec(scan);
    const running = /in progress/.test(scan), state: PoolInfo['state'] = /FAULTED|UNAVAIL|SUSPENDED/.test(st) ? 'failed' : running && /resilver/.test(scan) ? 'rebuilding' : running ? 'checking' : st === 'DEGRADED' || missing ? 'degraded' : 'ok';
    const mins = left ? (left[1] ? Number(left[1]) * 1440 + Number(left[2]) * 60 + Number(left[3]) : Number(left[4]) * 60 + Number(left[5])) : undefined, sz = sizes.get(name);
    out.push({ id: `zfs:${name}`, name, level, tech: 'zfs', disks: all.filter((d) => !d.startsWith('!')), size: sz?.size || 0, ...(sz ? { free: sz.free } : {}), state, ...(running && pct ? { progress: Number(pct[1]) } : {}), ...(running && mins !== undefined ? { minutesLeft: mins } : {}), missing, tolerates: TOLERATES[level](vdevs[0]?.disks.length || 1), folders: [] });
  }
  return out;
}
const BTRFS: Record<string, [PoolLevel, number]> = { raid1: ['raid1', 2], raid1c3: ['raid1', 3], raid1c4: ['raid1', 4], raid10: ['raid10', 2], raid5: ['raid5', 0], raid6: ['raid6', 0], raid0: ['raid0', 1], single: ['single', 1] };
function btrfsPools(sys: Sys, size: (d: string) => number): PoolInfo[] {
  const out: PoolInfo[] = [];
  for (const uuid of sys.list('sys/fs/btrfs')) {
    const devs = sys.list(`sys/fs/btrfs/${uuid}/devices`).map(diskOf);
    if (devs.length < 2) continue;
    const prof = sys.list(`sys/fs/btrfs/${uuid}/allocation/data`).find((p) => p in BTRFS) || 'single', [level, copies] = BTRFS[prof], sizes = devs.map(size), sum = sizes.reduce((a, b) => a + b, 0);
    const missing = sys.list(`sys/fs/btrfs/${uuid}/devinfo`).filter((i) => sys.read(`sys/fs/btrfs/${uuid}/devinfo/${i}/missing`) === '1').length;
    const usable = copies ? sum / copies : sum - Math.max(...sizes) * (level === 'raid6' ? 2 : 1), tol = level === 'raid1' ? copies - 1 : TOLERATES[level](devs.length);
    out.push({ id: `btrfs:${uuid}`, name: sys.read(`sys/fs/btrfs/${uuid}/label`) || 'Btrfs', level, tech: 'btrfs', disks: devs, size: Math.round(usable), state: missing > tol ? 'failed' : missing ? 'degraded' : 'ok', missing, tolerates: tol, folders: [] });
  }
  return out;
}
/** Synology SHR und andere: ein oder mehrere RAIDs, per LVM (und bei Synology noch einem Cache darüber) zu einem Speicher gestapelt */
function lvmPools(sys: Sys, mds: Md[], synology: boolean): { pools: PoolInfo[]; used: Set<string>; dm: Map<string, string> } {
  const dms = sys.list('sys/block').filter((x) => x.startsWith('dm-')), dm = new Map<string, string>();
  /** Welche RAIDs liegen unter diesem Gerät? null = auch etwas anderes, zum Beispiel eine nackte Partition */
  const under = (d: string, depth = 0): string[] | null => {
    if (depth > 6) return null;
    const slaves = sys.list(`sys/block/${d}/slaves`); if (!slaves.length) return null;
    const out: string[] = [];
    for (const s of slaves) { if (mds.some((m) => m.id === s && !m.system)) out.push(s); else if (s.startsWith('dm-')) { const u = under(s, depth + 1); if (!u) return null; out.push(...u); } else return null; }
    return [...new Set(out)].sort();
  };
  const groups = new Map<string, { md: Md[]; names: string[]; dms: string[] }>();
  for (const d of dms) {
    const name = sys.read(`sys/block/${d}/dm/name`) || d, ids = under(d); dm.set(name, d);
    if (!ids) continue;
    const key = ids.join('+'), g = groups.get(key) || { md: ids.map((i) => mds.find((m) => m.id === i)!), names: [], dms: [] };
    g.names.push(name); g.dms.push(d); groups.set(key, g);
  }
  const pools: PoolInfo[] = [], used = new Set<string>();
  for (const [key, g] of groups) {
    for (const m of g.md) used.add(m.id);
    const one = g.md.length === 1 ? g.md[0] : null;
    // Mehrere RAIDs unter einem Volume: so baut Synology SHR aus Platten verschiedener Größe
    const level: PoolLevel = one ? one.level : synology ? (g.md.some((m) => m.level === 'raid6') ? 'shr2' : 'shr1') : 'linear';
    const state = g.md.reduce<PoolInfo['state']>((s, m) => worst(s, m.state), 'ok'), busy = g.md.find((m) => m.progress !== undefined);
    const vol = g.names.map((n) => /^vg(\d+)-/.exec(n)?.[1]).find(Boolean), name = synology ? `Speicherpool ${vol || 1}` : g.names.find((n) => /-/.test(n))?.replace(/^vg\d*-?/, '').replace(/_/g, ' ') || g.names[0];
    pools.push({ id: `lvm:${key}`, name, level, tech: 'lvm', disks: [...new Set(g.md.flatMap((m) => m.disks))], size: g.md.reduce((a, m) => a + m.size, 0), state, ...(busy ? { progress: busy.progress, minutesLeft: busy.minutesLeft } : {}), missing: Math.max(...g.md.map((m) => m.missing)), tolerates: Math.min(...g.md.map((m) => m.tolerates)), folders: [] });
    for (const d of g.dms) dm.set(`@${d}`, `lvm:${key}`);
  }
  return { pools, used, dm };
}

// ---- Wo liegt ein Ordner? ----
interface Mount { point: string; type: string; source: string; dev: string; root: string }
export function parseMountinfo(text: string): Mount[] {
  return text.split('\n').map((l) => { const [a, b] = l.split(' - '); if (!b) return null; const f = a.split(' '), g = b.split(' '); return { point: unescape(f[4]), root: unescape(f[3]), dev: f[2], type: g[0], source: unescape(g[1]) }; }).filter((m): m is Mount => Boolean(m));
}
const unescape = (s = '') => s.replace(/\\(\d{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
const NET = /^(nfs4?|cifs|smb3|sshfs|fuse\.sshfs|9p|davfs)$/;
function mountFor(mounts: Mount[], path: string) {
  let best: Mount | null = null;
  for (const m of mounts) if ((path === m.point || path.startsWith(m.point.endsWith('/') ? m.point : `${m.point}/`)) && (!best || m.point.length >= best.point.length)) best = m;
  return best;
}

export interface ReadOptions { name: string; id: string; bays?: number; folders?: Array<{ name: string; path: string }>; statfs?: (path: string) => { size: number; free: number } | null }
/** Alles zusammen. Auf macOS und Windows gibt es kein /sys, dann bleibt die Liste leer und `supported` ist falsch. */
export function readHardware(sys: Sys, o: ReadOptions): Hardware {
  const { vendor, model } = identity(sys), table = model ? baysOf(model) : null, synology = vendor === 'Synology';
  const disks = readDisks(sys), supported = sys.list('sys/block').length > 0, size = (d: string) => disks.find((x) => x.id === d)?.size || 0;
  const internal = disks.filter((d) => d.kind === 'hdd' || d.kind === 'ssd').length, nas = Boolean(table) || /^(Synology|QNAP|UGREEN|Asustor|TerraMaster)$/.test(vendor);
  const bays = o.bays || table?.[0] || internal, baysKnown = Boolean(o.bays || table);
  placeDisks(disks, Math.max(bays, internal), baysKnown);
  if (baysKnown && internal > bays) for (const d of disks) if (d.bay && d.bay > bays) d.slot = `Zusatz ${d.bay - bays}`;

  const mds = parseMdstat(sys.read('proc/mdstat') || '');
  const zfs = sys.list('proc/spl/kstat/zfs').length ? parseZpool(sys.run('zpool', ['status', '-P']) || '', sys.run('zpool', ['list', '-Hp', '-o', 'name,size,alloc,free']) || '') : [];
  const lvm = lvmPools(sys, mds, synology), btrfs = btrfsPools(sys, size);
  const pools: PoolInfo[] = [...lvm.pools, ...mds.filter((m) => !m.system && !lvm.used.has(m.id)).map(({ system: _s, spares: _p, failed: _f, ...p }) => p), ...zfs, ...btrfs];
  // So nennen Synology, QNAP und UGREEN ihre Verbünde auch
  pools.filter((p) => p.tech === 'mdraid').forEach((p, i) => { p.name = `Speicherpool ${lvm.pools.length + i + 1}`; });
  for (const m of mds) {
    for (const d of m.spares) { const x = disks.find((k) => k.id === d); if (x && x.role === 'other') x.role = 'spare'; }
    for (const d of m.failed) { const x = disks.find((k) => k.id === d); if (x) x.role = 'failed'; }
  }

  // Ordner von Nido einem Verbund zuordnen. Eine Platte ohne Verbund, auf der ein Ordner liegt, wird selbst einer.
  const mounts = parseMountinfo(sys.read('proc/self/mountinfo') || '');
  const poolOf = (m: Mount): PoolInfo | null => {
    if (NET.test(m.type)) {
      const host = m.source.replace(/^\/\//, '').split(/[/:]/)[0], id = `net:${host}`, had = pools.find((p) => p.id === id);
      if (had) return had;
      const p: PoolInfo = { id, name: `Freigabe von ${host}`, level: 'single', tech: 'network', disks: [], size: 0, state: 'ok', missing: 0, tolerates: 0, folders: [] };
      pools.push(p); return p;
    }
    if (m.type === 'zfs') return pools.find((p) => p.id === `zfs:${m.source.split('/')[0]}`) || null;
    let dev = m.source.startsWith('/dev/mapper/') ? lvm.dm.get(m.source.slice(12)) || '' : m.source.startsWith('/dev/') ? m.source.slice(5) : '';
    if (!dev || dev === 'root') { const real = sys.link(`sys/dev/block/${m.dev}`); dev = real.split('/').pop() || ''; }
    if (dev.startsWith('dm-')) { const id = lvm.dm.get(`@${dev}`); return id ? pools.find((p) => p.id === id) || null : null; }
    const base = diskOf(dev);
    return pools.find((p) => p.id === dev || (p.tech === 'btrfs' && p.disks.includes(base))) || (() => {
      const d = disks.find((x) => x.id === base); if (!d) return null;
      const p: PoolInfo = { id: `disk:${d.id}`, name: d.kind === 'usb' ? `USB-Platte ${d.model}` : `Einzelne Platte (${d.slot})`, level: 'single', tech: 'disk', disks: [d.id], size: d.size, state: d.role === 'failed' ? 'failed' : 'ok', missing: 0, tolerates: 0, folders: [] };
      pools.push(p); return p;
    })();
  };
  for (const f of o.folders || []) {
    const m = mountFor(mounts, f.path), p = m && poolOf(m);
    if (!p) continue;
    if (!p.folders.includes(f.name)) p.folders.push(f.name);
    const s = o.statfs?.(f.path); if (s && (p.free === undefined || p.tech === 'network')) { p.free = s.free; if (!p.size || p.tech === 'network') p.size = s.size; }
  }
  for (const p of pools) p.disks.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  for (const p of pools) for (const id of p.disks) { const d = disks.find((x) => x.id === id); if (d) { d.pool = p.id; if (d.role === 'other') d.role = 'data'; } }
  return { id: o.id, name: o.name, vendor, model, kind: nas ? 'nas' : 'server', bays: baysKnown ? bays : internal, baysKnown, m2: Math.max(table?.[1] || 0, disks.filter((d) => d.kind === 'nvme').length), disks, pools: pools.filter((p) => p.tech !== 'network' || p.folders.length), supported };
}
