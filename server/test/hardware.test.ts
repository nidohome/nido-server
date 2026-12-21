import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Db } from '../src/core/db.ts';
import type { Hub } from '../src/home/hub.ts';
import { Machine } from '../src/storage/fleet.ts';
import { baysOf, diskOf, fakeSys, parseMdstat, parseZpool, readHardware } from '../src/storage/hardware.ts';
import type { Storage } from '../src/storage/storage.ts';
import { App, server, setup } from './helpers.ts';

const TB = 1e12, dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const disk = (f: Record<string, string>, l: Record<string, string>, id: string, size: number, o: { ata?: number; hdd?: boolean; usb?: boolean } = {}) => {
  f[`sys/block/${id}/size`] = String(size / 512); f[`sys/block/${id}/device/model`] = 'Testplatte'; f[`sys/block/${id}/queue/rotational`] = o.hdd === false ? '0' : '1';
  l[`sys/block/${id}`] = o.usb ? `/sys/devices/pci0000:00/usb2/2-1/block/${id}` : `/sys/devices/pci0000:00/0000:00:17.0/ata${o.ata ?? 1}/host0/block/${id}`;
};

test('Modelle: Schächte aus dem Namen oder der Liste', () => {
  assert.deepEqual(baysOf('DS923+'), [4, 2]); assert.deepEqual(baysOf('ds224+'), [2, 0]); assert.deepEqual(baysOf('TS-453D'), [4, 0]); assert.deepEqual(baysOf('TS-1253U'), [12, 0]);
  assert.deepEqual(baysOf('TS-h886'), [8, 0]); assert.deepEqual(baysOf('DXP4800 Plus'), [4, 2]); assert.deepEqual(baysOf('DXP480T Plus'), [0, 4]); assert.deepEqual(baysOf('AS6704T'), [4, 0]);
  assert.deepEqual(baysOf('AS6510T'), [10, 0]); assert.deepEqual(baysOf('F4-424 Pro'), [4, 0]); assert.equal(baysOf('NUC13ANHi5'), null);
  assert.equal(diskOf('sda3'), 'sda'); assert.equal(diskOf('nvme0n1p2'), 'nvme0n1'); assert.equal(diskOf('sata2p5'), 'sata2'); assert.equal(diskOf('md2'), 'md2');
});

test('mdstat: gesund, ohne Reserve, Wiederherstellung, ausgefallen, Synology-Systemteile', () => {
  const [ok, deg, reb, dead, sys] = parseMdstat(`Personalities : [raid1] [raid6] [raid5]
md4 : active raid6 sdd1[3] sdc1[2] sdb1[1] sda1[0]
      7813771264 blocks super 1.2 level 6, 512k chunk, algorithm 2 [4/4] [UUUU]

md3 : active raid5 sdc2[2] sdb2[1](F) sda2[0]
      7813771264 blocks super 1.2 level 5, 64k chunk, algorithm 2 [3/2] [U_U]

md2 : active raid1 sdf3[2] sde3[0]
      3896294400 blocks super 1.2 [2/1] [U_]
      [===>.................]  recovery = 18.4% (717070592/3896294400) finish=301.5min speed=175612K/sec

md5 : inactive sdg1[0](S)
      3906886488 blocks super 1.2

md0 : active raid1 sda1[0] sdb1[1] sdc1[2]
      2490176 blocks [16/3] [UUU_____________]
`);
  assert.equal(ok.state, 'ok'); assert.equal(ok.level, 'raid6'); assert.equal(ok.tolerates, 2); assert.equal(ok.disks.length, 4);
  assert.equal(deg.state, 'degraded'); assert.equal(deg.missing, 1); assert.deepEqual(deg.failed, ['sdb']); assert.deepEqual(deg.disks, ['sdc', 'sda']);
  assert.equal(reb.state, 'rebuilding'); assert.equal(reb.progress, 18.4); assert.equal(reb.minutesLeft, 302);
  assert.equal(dead.state, 'failed'); assert.ok(sys.system); assert.ok(!ok.system);
});

