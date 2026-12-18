import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const env = process.env;
export interface Config {
  dataDir: string; port: number; httpsPort: number; root: string; wgPort: number; mdns: boolean; demo: boolean;
  /** Nido Home: Geräte, Räume, Abläufe. Braucht kein NAS. */
  home: boolean;
  /** Nido Speicher: Fotos, Dateien, Medien */
  storage: boolean;
  /** Name im Heimnetz, ohne „.local“ */
  host: string;
}
export function loadConfig(over: Partial<Config> = {}): Config {
  const root = resolve(import.meta.dirname, '../../..');
  const only = env.NIDO_ONLY || '';
  if (!['', 'home', 'speicher'].includes(only)) throw new Error('NIDO_ONLY kann „home“ oder „speicher“ sein');
  const c: Config = {
    root,
    dataDir: resolve(env.NIDO_DATA || join(root, 'data')),
    port: Number(env.NIDO_PORT || 8080),
    httpsPort: Number(env.NIDO_HTTPS_PORT ?? 8443),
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
