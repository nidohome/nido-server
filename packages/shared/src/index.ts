/** Gemeinsame Typen von Server und Apps. Eine Hue-Lampe sieht hier genauso aus wie eine WiZ-Lampe. */

import type { Clock, DateStyle } from './format.ts';

export const PROTOCOL_VERSION = 1;

export type Role = 'admin' | 'member' | 'guest' | 'wall';

export type DeviceType =
  | 'light' | 'switch' | 'plug' | 'cover' | 'lock' | 'sensor' | 'camera'
  | 'climate' | 'tv' | 'vacuum' | 'appliance' | 'garden' | 'energy' | 'nas';

export type Capability =
  | 'on' | 'brightness' | 'color' | 'kelvin' | 'position' | 'targetTemp' | 'lock' | 'latch' | 'wake' | 'snapshot';

export interface DeviceState {
  on?: boolean;
  /** 1–100 */
  brightness?: number;
  /** #rrggbb */
  color?: string;
  kelvin?: number;
  colorMode?: 'color' | 'temp';
  /** 0 = zu, 100 = offen */
  position?: number;
  targetTemp?: number;
  temperature?: number;
  humidity?: number;
  battery?: number;
  powerW?: number;
  energyKwh?: number;
  locked?: boolean;
  /** true = Tür/Fenster offen */
  open?: boolean;
  motion?: boolean;
  water?: boolean;
  storageUsed?: number;
  storageTotal?: number;
}

/** Was man einem Gerät sagen kann */
export interface DeviceCommand {
  on?: boolean;
  brightness?: number;
  color?: string;
  kelvin?: number;
  position?: number;
  targetTemp?: number;
  lock?: 'lock' | 'unlock' | 'latch';
  wake?: boolean;
}

export interface NidoDevice {
  id: string;
  name: string;
  roomId: string;
  type: DeviceType;
  brand: string;
  model?: string;
  integration: string;
  capabilities: Capability[];
  state: DeviceState;
  online: boolean;
  favorite: boolean;
  /** Technische Adresse (IP, Node-ID …). Nur Admins bekommen sie zu sehen. */
  address?: Record<string, unknown>;
  error?: string;
  updatedAt: number;
}

export interface DiscoveredDevice {
  key: string;
  name: string;
  type: DeviceType;
  brand: string;
  model?: string;
  capabilities: Capability[];
  address: Record<string, unknown>;
  state?: DeviceState;
}

export interface Room { id: string; name: string; icon: string; accent?: string }

export interface SceneAction { deviceId: string; command: DeviceCommand }
export interface Scene { id: string; name: string; icon: string; accent: string; actions: SceneAction[] }

export type Trigger =
  | { type: 'time'; at: string; days?: number[] }
  | { type: 'sun'; event: 'sunrise' | 'sunset'; offsetMin?: number }
  | { type: 'device'; deviceId: string; key: keyof DeviceState; op: '==' | '!=' | '>' | '<'; value: boolean | number | string }
  | { type: 'online'; deviceId: string; online: boolean }
  | { type: 'presence'; event: 'first-home' | 'all-away' };

export type Condition =
  | { type: 'time'; from: string; to: string }
  | { type: 'sun'; is: 'up' | 'down' }
  | { type: 'device'; deviceId: string; key: keyof DeviceState; op: '==' | '!=' | '>' | '<'; value: boolean | number | string }
  | { type: 'presence'; is: 'home' | 'away' };

export type AutomationAction =
  | { type: 'device'; deviceId: string; command: DeviceCommand }
  | { type: 'scene'; sceneId: string }
  | { type: 'delay'; seconds: number }
  | { type: 'notify'; text: string };

export interface Automation {
  id: string;
  name: string;
  enabled: boolean;
  triggers: Trigger[];
  conditions: Condition[];
  actions: AutomationAction[];
  lastRun?: number;
  lastResult?: string;
}

