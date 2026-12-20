// Diashow für Fernseher und Beamer. Bewusst schlichtes JavaScript, weil Browser in Fernsehern oft alt sind.
(function () {
  var token = location.pathname.split('/')[2], tv = location.hash.slice(1), base = '/l/' + token, SHOW = 7000, LOOK = 5000;
  var stage = document.getElementById('stage'), by = document.getElementById('by'), join = document.getElementById('join'), how = document.getElementById('how'), msg = document.getElementById('msg');
  var all = {}, order = [], fresh = [], rest = [], past = [], now = null, version = '', timer = null, paused = false, busy = false, first = true, idle = null;
  function src(p, size) { return base + '/p/' + p.id + '/' + size + '?tv=' + tv; }
  function say(title, text) { msg.textContent = ''; var h = document.createElement('h1'), p = document.createElement('p'); h.textContent = title; p.textContent = text; msg.appendChild(h); msg.appendChild(p); msg.hidden = !title; }

  function look() {
    var x = new XMLHttpRequest(); x.open('GET', base + '/live/info?tv=' + tv + '&v=' + version); x.timeout = 15000;
    x.onloadend = function () {
      var d = null; try { d = JSON.parse(x.responseText); } catch (e) { /* kein JSON */ }
      if (x.status === 200 && d && !d.same) take(d);
      else if (x.status === 403 || x.status === 404) { clear(); join.hidden = true; say('Das Live-Album ist zu Ende', 'Der Link wurde gelöscht oder ist abgelaufen.'); setTimeout(look, 30000); return; }
      // Kurz kein Netz? Die Fotos laufen weiter, und es wird einfach noch einmal versucht
      setTimeout(look, LOOK);
    };
    x.send();
  }
  function take(d) {
    var old = all, i, p; all = {}; order = []; version = d.v; document.title = d.name;
    for (i = 0; i < d.photos.length; i++) { p = d.photos[i]; all[p.id] = p; order.push(p.id); if (!first && !old[p.id]) fresh.push(p.id); }
    first = false;
    how.textContent = (d.upload ? 'Scannen und Fotos schicken' : 'Scannen und Fotos ansehen') + (d.local ? '. Geht nur hier im WLAN.' : '');
    var q = base + '/live/qr.svg?tv=' + tv, img = document.getElementById('qr'); if (img.getAttribute('data-for') !== String(d.local)) { img.setAttribute('data-for', String(d.local)); img.src = q + '&l=' + (d.local ? 1 : 0); }
    join.hidden = false; join.className = order.length ? '' : 'big';
    if (!order.length) { clear(); say(d.name, d.upload ? 'Noch keine Fotos. Mach den Anfang!' : 'Noch keine Fotos.'); return; }
    say('', '');
    // Gelöschtes verschwindet sofort, auch wenn es gerade zu sehen ist
    if (!now || !all[now]) next(); else if (fresh.length && !busy) { clearTimeout(timer); timer = setTimeout(next, 2500); }
  }
  function clear() { clearTimeout(timer); now = null; by.hidden = true; stage.textContent = ''; }
  function pick() {
    while (fresh.length) { var n = fresh.shift(); if (all[n]) return n; }
    // Erst alle einmal in zufälliger Folge, dann von vorn
    while (rest.length) { var r = rest.shift(); if (all[r] && (r !== now || order.length === 1)) return r; }
    rest = order.slice(); for (var i = rest.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), t = rest[i]; rest[i] = rest[j]; rest[j] = t; }
    if (rest.length > 1 && rest[0] === now) rest.push(rest.shift());
    return rest.shift();
  }
  function next(id) {
    clearTimeout(timer); if (!order.length) return;
    var p = all[typeof id === 'string' ? id : pick()]; if (!p) return;
    if (now && typeof id !== 'string') { past.push(now); if (past.length > 50) past.shift(); }
    busy = true; now = p.id; var mine = p.id, done = false, box = document.createElement('div'), back = null, front; box.className = 'slide';
    function ready() {
      if (done || now !== mine) return; done = true; busy = false;
      stage.appendChild(box); void box.offsetWidth; box.className = 'slide on'; by.textContent = p.by ? 'Von ' + p.by : ''; by.hidden = !p.by;
      setTimeout(function () { while (stage.firstChild && stage.firstChild !== box && stage.contains(box)) { var v = stage.firstChild.querySelector('video'); if (v) v.pause(); stage.removeChild(stage.firstChild); } }, 1100);
      if (!p.video) plan(SHOW);
    }
    function skip() { if (now !== mine) return; done = true; busy = false; timer = setTimeout(next, order.length > 1 ? 300 : 5000); }
    if (p.thumb) { back = document.createElement('img'); back.className = 'back'; back.src = src(p, 'thumb'); box.appendChild(back); }
    if (p.video) {
      front = document.createElement('video'); front.muted = true; front.autoplay = true; front.setAttribute('playsinline', ''); front.setAttribute('muted', '');
      front.onplaying = function () { ready(); }; front.onended = function () { if (now === mine && !paused) next(); }; front.onerror = skip; front.src = src(p, 'file');
      // Lange Videos nicht ganz zeigen, und was der Fernseher nicht abspielen kann, überspringen
      timer = setTimeout(function () { if (!done) skip(); else if (!paused) next(); }, 30000);
    } else { front = document.createElement('img'); front.onload = ready; front.onerror = skip; front.src = src(p, 'preview'); }
    front.className = 'front'; box.appendChild(front);
    if (p.video) { var play = front.play(); if (play && play.catch) play.catch(function () { /* onerror oder die Zeit regelt das */ }); }
  }
  function plan(ms) { clearTimeout(timer); if (!paused) timer = setTimeout(next, ms); }
  function full() { var e = document.documentElement, f = e.requestFullscreen || e.webkitRequestFullscreen; if (f && !document.fullscreenElement) try { var r = f.call(e); if (r && r.catch) r.catch(function () {}); } catch (x) { /* geht auch so */ } if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(function () {}); }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowRight') next(); else if (e.key === 'ArrowLeft') { var b = past.pop(); if (b && all[b]) next(b); }
    else if (e.key === ' ') { e.preventDefault(); paused = !paused; if (paused) clearTimeout(timer); else next(); } else if (e.key === 'Enter') full();
  });
  document.addEventListener('click', full);
  function move() { document.body.className = ''; clearTimeout(idle); idle = setTimeout(function () { document.body.className = 'still'; }, 2500); }
  document.addEventListener('mousemove', move); move();
  look();
})();
