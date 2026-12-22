import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const env = process.env;
/** Relative Pfade gelten ab dem Ordner, in dem jemand „npm start“ tippt. npm selbst wechselt vorher nach server/. */
const from = (p: string) => resolve(env.INIT_CWD || '.', p);
export interface Config {
  dataDir: string; port: number; httpsPort: number; /** Eingang von Nido Connect */ directPort: number; root: string; wgPort: number; mdns: boolean; demo: boolean;
  /** Mitgelieferte Plugins (Repo nido-plugins). Im Docker-Image liegen sie unter plugins/. */
  pluginsDir: string;
  /** Mitgelieferte Themes (Repo nido-themes). Im Docker-Image liegen sie unter themes/. */
  themesDir: string;
  /** Optional: fertig gebaute Web-Apps (Repo nido-app-desktop, „npm run web“). Im Docker-Image und im Mac-Paket liegen sie unter web/. Leer = der Server liefert nur die Verwaltung aus. */
  webDir: string;
  /** Nido Home: Geräte, Räume, Abläufe. Braucht kein NAS. */
  home: boolean;
  /** Nido Speicher: Fotos, Dateien, Medien */
  storage: boolean;
  /** Prüfsumme des eigenen Zertifikats. Steht im QR-Code, damit eine App genau diesen Server erkennt. */
  certId?: string;
  /** Name im Heimnetz, ohne „.local“ */
  host: string;
}
export function loadConfig(over: Partial<Config> = {}): Config {
  const root = resolve(import.meta.dirname, '../../..');
  const only = env.NIDO_ONLY || '', plugins = join(root, 'plugins'), themes = join(root, 'themes'), web = join(root, 'web');
  if (!['', 'home', 'speicher'].includes(only)) throw new Error('NIDO_ONLY kann „home“ oder „speicher“ sein');
  const c: Config = {
    root,
    // Beim Entwickeln liegt nido-plugins neben nido-server
    pluginsDir: from(env.NIDO_PLUGINS || (existsSync(plugins) ? plugins : join(root, '../nido-plugins'))),
    themesDir: from(env.NIDO_THEMES || (existsSync(themes) ? themes : join(root, '../nido-themes'))),
    webDir: env.NIDO_WEB ? from(env.NIDO_WEB) : existsSync(web) ? web : '',
    dataDir: from(env.NIDO_DATA || join(root, 'data')),
    port: Number(env.NIDO_PORT || 8080),
    httpsPort: Number(env.NIDO_HTTPS_PORT ?? 8443),
    directPort: Number(env.NIDO_CONNECT_PORT || 8444),
    wgPort: Number(env.NIDO_WG_PORT || 51820),
    mdns: env.NIDO_MDNS !== '0',
    demo: env.NIDO_DEMO === '1',
    home: only !== 'speicher', storage: only !== 'home',
    host: env.NIDO_HOST || (only === 'speicher' ? 'nido-speicher' : 'nido'),
    ...over
  };
  mkdirSync(c.dataDir, { recursive: true });
  return c;
}
/** Startoptionen, z. B. „--nur=speicher --port=8090 --daten=D:/nido“ */
export function readArgs(args: string[]) {
  const names: Record<string, string> = { nur: 'NIDO_ONLY', port: 'NIDO_PORT', https: 'NIDO_HTTPS_PORT', daten: 'NIDO_DATA', name: 'NIDO_HOST' };
  for (const a of args) {
    const m = /^--(\w+)=(.+)$/.exec(a), k = m && names[m[1]];
    if (!k) throw new Error(`Unbekannte Option „${a}“. Es gibt: ${Object.keys(names).map((n) => `--${n}=…`).join(', ')}`);
    env[k] = m![2];
  }
}
export const VERSION = '0.1.0';
