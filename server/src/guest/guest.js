// Seite für Leute ohne Konto. Bewusst ohne Baukasten, damit sie schnell lädt und nichts außer diesem Link kennt.
const app = document.getElementById('app'), token = location.pathname.split('/')[2], base = `/l/${token}`;
let key = '';
try { key = sessionStorage.getItem(token) || ''; } catch { /* Privater Modus ohne Speicher */ }

const ICON = { close: 'M6 6l12 12M18 6L6 18', prev: 'M15 5l-7 7 7 7', next: 'M9 5l7 7-7 7', save: 'M12 4v11m-5-5l5 5 5-5M5 20h14', play: 'M8 5v14l11-7z' };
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
  const n = d.photos.length, until = d.expires ? `, bis ${date(d.expires, { day: 'numeric', month: 'long', year: 'numeric' })}` : '';
  const parts = [el('header', { className: 'top' }, el('h1', { textContent: d.name }), el('p', { className: 'dim', textContent: `${n} ${n === 1 ? 'Aufnahme' : 'Aufnahmen'} von ${d.from}${until}` }))];
  let day = '', grid = null;
  d.photos.forEach((p, i) => {
    const t = date(p.at, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    if (t !== day) { day = t; grid = el('div', { className: 'grid' }); parts.push(el('section', {}, el('h2', { className: 'day', textContent: t }), grid)); }
    const b = el('button', { className: 'ph', onclick: () => open(d, i), 'aria-label': `${p.video ? 'Video' : 'Foto'}, ${t}` }, p.thumb ? el('img', { loading: 'lazy', decoding: 'async', src: src(p, 'thumb'), alt: '' }) : null, p.video ? icon('play') : null);
    b.style.setProperty('--r', p.w && p.h ? Math.min(2.2, Math.max(0.6, p.w / p.h)) : 1); grid.append(b);
  });
  if (!n) parts.push(el('p', { className: 'dim', textContent: 'Hier sind gerade keine Fotos.' }));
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
void start();