test('ZFS: RAID-Z1 mit ausgefallener Platte wird neu beschrieben', () => {
  const [p] = parseZpool(`  pool: daten
 state: DEGRADED
status: One or more devices is currently being resilvered.
  scan: resilver in progress since Sun Dec 20 10:00:00 2026
\t1.21T scanned at 412M/s, 980G issued at 330M/s, 5.40T total
\t326G resilvered, 17.72% done, 03:54:10 to go
config:

\tNAME                        STATE     READ WRITE CKSUM
\tdaten                       DEGRADED     0     0     0
\t  raidz1-0                  DEGRADED     0     0     0
\t    /dev/sda1               ONLINE       0     0     0
\t    replacing-1             DEGRADED     0     0     0
\t      /dev/sdb1             FAULTED      0     0     0  too many errors
\t      /dev/sde1             ONLINE       0     0     0  (resilvering)
\t    /dev/sdc1               ONLINE       0     0     0
\tcache
\t  /dev/nvme0n1p1            ONLINE       0     0     0

errors: No known data errors`, 'daten\t11994500000000\t5400000000000\t6594500000000');
  assert.equal(p.level, 'raidz1'); assert.equal(p.state, 'rebuilding'); assert.equal(p.progress, 17.72); assert.equal(p.minutesLeft, 234); assert.equal(p.tolerates, 1);
  assert.deepEqual(p.disks, ['sda', 'sde', 'sdc'], 'Cache zählt nicht zum Verbund'); assert.equal(p.missing, 1); assert.equal(p.size, 11994500000000);
});

test('Gerät: leerer Schacht an der richtigen Stelle, USB extra, Ordner auf dem RAID', () => {
  const f: Record<string, string> = { 'sys/class/dmi/id/sys_vendor': 'QNAP Systems, Inc.', 'sys/class/dmi/id/product_name': 'TS-464' }, l: Record<string, string> = {};
  disk(f, l, 'sda', 4 * TB, { ata: 1 }); disk(f, l, 'sdb', 4 * TB, { ata: 2 }); disk(f, l, 'sdc', 4 * TB, { ata: 4 }); disk(f, l, 'sdd', 2 * TB, { usb: true });
  f['proc/mdstat'] = 'md1 : active raid5 sda3[0] sdb3[1] sdc3[2]\n      7813771264 blocks super 1.2 level 5, 64k chunk, algorithm 2 [3/3] [UUU]\n';
  f['proc/self/mountinfo'] = '30 1 9:1 / /share/CACHEDEV1_DATA rw - ext4 /dev/md1 rw\n31 1 8:49 / /share/USB rw - exfat /dev/sdd1 rw\n32 1 0:50 / /mnt/fritz rw - cifs //192.168.178.1/FRITZ.NAS rw';
  const h = readHardware(fakeSys(f, l), { id: 'x', name: 'Test', folders: [{ name: 'Fotos', path: '/share/CACHEDEV1_DATA/Fotos' }, { name: 'Stick', path: '/share/USB' }, { name: 'Fritz', path: '/mnt/fritz/x' }], statfs: () => ({ size: 8 * TB, free: 3 * TB }) });
  assert.equal(h.vendor, 'QNAP'); assert.equal(h.kind, 'nas'); assert.equal(h.bays, 4); assert.ok(h.baysKnown);
  assert.deepEqual(h.disks.filter((d) => d.bay).map((d) => d.bay), [1, 2, 4]); assert.equal(h.disks.find((d) => d.id === 'sdd')!.slot, 'USB');
  const raid = h.pools.find((p) => p.id === 'md1')!; assert.deepEqual(raid.folders, ['Fotos']); assert.equal(raid.free, 3 * TB);
  assert.equal(h.pools.find((p) => p.id === 'disk:sdd')!.folders[0], 'Stick'); assert.equal(h.pools.find((p) => p.tech === 'network')!.name, 'Freigabe von 192.168.178.1');
  // Unbekanntes Modell: nur gezählt, mit eigener Angabe stimmen die freien Schächte
  delete f['sys/class/dmi/id/product_name'];
  assert.equal(readHardware(fakeSys(f, l), { id: 'x', name: 'Test' }).baysKnown, false);
  assert.equal(readHardware(fakeSys(f, l), { id: 'x', name: 'Test', bays: 6 }).bays, 6);
});

