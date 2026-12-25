// Baut das Mac-Paket für deploy/install.sh: Nido mit allem, was es braucht, auch Node.js. Läuft auf Linux und Mac.
//   node scripts/mac-package.mjs arm64          → dist/nido-mac-arm64.tar.gz
//   node scripts/mac-package.mjs x64
// Vorher: npm run build, und nido-app-desktop mit „npm run web“ bauen.
// NIDO_NODE_BIN=/pfad/node nimmt ein vorhandenes Node.js, statt es von nodejs.org zu laden.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const arch = process.argv[2];
if (!['arm64', 'x64'].includes(arch)) throw new Error('Aufruf: node scripts/mac-package.mjs arm64|x64');
const root = resolve(import.meta.dirname, '..');
// Im GitHub-Bau liegen die Nachbar-Repos im Ordner, beim Entwickeln daneben
const near = (name, repo) => [join(root, name), join(root, '..', repo)].find((p) => existsSync(p));
const parts = { plugins: near('plugins', 'nido-plugins'), themes: near('themes', 'nido-themes'), web: near('web', 'nido-app-desktop/web') };
for (const [k, p] of Object.entries(parts)) if (!p) throw new Error(`„${k}“ fehlt`);
if (!existsSync(join(root, 'admin/dist/index.html'))) throw new Error('Die Verwaltung fehlt, erst „npm run build“');
if (!existsSync(join(parts.web, 'dashboard/index.html'))) throw new Error('Das Dashboard fehlt, erst „npm run web“ in nido-app-desktop');

const out = mkdtempSync(join(tmpdir(), 'nido-mac-'));
const skip = new Set(['node_modules', '.git', '.github', '.DS_Store', 'test', 'dist']);
const copy = (from, to) => cpSync(from, join(out, to), { recursive: true, filter: (p) => p === from || !skip.has(basename(p)) });
try {
  for (const f of ['package.json', 'package-lock.json', 'packages/ui/package.json', 'admin/package.json']) cpSync(join(root, f), join(out, f));
  copy(join(root, 'packages/shared'), 'packages/shared'); copy(join(root, 'server'), 'server'); copy(join(root, 'lang'), 'lang');
  for (const [k, p] of Object.entries(parts)) copy(p, k);
  copy(join(root, 'admin/dist'), 'admin/dist'); cpSync(join(root, 'deploy/install.sh'), join(out, 'install.sh'));
  execFileSync('npm', ['ci', '--ignore-scripts', '--omit=dev', '-w', '@nido/server', '--os=darwin', `--cpu=${arch}`, '--no-audit', '--no-fund'], { cwd: out, stdio: 'inherit' });
  if (!existsSync(join(out, `node_modules/@img/sharp-darwin-${arch}`))) throw new Error('sharp für den Mac fehlt');

  mkdirSync(join(out, 'bin'));
  if (process.env.NIDO_NODE_BIN) cpSync(process.env.NIDO_NODE_BIN, join(out, 'bin/node'));
  else {
    const v = process.version, name = `node-${v}-darwin-${arch}`, get = async (f) => { const r = await fetch(`https://nodejs.org/dist/${v}/${f}`); if (!r.ok) throw new Error(`nodejs.org antwortet mit ${r.status}`); return Buffer.from(await r.arrayBuffer()); };
    const tgz = await get(`${name}.tar.gz`), sums = (await get('SHASUMS256.txt')).toString();
    if (!sums.includes(`${createHash('sha256').update(tgz).digest('hex')}  ${name}.tar.gz`)) throw new Error('Die Prüfsumme von Node.js stimmt nicht');
    writeFileSync(join(out, 'node.tgz'), tgz);
    execFileSync('tar', ['-xzf', 'node.tgz', '--strip-components=1', `${name}/bin/node`, `${name}/LICENSE`], { cwd: out });
    cpSync(join(out, 'LICENSE'), join(out, 'bin/LICENSE')); rmSync(join(out, 'LICENSE')); rmSync(join(out, 'node.tgz'));
  }
  // Erst jetzt, die Lizenz von Node.js lag eben noch unter demselben Namen
  cpSync(join(root, 'LICENSE'), join(out, 'LICENSE'));
  chmodSync(join(out, 'bin/node'), 0o755);
  mkdirSync(join(root, 'dist'), { recursive: true });
  const file = join(root, `dist/nido-mac-${arch}.tar.gz`);
  execFileSync('tar', ['-czf', file, '-C', out, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  console.log(`Fertig: ${file}`);
} finally { rmSync(out, { recursive: true, force: true }); }
