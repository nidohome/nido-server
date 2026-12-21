import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { checkCss } from '../src/core/themes.ts';
import { App, server, setup } from './helpers.ts';

let s: Awaited<ReturnType<typeof server>>, admin: App, ben: App;
const b64 = (t: string) => Buffer.from(t).toString('base64');
const pkg = (css: string, files: Record<string, string> = {}, id = 'mein-theme') => ({ nido: 1, kind: 'theme', manifest: { id, name: 'Mein Theme', version: '1.0.0', author: 'Mio', appearance: 'light', colors: { accent: '#ff0000' }, css: 'theme.css' }, files: { 'theme.css': b64(css), ...files } });
before(async () => {
  s = await server(); admin = await setup(s.base);
  await admin.ok('POST', '/api/users', { name: 'Ben', role: 'member', password: 'ben-passwort' }); ben = await new App(s.base).login('Ben', 'ben-passwort');
});
after(() => s.clean());

test('CSS-Prüfung: frei gestalten ja, nachladen und Code nein', () => {
  assert.equal(checkCss('body { background: url(bild.jpg) center / cover; animation: x 2s; } @keyframes x { to { opacity: .5 } }', ['bild.jpg']), null);
  assert.equal(checkCss(`.a { background: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>"); }`, []), null, 'Eingebettetes SVG nennt http, lädt aber nichts');
  assert.equal(checkCss('@font-face { font-family: X; src: url(\'x.woff2\') format("woff2"); }', ['x.woff2']), null);
  for (const bad of ['@import url(a.css);', 'a { background: url(https://boese.example/x.png); }', 'a { background: url(//boese.example/x.png); }', 'a { background: url(/api/files/content?path=x); }',
    'a { background: url(fehlt.png); }', 'a { width: expression(alert(1)); }', 'a { background: image-set("https://boese.example/a.png" 1x); }', 'a { background: url("data:text/html,<script>"); }', 'a { background: url(b\\69ld.jpg); }'])
    assert.ok(checkCss(bad, ['bild.jpg']), `durchgerutscht: ${bad}`);
});

test('Mitgelieferte Themes, für alle wählen, Datei ohne Anmeldung laden', async () => {
  const list = await ben.ok('GET', '/api/themes');
  assert.deepEqual(list.filter((t: any) => t.builtin).map((t: any) => t.id).sort(), ['morgenzeitung', 'ozean', 'tageslicht', 'terminal']);
  const v = list.find((t: any) => t.id === 'terminal').version;
  assert.equal((await ben.req('PATCH', '/api/settings', { theme: 'ozean' })).status, 403);
  assert.equal((await admin.req('PATCH', '/api/settings', { theme: 'gibts-nicht' })).status, 400);
  await admin.ok('PATCH', '/api/settings', { theme: 'terminal' });
  const info = await new App(s.base).ok('GET', '/api/info');
  assert.deepEqual(info.theme, { id: 'terminal', version: v, css: 'theme.css', appearance: 'dark' });
  const r = await fetch(`${s.base}/api/themes/terminal/files/theme.css?v=${v}`);
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type')!, /text\/css/); assert.match(r.headers.get('cache-control')!, /immutable/); assert.match(await r.text(), /blink/);
  assert.equal((await fetch(`${s.base}/api/themes/terminal/files/manifest.json`)).status, 404);
  assert.equal((await fetch(`${s.base}/api/themes/terminal/files/..%2F..%2Fnido.db`)).status, 404);
});

test('Eigenes Theme: speichern, ändern, weitergeben, entfernen', async () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  assert.equal((await ben.req('POST', '/api/themes', pkg('a{}'))).status, 403);
  for (const [why, raw] of [
    ['lädt nach', pkg('a { background: url(https://x.example/a.png) }')],
    ['Skript als Datei', pkg('a{}', { 'boese.js': b64('alert(1)') })],
    ['SVG mit Code', pkg('a { background: url(a.svg) }', { 'a.svg': b64('<svg onload="alert(1)"/>') })],
    ['Pfad nach oben', pkg('a{}', { '../x.css': b64('a{}') })],
    ['mitgeliefert überschreiben', pkg('a{}', {}, 'ozean')],
    ['keine Theme-Datei', { nido: 1, kind: 'plugin', manifest: {}, files: {} }]
  ] as const) assert.equal((await admin.req('POST', '/api/themes', raw)).status, 400, why);

  await admin.ok('POST', '/api/themes', pkg('body { background: url(hg.png); }', { 'hg.png': png }));
  await admin.ok('PATCH', '/api/settings', { theme: 'mein-theme' });
  assert.equal((await fetch(`${s.base}/api/themes/mein-theme/files/hg.png`)).headers.get('content-type'), 'image/png');
  const out = await admin.ok('GET', '/api/themes/mein-theme/export');
  assert.equal(out.kind, 'theme'); assert.equal(out.files['hg.png'], png);
  await admin.ok('POST', '/api/themes', { ...out, manifest: { ...out.manifest, version: '1.0.1' } });
  assert.equal((await ben.ok('GET', '/api/themes')).find((t: any) => t.id === 'mein-theme').version, '1.0.1');
  assert.equal((await admin.req('DELETE', '/api/themes/ozean')).status, 400, 'Mitgelieferte bleiben');
  await admin.ok('DELETE', '/api/themes/mein-theme');
  assert.equal((await admin.ok('GET', '/api/info')).theme, null, 'Gelöschtes Theme gilt nicht mehr');
});
