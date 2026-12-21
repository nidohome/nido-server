import type { FleetDevice } from '@nido/shared';
import { fakeSys, readHardware } from './hardware.ts';

/**
 * Beispielgeräte für den Simulatormodus. Sie laufen durch denselben Lesecode wie ein echtes NAS:
 * Hier stehen nur die Dateien aus /sys und /proc, die so ein Gerät hätte.
 */
const TB = 1e12, GB = 1e9;
type Disk = { size: number; model: string; hdd?: boolean; ata?: number; usb?: boolean; temp?: number };
function box(disks: Record<string, Disk>, extra: Record<string, string>, links: Record<string, string> = {}) {
  const f: Record<string, string> = { ...extra }, l: Record<string, string> = { ...links };
  for (const [id, d] of Object.entries(disks)) {
    const at = `sys/block/${id}`;
    f[`${at}/size`] = String(Math.round(d.size / 512)); f[`${at}/device/model`] = d.model; f[`${at}/queue/rotational`] = d.hdd ? '1' : '0';
    if (d.temp) f[`${at}/device/hwmon/hwmon1/temp1_input`] = String(d.temp * 1000);
    l[at] = d.usb ? `/sys/devices/pci0000:00/0000:00:14.0/usb2/2-1/host6/block/${id}` : d.ata ? `/sys/devices/pci0000:00/0000:00:17.0/ata${d.ata}/host${d.ata - 1}/block/${id}` : `/sys/devices/virtual/block/${id}`;
  }
  return { f, l };
}
const mount = (point: string, dev: string, type: string, source: string) => `36 25 ${dev} / ${point} rw,relatime shared:1 - ${type} ${source} rw`;