export interface NidoUser {
  id: string;
  name: string;
  role: Role;
  color: string;
  /** Gäste und Wand-Geräte: erlaubte Räume. Leer = keine */
  roomIds: string[];
  /** Gäste: Zugang endet automatisch */
  expiresAt?: number;
  hasPin: boolean;
  home: boolean;
  createdAt: number;
}

export interface NidoSession {
  id: string;
  userId: string;
  userName: string;
  deviceName: string;
  kind: 'browser' | 'app' | 'wall';
  createdAt: number;
  lastSeen: number;
  current: boolean;
}

export interface AuditEntry { id: number; at: number; userName: string; action: string; detail: string; remote: boolean }
export interface Notification { id: number; at: number; level: 'info' | 'warn' | 'alarm'; text: string }

/** Ein Gerät, das Push-Mitteilungen bekommt */
export interface PushDevice { id: string; userId: string; name: string; at: number; levels: Array<Notification['level']> }

export interface UpdateConfig {
  /** Zweimal am Tag bei GitHub nach einer neuen Version fragen */
  check: boolean;
  /** Neue Versionen nachts von selbst installieren */
  auto: boolean;
  /** Um wie viel Uhr */
  hour: number;
}
export interface UpdateState {
  current: string;
  latest: { version: string; name: string; notes: string; url: string; at: number } | null;
  available: boolean;
  checkedAt: number;
  error: string;
  config: UpdateConfig;
  /** Läuft gerade ein Update, steht hier der Schritt */
  job: { step: string; to: string } | null;
  /** docker = mit Update-Helfer, git = aus dem Quellcode, mac = mit install.sh auf dem Mac, manual = selbst ersetzen */
  how: 'docker' | 'git' | 'mac' | 'manual';
  canInstall: boolean;
  /** Warum es nicht per Knopfdruck geht */
  reason: string;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  description?: string;
  kind: 'integration' | 'service' | 'addon';
  permissions: PluginPermission[];
  main: string;
  /** Felder für das Einstellungs-Formular */
  config?: PluginConfigField[];
}
export type PluginPermission = 'network' | 'storage:read' | 'storage:write' | 'bluetooth';
export interface PluginConfigField { key: string; label: string; type: 'text' | 'password' | 'number' | 'boolean'; default?: string | number | boolean; hint?: string }
export interface PluginInfo extends PluginManifest {
  builtin: boolean;
  installed: boolean;
  enabled: boolean;
  status: 'running' | 'stopped' | 'starting' | 'crashed';
  error?: string;
  values?: Record<string, unknown>;
  updateAvailable?: string;
}

export interface StorageSource {
  id: string;
  name: string;
  path: string;
  /** Nido darf außerhalb seines eigenen Ordners schreiben */
  writable: boolean;
  /** Wofür die Quelle genutzt wird */
  uses: Array<'photos' | 'files' | 'media'>;
  /** Wer sie sieht. Leer = nur Admins; '*' = alle Mitglieder */
  access: string[];
  /** Hier legt Nido neue Uploads ab (genau eine Quelle) */
  primary: boolean;
  online?: boolean;
  free?: number;
  total?: number;
  /** Der Ordner ist da, aber es ist nicht der Speicher von Nido, zum Beispiel weil die Platte nicht eingehängt ist */
  foreign?: boolean;
}

