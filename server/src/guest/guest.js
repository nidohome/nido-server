// Seite für Leute ohne Konto. Bewusst ohne Baukasten, damit sie schnell lädt und nichts außer diesem Link kennt.
const app = document.getElementById('app'), token = location.pathname.split('/')[2], base = `/l/${token}`;
let key = '';
try { key = sessionStorage.getItem(token) || ''; } catch { /* Privater Modus ohne Speicher */ }

// Aus dem QR-Code am Fernseher: Der Schlüssel steht hinter dem # und ersetzt das Passwort
if (location.hash.startsWith('#k=')) { key = location.hash.slice(3); try { sessionStorage.setItem(token, key); } catch { /* geht auch ohne */ } history.replaceState(null, '', location.pathname); }

const ICON = { close: 'M6 6l12 12M18 6L6 18', prev: 'M15 5l-7 7 7 7', next: 'M9 5l7 7-7 7', save: 'M12 4v11m-5-5l5 5 5-5M5 20h14', add: 'M12 5v14M5 12h14', play: 'M8 5v14l11-7z' };
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS(s.namespaceURI, 'path');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: name === 'play' ? 'currentColor' : 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
  p.setAttribute('d', ICON[name]); s.append(p); return s;
}
// Text kommt immer als Text in die Seite, nie als HTML
function el(tag, props = {}, ...kids) { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) if (k.startsWith('aria-')) e.setAttribute(k, v); else e[k] = v; e.append(...kids.filter((x) => x !== null)); return e; }
const src = (p, size, extra = '') => `${base}/p/${p.id}/${size}?k=${key}${extra}`;
const date = (t, o) => new Date(t).toLocaleDateString('de-DE', o);

async function ask(path, body) {
  const r = await fetch(base + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nido': '1' }, body: JSON.stringify(body) } : {}), d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Das hat nicht geklappt');
  return d;
}
const message = (title, text) => app.replaceChildren(el('div', { className: 'box' }, el('h1', { textContent: title }), el('p', { className: 'dim', textContent: text })));

async function start() {
  try { const d = await ask(`/info?k=${key}`); if (d.locked) login(); else show(d); }
  catch (e) { message(e.message, 'Vielleicht ist er abgelaufen. Frag die Person, die ihn dir geschickt hat.'); }
}
function login() {
  const input = el('input', { type: 'password', autocomplete: 'off', placeholder: 'Passwort', 'aria-label': 'Passwort', required: true }), err = el('p', { className: 'err' }), go = el('button', { className: 'btn', textContent: 'Ansehen' });
  err.setAttribute('role', 'alert');
  const form = el('form', { onsubmit: async (e) => {
    e.preventDefault(); go.disabled = true; err.textContent = '';
    try { key = (await ask('/open', { password: input.value })).key; try { sessionStorage.setItem(token, key); } catch { /* geht auch ohne */ } await start(); }
    catch (x) { err.textContent = x.message; go.disabled = false; input.select(); }
  } }, input, go, err);
  app.replaceChildren(el('div', { className: 'box' }, el('h1', { textContent: 'Geteilte Fotos' }), el('p', { className: 'dim', textContent: 'Das Passwort hast du von der Person, die dir den Link geschickt hat.' }), form)); input.focus();
}
function show(d) {
  document.title = d.name;
  if (!d.look) { app.replaceChildren(el('div', { className: 'box' }, el('h1', { textContent: d.name }), el('p', { className: 'dim', textContent: `${d.from} sammelt hier Fotos und Videos. Ansehen kannst du sie auf dieser Seite nicht.` }), uploader(null))); return; }
  const n = d.photos.length, until = d.expires ? `, bis ${date(d.expires, { day: 'numeric', month: 'long', year: 'numeric' })}` : '';
  const parts = [el('header', { className: 'top' }, el('h1', { textContent: d.name }), el('p', { className: 'dim', textContent: `${n} ${n === 1 ? 'Aufnahme' : 'Aufnahmen'} von ${d.from}${until}` }))];
  if (d.upload) parts.push(uploader(async () => { try { show(await ask(`/info?k=${key}`)); } catch { /* die Meldung steht schon da */ } }));
  let day = '', grid = null;
  d.photos.forEach((p, i) => {
    const t = date(p.at, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    if (t !== day) { day = t; grid = el('div', { className: 'grid' }); parts.push(el('section', {}, el('h2', { className: 'day', textContent: t }), grid)); }
    const b = el('button', { className: 'ph', onclick: () => open(d, i), 'aria-label': `${p.video ? 'Video' : 'Foto'}, ${t}` }, p.thumb ? el('img', { loading: 'lazy', decoding: 'async', src: src(p, 'thumb'), alt: '' }) : null, p.video ? icon('play') : null);
    b.style.setProperty('--r', p.w && p.h ? Math.min(2.2, Math.max(0.6, p.w / p.h)) : 1); grid.append(b);
  });
  if (!n) parts.push(el('p', { className: 'dim', textContent: d.upload ? 'Hier sind noch keine Fotos. Mach den Anfang.' : 'Hier sind gerade keine Fotos.' }));
  app.replaceChildren(...parts);
}
function open(d, i) {
  let media = null, x0 = null;
  const round = (name, label, go, more = '') => el('button', { className: `round ${more}`, 'aria-label': label, onclick: go }, icon(name)), title = el('span'), save = el('a', { className: 'round', 'aria-label': 'Herunterladen' }, icon('save')), prev = round('prev', 'Vorheriges', () => go(-1), 'side prev'), next = round('next', 'Nächstes', () => go(1), 'side next');
  const box = el('dialog', { 'aria-label': d.name, onclose: () => { media?.pause?.(); box.remove(); },
    onkeydown: (e) => { if (e.key === 'ArrowLeft') go(-1); if (e.key === 'ArrowRight') go(1); },
    onpointerdown: (e) => { x0 = e.isPrimary && !e.target.closest('button,a,video') ? { x: e.clientX, y: e.clientY } : null; },
    onpointerup: (e) => { if (!x0 || (window.visualViewport?.scale || 1) > 1.05) return; const dx = e.clientX - x0.x, dy = e.clientY - x0.y; x0 = null; if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1); }
  }, el('nav', {}, round('close', 'Schließen', () => box.close()), title, d.download ? save : null), prev, next);
  function go(step) {
    const to = i + step; if (to < 0 || to >= d.photos.length) return; i = to;
    const p = d.photos[i]; media?.pause?.(); media?.remove();
    media = p.video ? el('video', { controls: true, autoplay: true, playsInline: true, src: src(p, 'file'), poster: p.thumb ? src(p, 'preview') : '' }) : el('img', { src: src(p, 'preview'), alt: `Foto vom ${date(p.at)}`, draggable: false });
    box.prepend(media); title.textContent = `${i + 1} von ${d.photos.length}`; prev.hidden = i === 0; next.hidden = i === d.photos.length - 1; save.href = src(p, 'file', '&dl=1');
    for (const q of [d.photos[i + 1], d.photos[i - 1]]) if (q && !q.video && q.thumb) new Image().src = src(q, 'preview');
  }
  document.body.append(box); go(0); box.showModal();
}