/** Synology mit SHR aus drei Platten, ein Schacht frei, dazu zwei NVMe als eigener Speicherpool */
function synology() {
  const { f, l } = box({
    sata1: { size: 8 * TB, model: 'WD80EFPX-68C4ZN0', hdd: true, temp: 36 }, sata2: { size: 8 * TB, model: 'WD80EFPX-68C4ZN0', hdd: true, temp: 38 }, sata3: { size: 8 * TB, model: 'WD80EFPX-68C4ZN0', hdd: true, temp: 37 },
    nvme0n1: { size: 500 * GB, model: 'Samsung SSD 980 500GB', temp: 41 }, nvme1n1: { size: 500 * GB, model: 'Samsung SSD 980 500GB', temp: 43 }
  }, {
    'proc/sys/kernel/syno_hw_version': 'DS923+',
    'proc/mdstat': `Personalities : [raid1] [raid6] [raid5] [raid4]
md3 : active raid1 nvme0n1p3[0] nvme1n1p3[1]
      483564544 blocks super 1.2 [2/2] [UU]

md2 : active raid5 sata1p5[0] sata3p5[2] sata2p5[1]
      15618409088 blocks super 1.2 level 5, 64k chunk, algorithm 2 [3/3] [UUU]

md1 : active raid1 sata1p2[0] sata2p2[1] sata3p2[2]
      2097088 blocks [16/3] [UUU_____________]

md0 : active raid1 sata1p1[0] sata2p1[1] sata3p1[2]
      8388544 blocks [16/3] [UUU_____________]

unused devices: <none>`,
    'sys/block/md0/size': '16777088', 'sys/block/md2/size': '31236818176', 'sys/block/md3/size': '967129088',
    'sys/block/dm-0/dm/name': 'vg1-volume_1', 'sys/block/dm-0/slaves/md2': '', 'sys/block/dm-1/dm/name': 'cachedev_0', 'sys/block/dm-1/slaves/dm-0': '',
    'proc/self/mountinfo': [mount('/volume1', '0:41', 'btrfs', '/dev/mapper/cachedev_0'), mount('/volume2', '9:3', 'btrfs', '/dev/md3')].join('\n')
  });
  return readHardware(fakeSys(f, l), { id: 'demo-syno', name: 'NAS im Keller', folders: [{ name: 'Nido-Speicher', path: '/volume1/nido' }, { name: 'Filme', path: '/volume1/video' }, { name: 'Schnelle Ablage', path: '/volume2/apps' }],
    statfs: (p) => (p.startsWith('/volume1') ? { size: 15.6 * TB, free: 9.2 * TB } : { size: 480 * GB, free: 310 * GB }) });
}
/** UGREEN mit RAID 1, eine Platte wurde getauscht und wird gerade neu beschrieben. Dazu eine USB-Platte. */
function ugreen() {
  const { f, l } = box({
    sda: { size: 4 * TB, model: 'ST4000VN006-3CW104', hdd: true, ata: 1, temp: 35 }, sdb: { size: 4 * TB, model: 'ST4000VN006-3CW104', hdd: true, ata: 2, temp: 33 }, sdc: { size: 2 * TB, model: 'WD Elements 25A3', hdd: true, usb: true }
  }, {
    'sys/class/dmi/id/sys_vendor': 'UGREEN', 'sys/class/dmi/id/product_name': 'DXP2800',
    'proc/mdstat': `Personalities : [raid1]
md1 : active raid1 sdb3[2] sda3[0]
      3896294400 blocks super 1.2 [2/1] [U_]
      [======>..............]  recovery = 31.6% (1231229952/3896294400) finish=214.2min speed=207360K/sec

unused devices: <none>`,
    'proc/self/mountinfo': [mount('/volume1', '9:1', 'btrfs', '/dev/md1'), mount('/mnt/usb', '8:33', 'ext4', '/dev/sdc1')].join('\n')
  });
  return readHardware(fakeSys(f, l), { id: 'demo-ugreen', name: 'Backup-NAS', folders: [{ name: 'Foto-Backup', path: '/volume1/backup' }, { name: 'Alte Platte', path: '/mnt/usb' }],
    statfs: (p) => (p.startsWith('/volume1') ? { size: 3.9 * TB, free: 2.1 * TB } : { size: 2 * TB, free: 0.4 * TB }) });
}
/** Selbst gebauter Homeserver mit ZFS-Spiegel. Das Brett verrät nicht, wie viele Schächte das Gehäuse hat. */
function homeserver() {
  const { f, l } = box({
    nvme0n1: { size: 1 * TB, model: 'Samsung SSD 990 PRO 1TB', temp: 39 }, sda: { size: 6 * TB, model: 'TOSHIBA HDWG460', hdd: true, ata: 1, temp: 34 }, sdb: { size: 6 * TB, model: 'TOSHIBA HDWG460', hdd: true, ata: 2, temp: 35 }
  }, {
    'sys/class/dmi/id/sys_vendor': 'To Be Filled By O.E.M.', 'sys/class/dmi/id/product_name': 'To Be Filled By O.E.M.', 'sys/class/dmi/id/board_vendor': 'ASRock', 'sys/class/dmi/id/board_name': 'N100DC-ITX',
    'proc/spl/kstat/zfs/tank/state': 'ONLINE',
    'proc/self/mountinfo': [mount('/', '259:2', 'ext4', '/dev/nvme0n1p2'), mount('/tank', '0:52', 'zfs', 'tank/daten')].join('\n')
  });
  const run = {
    'zpool status -P': `  pool: tank
 state: ONLINE
  scan: scrub repaired 0B in 05:12:44 with 0 errors on Sun Dec 13 05:36:45 2026
config:

\tNAME           STATE     READ WRITE CKSUM
\ttank           ONLINE       0     0     0
\t  mirror-0     ONLINE       0     0     0
\t    /dev/sda1  ONLINE       0     0     0
\t    /dev/sdb1  ONLINE       0     0     0

errors: No known data errors`,
    'zpool list -Hp -o name,size,alloc,free': `tank\t5995774345216\t2104533073920\t3891241271296`
  };
  return readHardware(fakeSys(f, l, run), { id: 'demo-diy', name: 'Homeserver', folders: [{ name: 'Medien', path: '/tank/medien' }, { name: 'System', path: '/opt/nido' }], statfs: (p) => (p.startsWith('/tank') ? { size: 6 * TB, free: 3.9 * TB } : { size: 1 * TB, free: 0.7 * TB }) });
}

export function demoFleet(): FleetDevice[] {
  const now = Date.now();
  return [
    { id: 'demo-syno', name: 'NAS im Keller', address: 'http://192.168.178.20:8080', via: 'demo', online: true, seenAt: now, demo: true, hardware: synology() },
    { id: 'demo-ugreen', name: 'Backup-NAS', address: 'http://192.168.178.21:8080', via: 'demo', online: true, seenAt: now, demo: true, hardware: ugreen() },
    { id: 'demo-diy', name: 'Homeserver', address: 'http://192.168.178.30:8080', via: 'demo', online: true, seenAt: now, demo: true, hardware: homeserver() },
    { id: 'demo-found', name: 'Nido im Büro', address: 'http://192.168.178.42:8080', via: 'found', online: true, seenAt: now, demo: true }
  ];
}