/** Eine Platte in einem Nido-Gerät */
export interface DiskInfo {
  id: string;
  model: string;
  size: number;
  kind: 'hdd' | 'ssd' | 'nvme' | 'usb';
  /** Schacht ab 1, nur bei eingebauten Platten */
  bay?: number;
  /** Platz für die Anzeige: „Schacht 2“, „M.2 1“, „USB“ */
  slot: string;
  /** Grad Celsius, wenn die Platte es verrät */
  temp?: number;
  /** Zu welchem Verbund sie gehört */
  pool?: string;
  /** data = im Verbund, spare = Reserve, failed = ausgefallen, other = nicht für Nido eingebunden */
  role: 'data' | 'spare' | 'failed' | 'other';
}
export type PoolLevel = 'raid0' | 'raid1' | 'raid5' | 'raid6' | 'raid10' | 'raidz1' | 'raidz2' | 'raidz3' | 'mirror' | 'shr1' | 'shr2' | 'linear' | 'single';
/** Ein Speicherverbund: RAID, ZFS-Pool, Btrfs über mehrere Platten oder eine einzelne Platte */
export interface PoolInfo {
  id: string;
  name: string;
  level: PoolLevel;
  tech: 'mdraid' | 'zfs' | 'btrfs' | 'lvm' | 'disk' | 'network';
  disks: string[];
  /** Nutzbare Größe in Byte */
  size: number;
  free?: number;
  state: 'ok' | 'degraded' | 'rebuilding' | 'checking' | 'failed';
  /** Fortschritt beim Wiederherstellen oder Prüfen, 0 bis 100 */
  progress?: number;
  minutesLeft?: number;
  /** So viele Platten fehlen gerade */
  missing: number;
  /** So viele Platten dürfen ausfallen, ohne dass Daten verloren gehen */
  tolerates: number;
  /** Ordner von Nido, die hier liegen */
  folders: string[];
}
/** Was in einem Nido-Gerät steckt */
export interface Hardware {
  id: string;
  name: string;
  vendor: string;
  model: string;
  kind: 'nas' | 'server';
  /** Anzahl Schächte. `baysKnown` = aus dem Modell oder selbst eingetragen, sonst nur gezählt */
  bays: number;
  baysKnown: boolean;
  m2: number;
  disks: DiskInfo[];
  pools: PoolInfo[];
  /** Laufwerke lassen sich nur unter Linux auslesen (NAS, Docker, Nido OS) */
  supported: boolean;
}
/** Ein Nido-Gerät im Heimnetz, mit oder ohne Einblick in seine Platten */
export interface FleetDevice {
  id: string;
  name: string;
  address: string;
  /** self = dieses Gerät, link = verknüpftes Nido Speicher, paired = gekoppelt, found = nur gefunden, demo = Beispiel */
  via: 'self' | 'link' | 'paired' | 'found' | 'demo';
  online: boolean;
  seenAt: number;
  hardware?: Hardware;
  error?: string;
  /** Nur ein Beispiel für den Simulatormodus */
  demo?: boolean;
}

export interface FileEntry { name: string; path: string; dir: boolean; size: number; mtime: number; mime?: string; writable: boolean }

export interface Photo {
  id: string;
  name: string;
  kind: 'photo' | 'video';
  takenAt: number;
  width: number;
  height: number;
  size: number;
  lat?: number;
  lon?: number;
  camera?: string;
  favorite: boolean;
  ownerId: string;
  hasThumb: boolean;
  deletedAt?: number;
  /** Was noch dazugehört: Video eines Live Photos, RAW-Datei, bearbeitete Fassung */
  parts?: Array<'live' | 'raw' | 'edited'>;
  caption?: string;
  /** Länge eines Videos in Sekunden, sobald eine App sie gemeldet hat */
  duration?: number;
}
/** Nido Connect: direkter Zugang der Apps von unterwegs */
export interface DirectState {
  on: boolean;
  /** Port am Server und Port, unter dem der Router ihn nach außen zeigt */
  port: number; external: number;
  host: string; publicIp: string;
  /** ok = eigene Adresse, cgnat = keine eigene IPv4-Adresse, unknown = Router verrät nichts */
  kind: 'ok' | 'cgnat' | 'unknown';
  mapped: boolean; ipv6: boolean; devices: number;
  /** Zuletzt wirklich von außen benutzt */
  seen: number;
  lan: string; error: string;
}

/** Zugriff von unterwegs über Tailscale */
export interface TailnetState {
  /** Nido kann Tailscale hier selbst starten */
  supported: boolean;
  /** Tailscale läuft schon auf dem Gerät, unabhängig von Nido */
  extern: boolean;
  /** login = jemand muss sich anmelden, approve = im Tailscale-Konto noch freigeben */
  state: 'off' | 'starting' | 'login' | 'approve' | 'online' | 'error';
  authUrl: string; qr: string; ip: string; name: string; expiresAt: number; error: string; port: number;
}