// ---- Hochladen ----
// Bleibt außerhalb der Ansicht, damit die Meldung stehen bleibt, wenn die Fotos neu geladen werden
let name = '', queue = [], failed = [], total = 0, sent = 0, running = false, note = '', bad = false, done = null, paint = () => {};
try { name = localStorage.getItem('nido-name') || ''; } catch { /* geht auch ohne */ }
addEventListener('beforeunload', (e) => { if (running) e.preventDefault(); });

function uploader(after) {
  done = after;
  const pick = el('input', { type: 'file', multiple: true, accept: 'image/*,video/*,.heic,.heif', hidden: true, onchange: () => { add([...pick.files]); pick.value = ''; } });
  const who = el('input', { type: 'text', value: name, placeholder: 'Dein Name (freiwillig)', 'aria-label': 'Dein Name', maxLength: 40, autocomplete: 'name', oninput: () => { name = who.value; try { localStorage.setItem('nido-name', name); } catch { /* egal */ } } });
  const go = el('button', { className: 'btn', type: 'button', onclick: () => pick.click() }, icon('add'), 'Fotos hochladen'), bar = el('progress', { max: 1, 'aria-label': 'Fortschritt' }), text = el('p'), again = el('button', { className: 'btn plain', type: 'button', textContent: 'Noch einmal versuchen', onclick: () => { const f = failed; failed = []; add(f); } });
  text.setAttribute('role', 'status');
  paint = (part = 0) => { go.disabled = running; bar.hidden = !running; bar.value = total ? (sent + part) / total : 0; text.textContent = running ? `${Math.min(sent + 1, total)} von ${total} wird hochgeladen. Lass die Seite solange offen.` : note; text.className = bad && !running ? 'err' : 'dim'; text.hidden = !text.textContent; again.hidden = running || !failed.length; };
  paint();
  return el('div', { className: 'up' }, who, go, pick, bar, text, again, el('p', { className: 'small dim', textContent: 'Du schickst die Originale. Darin steht oft auch, wo ein Foto aufgenommen wurde.' }));
}
function add(files) { if (!files.length) return; if (!running) { total = 0; sent = 0; } queue.push(...files); total += files.length; if (!running) void work(); else paint(); }
async function work() {
  running = true; bad = false; note = ''; paint(); let ok = 0, why = '', lock = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* Bildschirm darf dann ausgehen */ }
  while (queue.length) {
    const f = queue.shift(), r = await put(f);
    if (r === true) ok++; else { why = r.text; if (r.again) failed.push(f); if (r.stop) { if (r.again) failed.push(...queue); queue = []; } }
    sent++; paint();
  }
  lock?.release?.(); running = false; bad = Boolean(why);
  const thanks = ok ? `${ok} ${ok === 1 ? 'Datei ist' : 'Dateien sind'} angekommen.` : ''; note = why ? [thanks, `${total - ok} nicht: ${why}`].filter(Boolean).join(' ') : `${thanks} Danke!`;
  paint(); if (ok && done) await done();
}
/** true = angekommen. Nach einem Netzfehler dreimal versuchen, dann aufgeben */
async function put(f, n = 1) {
  const r = await new Promise((ok) => {
    const x = new XMLHttpRequest(), q = new URLSearchParams({ k: key, name: f.name, by: name.trim(), takenAt: String(f.lastModified || '') });
    x.open('PUT', `${base}/upload?${q}`); x.setRequestHeader('X-Nido', '1'); x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = (e) => { if (e.lengthComputable) paint(e.loaded / e.total); };
    x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch { /* ohne Text */ } ok(x.status === 200 ? true : { text: d.error || 'Der Server hat die Datei nicht angenommen.', status: x.status }); };
    x.onerror = x.onabort = () => ok({ text: 'Die Verbindung ist abgebrochen.', status: 0 }); x.send(f);
  });
  if (r === true) return true;
  // Voll, gesperrt oder abgelaufen gilt auch für alle weiteren
  if (r.status) return { text: r.text, stop: [403, 404, 507].includes(r.status), again: r.status >= 500 && r.status !== 507 };
  if (n >= 3) return { text: r.text, again: true, stop: true };
  await new Promise((ok) => setTimeout(ok, 1500 * n)); return put(f, n + 1);
}
void start();