test('Btrfs über zwei Platten, eine fehlt', () => {
  const f: Record<string, string> = { 'sys/fs/btrfs/abc/label': 'daten', 'sys/fs/btrfs/abc/devices/sda': '', 'sys/fs/btrfs/abc/devices/sdb': '', 'sys/fs/btrfs/abc/allocation/data/raid1/total_bytes': '1', 'sys/fs/btrfs/abc/devinfo/2/missing': '1' }, l: Record<string, string> = {};
  disk(f, l, 'sda', 4 * TB, { ata: 1 }); disk(f, l, 'sdb', 4 * TB, { ata: 2 });
  const p = readHardware(fakeSys(f, l), { id: 'x', name: 'x' }).pools[0];
  assert.equal(p.tech, 'btrfs'); assert.equal(p.level, 'raid1'); assert.equal(p.size, 4 * TB); assert.equal(p.state, 'degraded');
});

test('Überwachung: meldet jede Änderung einmal und pausiert während der Wiederherstellung', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nido-hw-')); dirs.push(dir);
  const db = new Db(dir), said: string[] = [], hub = { notify: (_l: string, t: string) => said.push(t), emit: () => {} } as unknown as Hub, st = { sources: () => [{ name: 'Nido', path: '/volume1/nido' }] } as unknown as Storage;
  const f: Record<string, string> = { 'proc/self/mountinfo': '30 1 9:2 / /volume1 rw - btrfs /dev/md2 rw' }, l: Record<string, string> = {};
  disk(f, l, 'sda', 4 * TB, { ata: 1 }); disk(f, l, 'sdb', 4 * TB, { ata: 2 });
  const md = (body: string) => { f['proc/mdstat'] = `md2 : active raid1 sda3[0] sdb3[1]\n      3896294400 blocks super 1.2 ${body}\n`; };
  md('[2/2] [UU]'); const m = new Machine(db, hub, st, () => 'NAS', () => [], fakeSys(f, l));
  m.read(); m.read(); assert.equal(said.length, 0, 'Gesund ist keine Meldung');
  md('[2/1] [U_]'); m.read(); m.read(); assert.equal(said.length, 1); assert.match(said[0], /Eine Platte fehlt/);
  md('[2/1] [U_]\n      [=>....]  recovery = 5.0% (1/2) finish=100.0min speed=1K/sec'); m.read(); assert.ok(m.busy()); assert.match(said[1], /wird wiederhergestellt/);
  md('[2/2] [UU]'); m.read(); assert.ok(!m.busy()); assert.match(said[2], /wieder vollständig/); assert.equal(said.length, 3);
  // Nach einem Neustart nichts doppelt
  new Machine(db, hub, st, () => 'NAS', () => [], fakeSys(f, l)).read(); assert.equal(said.length, 3);
  db.close?.();
});

test('Koppeln: anderes Nido zeigt seine Platten, aber erst mit Code', async () => {
  const a = await server(), b = await server();
  try {
    const admA = await setup(a.base), admB = await setup(b.base);
    assert.equal((await new App(b.base).req('GET', '/api/hardware')).status, 401);
    assert.equal((await admA.req('POST', '/api/fleet/pair', { address: b.base, code: 'FALSCH12' })).status, 403);
    const { code } = await admB.ok('POST', '/api/fleet/code', {});
    await admA.ok('PATCH', '/api/hardware', { name: 'Hauptserver' });
    const x = await admA.ok('POST', '/api/fleet/pair', { address: b.base, code });
    let list = (await admA.ok('GET', '/api/fleet')).devices;
    assert.deepEqual(list.map((d: any) => d.via), ['self', 'paired']); assert.equal(list[0].name, 'Hauptserver'); assert.equal(list[1].id, x.id); assert.ok(list[1].online); assert.ok(list[1].hardware);
    const viewers = (await admB.ok('GET', '/api/fleet')).viewers; assert.equal(viewers[0].name, 'Hauptserver');
    // Code gilt nur einmal
    assert.equal((await admA.req('POST', '/api/fleet/pair', { address: b.base, code })).status, 403);
    await admB.ok('DELETE', `/api/fleet/viewers/${viewers[0].id}`);
    list = (await admA.ok('GET', '/api/fleet')).devices; assert.equal(list[1].online, false); assert.match(list[1].error, /Kopplung/);
    assert.equal((await admA.ok('GET', '/api/fleet?demo=1')).devices.filter((d: any) => d.demo).length, 4);
  } finally { await a.clean(); await b.clean(); }
});