/** Foto-Links von überall, über Tailscale Funnel */
export interface FunnelState {
  /** approve = im Tailscale-Konto muss jemand einmal zustimmen */
  state: 'off' | 'starting' | 'approve' | 'online' | 'error';
  url: string; authUrl: string; error: string;
  /** Voller Gerätename bei Tailscale, wird beim Einschalten öffentlich */
  name: string;
}

/** Umzug aus Google Fotos */
export interface PhotoImport {
  /** Hochgeladene ZIP-Dateien, die auf den Import warten */
  files: Array<{ name: string; size: number }>;
  job: { done: number; total: number; reading: boolean } | null;
  /** Angefangen und angehalten, lässt sich fortsetzen */
  paused: boolean;
  /** Gerade importiert jemand anderes */
  busy: boolean;
  at: number; text: string;
  count: { added: number; /** lagen schon genau so da */ known: number; /** gab es schon in besserer Fassung */ better: number; trashed: number; unknown: number; albums: number; failed: number };
  errors: string[];
}

/** Freiwilliges Backup der Fotos und Dateien in einen zweiten Ordner */
export interface PhotoBackupConfig {
  /** Leer = noch nicht entschieden, off = bewusst nicht gewollt, zum Beispiel weil das NAS schon selbst sichert */
  choice: '' | 'on' | 'off';
  path: string;
  /** photos, files oder die Kennung einer Speicherquelle */
  what: string[];
  every: 'day' | 'week' | 'manual';
  /** 0 = Sonntag */
  weekday: number;
  hour: number;
  /** So lange bleiben gelöschte und geänderte Dateien im Backup. 0 = für immer */
  keepDays: number;
  /** Einmal im Monat alles lesen und auf Schäden prüfen */
  verify: boolean;
  /** Wird über eigene Wege ein- und ausgeschaltet, weil ein Passwort dazugehört */
  encrypt: boolean;
}
export interface PhotoBackup {
  config: PhotoBackupConfig;
  job: { kind: 'copy' | 'verify' | 'restore' | 'convert'; done: number; total: number; bytes: number } | null;
  ready: boolean; /** Verschlüsselt, und dieser Server braucht erst das Passwort */ locked: boolean; /** Vorhandenes ist noch nicht umgestellt */ converting: boolean; files: number; bytes: number; free: number; sameDisk: boolean;
  okAt: number; at: number; text: string; errors: string[];
  /** So viele Originale fehlen auf einmal. Das Backup fasst dann nichts an, bis jemand entscheidet. */
  lost: number;
  damaged: number; verifiedAt: number; next: number;
  choices: Array<{ id: string; name: string }>;
}

/** Link auf Fotos oder ein Album für Leute ohne Konto. `expires` 0 = läuft nicht ab, `local` = geht nur im eigenen Netz */
export interface PhotoLink { id: string; name: string; albumId?: string; count: number; password: boolean; download: boolean; /** Gäste sehen die Fotos */ look: boolean; /** Gäste dürfen hochladen, höchstens `limit` Byte, davon `used` schon belegt */ upload: boolean; limit: number; used: number; uploads: number; expires: number; created: number; views: number; url: string; local: boolean }

export interface Album { id: string; name: string; ownerId: string; ownerName: string; sharedWith: string[]; count: number; /** davon Fotos von anderen */ guests: number; coverId?: string; updatedAt: number }

export interface MediaItem {
  id: string;
  kind: 'movie' | 'episode' | 'music';
  title: string;
  /** Serie bzw. Interpret */
  group?: string;
  season?: number;
  episode?: number;
  year?: number;
  size: number;
  mime: string;
  positionSec: number;
  addedAt: number;
}

