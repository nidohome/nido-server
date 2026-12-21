// Sprachdateien pflegen: findet alle t('…')-Texte und zeigt, welche in einer Sprachdatei noch fehlen.
//   node scripts/i18n.mjs <sprachdatei.json> <ordner> [ordner …]          fehlende Texte auflisten
//   node scripts/i18n.mjs <sprachdatei.json> <ordner> … --json            dasselbe als JSON, zum Übersetzen
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2), json = args.includes('--json'), [file, ...dirs] = args.filter((a) => a !== '--json');
const have = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
const keys = new Set();
const unq = (s) => s.replace(/\\(['\\n])/g, (_, c) => (c === 'n' ? '\n' : c));
for (const d of dirs) for (const f of readdirSync(d, { recursive: true })) {
  if (!/\.(tsx?|mjs)$/.test(f) || String(f).includes('node_modules')) continue;
  const src = readFileSync(join(d, f), 'utf8');
  for (const m of src.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)) keys.add(unq(m[1]));
}
const missing = [...keys].filter((k) => !(k in have)).sort();
const unused = Object.keys(have).filter((k) => !keys.has(k));
if (json) console.log(JSON.stringify(missing, null, 1));
else { for (const k of missing) console.log(k); console.error(`${keys.size} Texte, ${missing.length} fehlen in ${file}${unused.length ? `, ${unused.length} nicht (mehr) im Code benutzt` : ''}`); }