export type Module = 'home' | 'storage';
export interface LinkState { role: Module; name: string; address?: string; online: boolean }

export interface HomeInfo {
  homeName: string;
  version: string;
  protocol: number;
  setupDone: boolean;
  /** Was hier läuft: Nido Home (Geräte), Nido Speicher (Fotos, Dateien, Medien) oder beides */
  modules: Module[];
  /** Was erreichbar ist, auch über eine Verknüpfung */
  services: string[];
  /** 0 = kein HTTPS */
  httpsPort: number;
  demo: boolean;
  /** Theme für alle, mit Version, damit Browser eine neue Fassung laden */
  theme?: { id: string; version: string; css: string; appearance: 'dark' | 'light' } | null;
  /** Sprache des Zuhauses, '' = jedes Gerät nimmt seine eigene */
  lang?: string;
  /** Nido AI ist eingerichtet und nimmt Fragen an */
  ai?: boolean;
}

/** Antwort von Nido AI: Text, was erledigt ist, und auf Wunsch ein Ablauf zum Bestätigen */
export interface AiAnswer { text: string; done: string[]; draft?: Automation }

/** Ein Theme: CSS, Bilder und Schriften. JavaScript und Verweise ins Internet sind nicht erlaubt. */
export interface ThemeManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  appearance: 'dark' | 'light';
  /** Hauptfarben für Vorschau und für Apps, die kein CSS nutzen */
  colors: Partial<Record<'bg' | 'text' | 'accent' | 'card', string>>;
  /** Name der CSS-Datei im Theme */
  css: string;
  /** Vorschaubild im Theme, optional */
  preview?: string;
  /** Name und Beschreibung in anderen Sprachen, etwa { en: { name: 'Ocean' } } */
  i18n?: Record<string, { name?: string; description?: string }>;
}
export interface ThemeInfo extends ThemeManifest { builtin: boolean; size: number }

export interface HomeSettings {
  homeName: string;
  /** Theme für alle, '' = das normale Nido-Aussehen */
  theme: string;
  /** Sprache für alle: 'de', 'en' oder '' = wie das jeweilige Gerät */
  language: string;
  /** Uhrzeit für alle: '24', '12' oder '' = passend zur Sprache */
  clock: Clock;
  /** Datum für alle: 'punkt', 'strich', 'us', 'iso' oder '' = passend zur Sprache */
  dateStyle: DateStyle;
  city: string;
  lat: number;
  lon: number;
  /** Türen von unterwegs überhaupt erlauben */
  remoteLocks: boolean;
  storeEnabled: boolean;
  storeUrl: string;
  backupPath: string;
}

export interface Snapshot {
  devices: NidoDevice[];
  rooms: Room[];
  scenes: Scene[];
  automations: Automation[];
  me: NidoUser;
  users: NidoUser[];
  notifications: Notification[];
  settings: HomeSettings;
  modules: Module[];
  services: string[];
  /** Web-Apps, die dieser Server ausliefert, z. B. „/photos/“. Die Verwaltung gibt es immer. */
  web: string[];
  link: LinkState | null;
}

export type ServerEvent =
  | { type: 'snapshot'; data: Snapshot }
  | { type: 'device'; data: NidoDevice }
  | { type: 'device-removed'; id: string }
  | { type: 'changed'; what: 'rooms' | 'scenes' | 'automations' | 'users' | 'settings' | 'plugins' | 'photos' | 'albums' | 'storage' | 'backup' | 'hardware' | 'update' | 'ai' }
  | { type: 'notification'; data: Notification }
  | { type: 'result'; id: string; ok: boolean; error?: string; needsPin?: boolean }
  | { type: 'photo-progress'; done: number; total: number }
  | { type: 'bye'; reason: string };

export type ClientMessage =
  | { type: 'auth'; token?: string }
  | { type: 'command'; id: string; deviceId: string; command: DeviceCommand; pin?: string }
  | { type: 'scene'; id: string; sceneId: string }
  | { type: 'ping' };
